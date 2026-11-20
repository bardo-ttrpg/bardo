import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { sep } from "node:path";
import {
  CALENDAR_PATH,
  ENTITY_FOLDERS,
  GEOGRAPHY_PATH,
  HISTORY_PATH,
  MARKETS_PATH,
  MAX_CALENDAR_FILE_BYTES,
  MAX_ENTITY_FILE_BYTES,
  MAX_KNOWLEDGE_FILE_BYTES,
  MAX_PACK_FILE_BYTES,
  MAX_RULE_FILE_BYTES,
  MAX_WORLD_FILE_BYTES,
  PACK_PATH,
} from "@bardo/core";

const MB = 1024 * 1024;

/**
 * How many bytes of a campaign file the store reads. `parsed`: the file's parser refuses
 * anything over `bytes` as too large before it looks at the text, so a file over the cap is
 * read as its first `bytes + 1` bytes and refused by its parser exactly as the whole file
 * would be. Otherwise a file over the cap is refused by the store. `null`: no cap (the event
 * and dice logs, which grow with the campaign).
 */
export type Cap = { readonly bytes: number; readonly parsed: boolean } | null;

const WORLD_FILES: ReadonlyMap<string, number> = new Map([
  [CALENDAR_PATH, MAX_CALENDAR_FILE_BYTES],
  [PACK_PATH, MAX_PACK_FILE_BYTES],
  [GEOGRAPHY_PATH, MAX_WORLD_FILE_BYTES],
  [HISTORY_PATH, MAX_WORLD_FILE_BYTES],
  [MARKETS_PATH, MAX_WORLD_FILE_BYTES],
]);

const inFolder = (rel: string, folder: string) =>
  rel.startsWith(`${folder}/`) &&
  rel.endsWith(".md") &&
  !rel.slice(folder.length + 1).includes("/");

/** The largest journal or undo image a command writes: 2,000 entity files of 64 KB, twice. */
export const MAX_JOURNAL_BYTES = 256 * MB;

export function capOf(rel: string): Cap {
  const world = WORLD_FILES.get(rel);
  if (world !== undefined) return { bytes: world, parsed: true };
  if (ENTITY_FOLDERS.some((f) => inFolder(rel, f)))
    return { bytes: MAX_ENTITY_FILE_BYTES, parsed: true };
  if (inFolder(rel, "knowledge"))
    return { bytes: MAX_KNOWLEDGE_FILE_BYTES, parsed: true };
  if (inFolder(rel, "rules"))
    return { bytes: MAX_RULE_FILE_BYTES, parsed: true };
  if (rel === ".bardo/events.jsonl" || rel === ".bardo/dice.jsonl") return null;
  if (rel === ".bardo/pending.json" || rel.startsWith(".bardo/undo/"))
    return { bytes: MAX_JOURNAL_BYTES, parsed: false };
  if (rel === "bardo.json" || rel.startsWith(".bardo/"))
    return { bytes: 4 * MB, parsed: false };
  return { bytes: 16 * MB, parsed: false };
}

/** Removes a temp file of ours that a failed write left; best effort, as the write already failed. */
export function removeTemp(tmp: string) {
  try {
    unlinkSync(tmp);
  } catch {
    // gone already, or not removable: the write's own error is the one to report
  }
}

export const tempName = (abs: string) =>
  `${abs}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;

/**
 * Writes `content` to a new temp file next to `abs` and syncs it, for the store to rename over
 * `abs`. The temp file is created exclusively and without following a link at its name; after
 * writing, its resolved path must lie under the resolved campaign folder `root`. When it does
 * not (a folder was swapped for a link after the store's link check), the temp file is removed
 * and the answer is "outside". Node cannot open relative to a folder handle, so a swap between
 * this check and the rename is not closed; the rename then finds no temp file and fails.
 */
export function writeTemp(
  abs: string,
  content: string,
  root: string,
  tmp = tempName(abs),
): string | "outside" {
  const fd = openSync(
    tmp,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW,
  );
  let ino: number;
  try {
    const bytes = Buffer.from(content, "utf8");
    for (let at = 0; at < bytes.length; )
      at += writeSync(fd, bytes, at, bytes.length - at);
    fsyncSync(fd);
    ino = fstatSync(fd).ino;
  } catch (e) {
    closeSync(fd);
    removeTemp(tmp);
    throw e;
  }
  closeSync(fd);
  const real = resolved(tmp);
  if (real !== null && isUnder(root, real) && statSync(real).ino === ino)
    return tmp;
  for (const p of [real, tmp])
    try {
      if (p !== null && statSync(p).ino === ino) unlinkSync(p);
    } catch {
      // already gone
    }
  return "outside";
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
export type Bounded =
  | { readonly kind: "file"; readonly bytes: Buffer; readonly over: boolean }
  | { readonly kind: "absent" }
  | { readonly kind: "not-file" };

// Absent on Windows, which keeps no named pipes among files. Elsewhere it makes opening a
// pipe return at once, so the type check after opening cannot hang either.
const NONBLOCK = constants.O_NONBLOCK ?? 0;
// Absent on Windows. The store reads resolved paths, so a link found at one was planted after
// resolving: opening it fails instead of following it.
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;

const errno = (e: unknown) =>
  typeof e === "object" && e !== null && "code" in e ? e.code : undefined;

/** The path with every link resolved, or null when nothing is there (a dangling link included). */
export function resolved(abs: string): string | null {
  try {
    return realpathSync.native(abs);
  } catch (e) {
    if (errno(e) === "ENOENT" || errno(e) === "ENOTDIR") return null;
    throw e;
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
 * Reads at most `cap + 1` bytes of the regular file at `abs` (all of it when `cap` is null).
 * Anything that is not a regular file (a folder, a pipe, a device) is `not-file` and is
 * checked before opening, then again on the opened descriptor.
 */
export function readBounded(abs: string, cap: number | null): Bounded {
  try {
    if (!statSync(abs).isFile()) return { kind: "not-file" };
  } catch (e) {
    if (errno(e) === "ENOENT" || errno(e) === "ENOTDIR")
      return { kind: "absent" };
    throw e;
  }
  let fd: number;
  try {
    fd = openSync(abs, constants.O_RDONLY | NONBLOCK | NOFOLLOW);
  } catch (e) {
    if (errno(e) === "ENOENT") return { kind: "absent" };
    throw e;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return { kind: "not-file" };
    const limit = cap === null ? Number.POSITIVE_INFINITY : cap + 1;
    const chunks: Buffer[] = [];
    let total = 0;
    for (;;) {
      const want = Math.min(
        limit - total,
        Math.max(st.size - total + 1, 64 * 1024),
      );
      if (want <= 0) break;
      const buf = Buffer.allocUnsafe(want);
      const n = readSync(fd, buf, 0, want, null);
      if (n === 0) break;
      chunks.push(n === want ? buf : buf.subarray(0, n));
      total += n;
    }
    return {
      kind: "file",
      bytes: Buffer.concat(chunks, total),
      over: cap !== null && total > cap,
    };
  } finally {
    closeSync(fd);
  }
}
