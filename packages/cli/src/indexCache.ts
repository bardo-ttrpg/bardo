// The entity index cache, .bardo/cache/index.json (M3: a seeded world holds up to 2,000 places,
// and reading every entity file through the Effect file system took about 400 ms a pass).
//
// It is never the source of truth. Each entry keeps a file's text and hash together with the
// file's size, modification and change times and inode, and is used only while the file still
// stats exactly so; anything else reads the file itself. A file changed within the last two
// seconds is not cached (a filesystem with coarse times could change it again without moving
// them). Deleting the cache, or a cache that does not parse, only costs time: it is rebuilt on
// the next read. The commit re-hashes every file a decision read under the lock (STALE), so
// even a wrong entry could never let a change through.
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { sha256Hex } from "@bardo/core";

export const INDEX_PATH = ".bardo/cache/index.json";
const VERSION = 1;
const RACY_MS = 2000;
const MAX_CACHED_FILE = 16 * 1024;
const MAX_CACHE_BYTES = 8 * 1024 * 1024;

interface Entry {
  readonly k: string; // size:mtime:ctime:inode when cached
  readonly h: string; // sha-256 of the text
  readonly t: string; // the text
}

export interface IndexCache {
  /** A campaign file's text and hash (null: it does not exist), from the cache when fresh. */
  readonly read: (
    rel: string,
  ) => { readonly text: string; readonly hash: string } | null;
  /** Writes the cache back when it changed (best effort: a failure is ignored). */
  readonly flush: () => void;
}

export function openIndex(root: string): IndexCache {
  const file = join(root, ...INDEX_PATH.split("/"));
  let files: Record<string, Entry> = {};
  try {
    const o = JSON.parse(readFileSync(file, "utf8")) as {
      v?: unknown;
      files?: unknown;
    };
    if (o.v === VERSION && typeof o.files === "object" && o.files !== null)
      files = o.files as Record<string, Entry>;
  } catch {
    files = {}; // missing or damaged: rebuilt as files are read
  }
  let dirty = false;
  const read = (rel: string) => {
    const abs = join(root, ...rel.split("/"));
    let st: ReturnType<typeof statSync>;
    try {
      st = statSync(abs);
    } catch (e) {
      if ((e as { code?: string }).code === "ENOENT") {
        if (Object.hasOwn(files, rel)) {
          delete files[rel];
          dirty = true;
        }
        return null;
      }
      throw e;
    }
    const key = `${st.size}:${st.mtimeMs}:${st.ctimeMs}:${st.ino}`;
    const hit = Object.hasOwn(files, rel) ? files[rel] : undefined;
    if (
      hit &&
      hit.k === key &&
      typeof hit.t === "string" &&
      typeof hit.h === "string"
    )
      return { text: hit.t, hash: hit.h };
    const text = readFileSync(abs, "utf8");
    const hash = sha256Hex(text);
    const settled = Date.now() - RACY_MS;
    if (
      st.size <= MAX_CACHED_FILE &&
      st.mtimeMs < settled &&
      st.ctimeMs < settled
    ) {
      files[rel] = { k: key, h: hash, t: text };
      dirty = true;
    } else if (hit) {
      delete files[rel];
      dirty = true;
    }
    return { text, hash };
  };
  const flush = () => {
    if (!dirty) return;
    dirty = false;
    try {
      const text = JSON.stringify({ v: VERSION, files });
      if (text.length > MAX_CACHE_BYTES) {
        rmSync(file, { force: true });
        return;
      }
      mkdirSync(join(root, ".bardo", "cache"), { recursive: true });
      const tmp = `${file}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
      writeFileSync(tmp, text);
      renameSync(tmp, file);
    } catch {
      // The cache is only an index: a failure to write it changes nothing.
    }
  };
  return { read, flush };
}
