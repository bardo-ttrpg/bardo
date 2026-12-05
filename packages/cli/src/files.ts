import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readlinkSync,
  readSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import {
  type Cap,
  DEFAULT_CAP,
  type FileStamp,
  fileKindOf,
  shardNumber,
} from "@bardo/core";

const MB = 1024 * 1024;

// Absent on Windows, which keeps no named pipes among files. Elsewhere it makes opening a
// pipe return at once, so the type check after opening cannot hang either.
const NONBLOCK = constants.O_NONBLOCK ?? 0;
// Absent on Windows. The store opens resolved paths, so a link found at one was planted after
// resolving: opening it fails instead of following it.
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;

const errno = (e: unknown) =>
  typeof e === "object" && e !== null && "code" in e ? e.code : undefined;

export type { Cap } from "@bardo/core";

/**
 * The largest journal, undo image or index shard Bardo reads: one command's writes, far above the
 * largest command's (a deep world seed's step of 196 files, 22 regions at its 200-file cap,
 * journals 296,693 bytes, measured by stopping the command after its journal). A larger one is refused.
 */
const MAX_JOURNAL_BYTES = 256 * MB;
/**
 * The largest event or dice log Bardo reads: some 250,000 events, far beyond a campaign's play,
 * and well under what a process can hold. A larger log is refused, not rotated.
 */
const MAX_LOG_BYTES = 256 * MB;

export function capOf(rel: string): Cap {
  if (rel === ".bardo/events.jsonl" || rel === ".bardo/dice.jsonl")
    return { bytes: MAX_LOG_BYTES, parsed: false };
  if (
    rel === ".bardo/pending.json" ||
    rel.startsWith(".bardo/undo/") ||
    shardNumber(rel) !== null
  )
    return { bytes: MAX_JOURNAL_BYTES, parsed: false };
  if (rel.startsWith(".bardo/")) return { bytes: 4 * MB, parsed: false };
  return fileKindOf(rel)?.cap ?? DEFAULT_CAP;
}

/** Removes a temp file of ours that a failed write left; best effort, as the write already failed. */
export function removeTemp(tmp: string) {
  try {
    unlinkSync(tmp);
  } catch {
    // gone already, or not removable: the write's own error is the one to report
  }
}

/** A temp file name for `target` (a file name, not a path): pid and 32 random bits. */
const tempName = (target: string) =>
  `${target}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;

/** A new file written and synced, for the caller to rename from `tmp` to `target`. */
interface Staged {
  /** The temp file's path. */
  readonly tmp: string;
  /** The path it is renamed to. */
  readonly target: string;
  /** The verified folder's descriptor, when both paths go through it; closed by `release`. */
  readonly dir: number | null;
}

const writeAll = (fd: number, content: string | Uint8Array) => {
  const bytes = typeof content === "string" ? Buffer.from(content) : content;
  for (let at = 0; at < bytes.length; )
    at += writeSync(fd, bytes, at, bytes.length - at);
  fsyncSync(fd);
};

const CREATE_NEW =
  constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW;

/** Whether paths under /proc/self/fd/<n>/ reach the folder a descriptor holds (Linux). */
let procFolders: boolean | null = null;
const hasProcFolders = () => {
  procFolders ??= process.platform === "linux" && existsSync("/proc/self/fd");
  return procFolders;
};

/**
 * Writes `content` to a new temp file in the folder of `abs`, to be renamed over `abs`.
 * The folder is resolved and must lie under the resolved campaign folder `root`, else "outside".
 *
 * On Linux the folder is then opened, its descriptor is checked to be under `root`, and the temp
 * file is created, written and later renamed through /proc/self/fd/<n>/: every step reaches that
 * very folder, so swapping a folder on the path for a link at any moment changes nothing.
 *
 * Elsewhere Node cannot reach a folder through a descriptor. The temp file is created by its
 * resolved path, exclusively and without following a link at its name, and checked to still
 * resolve under `root` to the file just created before any content is written; on a mismatch
 * it is removed where it can be found and the answer is "outside". Residual: a swap made and
 * undone around that create can leave an empty temp file outside, and a swap between the check
 * and the rename makes the rename fail or, if undone in time, land the file by the swapped path.
 */
export function stage(
  abs: string,
  content: string | Uint8Array,
  root: string,
  name = tempName(basename(abs)),
): Staged | "outside" {
  const folder = resolved(dirname(abs));
  if (folder === null || !isUnder(root, folder)) return "outside";
  if (hasProcFolders()) {
    const dir = openSync(
      folder,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | NOFOLLOW,
    );
    try {
      const at = `/proc/self/fd/${dir}`;
      const held = resolved(at);
      if (held === null || !isUnder(root, held)) {
        closeSync(dir);
        return "outside";
      }
      const tmp = `${at}/${name}`;
      const fd = openSync(tmp, CREATE_NEW);
      try {
        writeAll(fd, content);
      } catch (e) {
        removeTemp(tmp);
        throw e;
      } finally {
        closeSync(fd);
      }
      return { tmp, target: `${at}/${basename(abs)}`, dir };
    } catch (e) {
      closeSync(dir);
      throw e;
    }
  }
  const tmp = join(folder, name);
  const fd = openSync(tmp, CREATE_NEW);
  try {
    const ino = fstatSync(fd).ino;
    const real = resolved(tmp);
    if (real === null || !isUnder(root, real) || statSync(real).ino !== ino) {
      for (const p of [real, tmp])
        try {
          if (p !== null && statSync(p).ino === ino) unlinkSync(p);
        } catch {
          // gone already
        }
      return "outside";
    }
    try {
      writeAll(fd, content);
    } catch (e) {
      removeTemp(tmp);
      throw e;
    }
  } finally {
    closeSync(fd);
  }
  return { tmp, target: join(folder, basename(abs)), dir: null };
}

/**
 * After the caller renamed `s.tmp` over `s.target`: syncs the folder through its descriptor and
 * closes it. Without a descriptor, the caller syncs the folder by its path.
 */
export function release(s: Staged, renamed: boolean) {
  if (s.dir === null) return;
  try {
    if (renamed) fsyncSync(s.dir);
  } catch {
    // not every file system syncs a folder; the rename itself is done
  } finally {
    closeSync(s.dir);
  }
}

/** Why a log append was refused; nothing was written. */
export type AppendRefusal = "not-file" | "linked";

/**
 * Appends `text` to the log at `abs`, creating it, and syncs it. Refused when the opened file
 * is not a regular file or has another hard link (another name, maybe outside the campaign).
 */
export function appendTo(abs: string, text: string): AppendRefusal | null {
  const fd = openSync(
    abs,
    constants.O_WRONLY |
      constants.O_APPEND |
      constants.O_CREAT |
      NOFOLLOW |
      NONBLOCK,
  );
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return "not-file";
    if (st.nlink !== 1) return "linked";
    const bytes = Buffer.from(text, "utf8");
    for (let at = 0; at < bytes.length; )
      at += writeSync(fd, bytes, at, bytes.length - at);
    fsyncSync(fd);
    return null;
  } finally {
    closeSync(fd);
  }
}

/** What a bounded read found at a path. */
type Bounded =
  | { readonly kind: "file"; readonly bytes: Buffer; readonly over: boolean }
  | { readonly kind: "absent" }
  | { readonly kind: "not-file" };

/**
 * `op`, waiting out a file whose delete is pending: Windows answers EPERM or EBADF to realpath, stat
 * and open of it until the deleting process closes its handle (a lock another command is
 * releasing), then ENOENT.
 */
function settled<T>(op: () => T): T {
  for (let tries = 0; ; tries++)
    try {
      return op();
    } catch (e) {
      if (tries >= 20 || (errno(e) !== "EPERM" && errno(e) !== "EBADF"))
        throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
}

/**
 * Whether Windows resolved a path into the volume's `$Extend\$Deleted` folder: with POSIX delete
 * semantics, a file another process deletes or replaces (a rename over it) is moved there until
 * its last handle closes, and a name resolved through it reads as that folder for an instant (the
 * lock, under concurrent commands: PR #93's Windows CI).
 */
export const beingDeleted = (real: string, platform = process.platform) =>
  platform === "win32" && /[\\/]\$Extend[\\/]\$Deleted[\\/]/i.test(real);

/**
 * The real path, resolved again while Windows reports it in `$Extend\$Deleted`: by then the name
 * is gone (ENOENT) or leads to the file that replaced it. One that still reads there after the
 * tries is returned as it is, so a folder planted under that name stays outside the campaign
 * (PR #94 review).
 */
export function realOf(
  abs: string,
  resolve: (p: string) => string = realpathSync.native,
  platform = process.platform,
): string {
  for (let tries = 0; ; tries++) {
    const real = settled(() => resolve(abs));
    if (!beingDeleted(real, platform) || tries >= 20) return real;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
  }
}

/** The path with every link resolved, or null when nothing is there (a dangling link included). */
export function resolved(abs: string): string | null {
  try {
    return realOf(abs);
  } catch (e) {
    if (errno(e) === "ENOENT" || errno(e) === "ENOTDIR") return null;
    throw e;
  }
}

/** Where a path leads, or why it leads nowhere: nothing is there (ENOENT), or it cannot be resolved. */
export function realPathOf(abs: string): string | "missing" | "unresolved" {
  try {
    return realOf(abs);
  } catch (e) {
    return errno(e) === "ENOENT" ? "missing" : "unresolved";
  }
}

export type Containment =
  | { readonly kind: "inside" | "outside" }
  | { readonly kind: "blocked"; readonly at: string };

/**
 * Whether `rel` (a campaign path, `/`-separated) stays inside the campaign at `root`, whose real
 * path is `realRoot`: each segment, from the top, resolves under it; a link out, a file where a
 * folder goes, or a path that cannot be resolved is not inside.
 */
export function containmentOf(
  root: string,
  realRoot: string,
  rel: string,
): Containment {
  const inside = (p: string) => p === realRoot || p.startsWith(realRoot + sep);
  const segs = rel.split("/");
  for (let i = 1; i <= segs.length; i++) {
    const p = join(root, ...segs.slice(0, i));
    const r = realPathOf(p);
    // the last segment only, not a link: the folders above it are inside, so it cannot lead out.
    // Windows refuses to resolve a file another command is deleting (the lock, under concurrent
    // commands), which is no way out (PR #89's CI). A middle one stays outside: Windows lets a
    // user pass through a folder it cannot open, to a junction below it (PR #91 review)
    if (r === "unresolved")
      return {
        kind: i === segs.length && !readsAsLink(p) ? "inside" : "outside",
      };
    if (r === "missing") return { kind: readsAsLink(p) ? "outside" : "inside" };
    if (!inside(r)) return { kind: "outside" };
    if (i < segs.length && !isNonFile(p))
      return { kind: "blocked", at: segs.slice(0, i).join("/") };
  }
  return { kind: "inside" };
}

/** Whether a symbolic link can be read at the path (a dangling one included). */
export function readsAsLink(abs: string): boolean {
  try {
    readlinkSync(abs);
    return true;
  } catch {
    return false;
  }
}

/** Whether something other than a regular file (a folder, a pipe) is at the path. */
export function isNonFile(abs: string): boolean {
  try {
    return !statSync(abs).isFile();
  } catch (e) {
    if (errno(e) === "ENOENT" || errno(e) === "ENOTDIR") return false;
    throw e;
  }
}

/** Whether the path itself (not what it points to) is a symbolic link. */
export function isLink(abs: string): boolean {
  try {
    return lstatSync(abs).isSymbolicLink();
  } catch (e) {
    if (errno(e) === "ENOENT" || errno(e) === "ENOTDIR") return false;
    throw e;
  }
}

/** How many names the file at the path has (its hard links), or 0 when there is none. */
export function linkCount(abs: string): number {
  try {
    return statSync(abs).nlink;
  } catch (e) {
    if (errno(e) === "ENOENT" || errno(e) === "ENOTDIR") return 0;
    throw e;
  }
}

/** Whether a resolved path is the resolved folder `top` or lies under it. */
export const isUnder = (top: string, p: string) =>
  p === top || p.startsWith(top.endsWith(sep) ? top : top + sep);

/**
 * A file's stamp, taken without following a link: null when nothing is there, "other" for a link
 * or anything but a regular file, whose stamp says nothing of what it leads to.
 */
export function stampOf(abs: string): FileStamp | "other" | null {
  try {
    const st = lstatSync(abs, { bigint: true });
    if (!st.isFile()) return "other";
    return {
      size: Number(st.size),
      mtime: String(st.mtimeNs),
      ctime: String(st.ctimeNs),
      ino: String(st.ino),
    };
  } catch (e) {
    if (errno(e) === "ENOENT" || errno(e) === "ENOTDIR") return null;
    throw e;
  }
}

/**
 * Reads at most `cap + 1` bytes of the regular file at `abs`; with `prefix` false, a file whose
 * size is already over `cap` is not read at all (`over`, with no bytes). Anything that is not a
 * regular file (a folder, a pipe, a device) is `not-file` and is checked before opening, then
 * again on the opened descriptor.
 */
export function readBounded(abs: string, cap: number, prefix = true): Bounded {
  try {
    if (!settled(() => statSync(abs)).isFile()) return { kind: "not-file" };
  } catch (e) {
    if (errno(e) === "ENOENT" || errno(e) === "ENOTDIR")
      return { kind: "absent" };
    throw e;
  }
  let fd: number;
  try {
    fd = settled(() => openSync(abs, constants.O_RDONLY | NONBLOCK | NOFOLLOW));
  } catch (e) {
    if (errno(e) === "ENOENT") return { kind: "absent" };
    throw e;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return { kind: "not-file" };
    if (!prefix && st.size > cap)
      return { kind: "file", bytes: Buffer.alloc(0), over: true };
    const limit = cap + 1;
    const chunks: Buffer[] = [];
    let total = 0;
    for (;;) {
      const want = Math.min(limit - total, Math.max(st.size - total + 1, 1024));
      if (want <= 0) break;
      const buf = Buffer.allocUnsafe(want);
      const n = readSync(fd, buf, 0, want, null);
      if (n === 0) break;
      chunks.push(n === want ? buf : buf.subarray(0, n));
      total += n;
    }
    return {
      kind: "file",
      bytes:
        chunks.length === 1
          ? (chunks[0] as Buffer)
          : Buffer.concat(chunks, total),
      over: total > cap,
    };
  } finally {
    closeSync(fd);
  }
}
