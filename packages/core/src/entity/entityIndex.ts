import { isRecord } from "../guards.ts";
import { isSha256, type Sha256 } from "../hash.ts";
import {
  ENTITY_FOLDERS,
  ENTITY_KINDS,
  type EntityHeader,
} from "./entityFile.ts";

/**
 * The entity index: what Bardo last read of each entity file, kept in `.bardo/index/` so a
 * command reads and parses only the files that changed since. It is derived, never the truth:
 * an entry is used only while the file's stamp (size, times, inode) is the one it recorded, or
 * its text hashes to the entry's hash, and a damaged shard reads as empty.
 */
export const INDEX_FOLDER = ".bardo/index";
export const INDEX_SHARDS = 64;
const INDEX_VERSION = 1;

/** What the file system says of a file: equal stamps mean the file was not written since. */
export interface FileStamp {
  readonly size: number;
  readonly mtime: string;
  readonly ctime: string;
  readonly ino: string;
}

/**
 * One entity file as Bardo read it: the hash of its text, its stamp when Bardo could trust it,
 * and its header (null for a Markdown file that is no entity). Its id, kind, place or holder
 * and hidden fields (shown-as, secrets) are the header's.
 */
export interface IndexEntry {
  readonly path: string;
  readonly hash: Sha256;
  readonly stamp: FileStamp | null;
  readonly header: EntityHeader | null;
}

/** The shard a path's entry lives in (FNV-1a), so a commit rewrites only the shards it touched. */
export const shardOf = (path: string): number => {
  let h = 0x811c9dc5;
  for (let i = 0; i < path.length; i++) {
    h ^= path.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h % INDEX_SHARDS;
};

export const shardPath = (n: number) =>
  `${INDEX_FOLDER}/${n.toString(16).padStart(2, "0")}.json`;

const SHARD_PATH = /^\.bardo\/index\/([0-9a-f]{2})\.json$/;

/** The shard number of an index path, or null when it is none. */
export const shardNumber = (rel: string): number | null => {
  const m = SHARD_PATH.exec(rel);
  const n = m?.[1] === undefined ? Number.NaN : Number.parseInt(m[1], 16);
  return Number.isInteger(n) && n < INDEX_SHARDS ? n : null;
};

export const sameStamp = (a: FileStamp, b: FileStamp) =>
  a.size === b.size &&
  a.mtime === b.mtime &&
  a.ctime === b.ctime &&
  a.ino === b.ino;

/**
 * Whether a stamp can stand for the file's text: its last change (ctime, which no tool can set
 * back) lies at least `settleMs` in the past, so a later write within the file system's time
 * granularity cannot leave the stamp as it was.
 */
export const settled = (stamp: FileStamp, nowMs: number, settleMs: number) =>
  Number(BigInt(stamp.ctime) / 1_000_000n) <= nowMs - settleMs;

const isDigits = (x: unknown): x is string =>
  typeof x === "string" && /^\d{1,40}$/.test(x);

const isStamp = (x: unknown): x is FileStamp =>
  isRecord(x) &&
  Number.isSafeInteger(x.size) &&
  (x.size as number) >= 0 &&
  isDigits(x.mtime) &&
  isDigits(x.ctime) &&
  isDigits(x.ino);

const isObject = (x: unknown) => isRecord(x) && !Array.isArray(x);

/** The shape of a header as Bardo wrote it; the shard's checksum guards the rest. */
const isHeader = (x: unknown): x is EntityHeader =>
  isRecord(x) &&
  ENTITY_KINDS.includes(x.kind as EntityHeader["kind"]) &&
  typeof x.id === "string" &&
  typeof x.name === "string" &&
  (x.at === null || typeof x.at === "string") &&
  Array.isArray(x.exits) &&
  isObject(x.facts) &&
  isObject(x.counters) &&
  Array.isArray(x.conditions) &&
  isObject(x.managed) &&
  isObject(x.secret) &&
  Array.isArray(x.extra);

const isEntityFilePath = (path: string) =>
  path.endsWith(".md") &&
  ENTITY_FOLDERS.some(
    (f) =>
      path.startsWith(`${f}/`) &&
      path.length > f.length + 4 &&
      !path.slice(f.length + 1).includes("/"),
  );

/**
 * A shard's entries, or null when its text is not a whole shard `n` made by `made` (damaged, cut
 * short, edited, or written by another Bardo, whose parser may read a file otherwise): then the
 * files it covered are read again.
 */
export function parseShard(
  text: string,
  n: number,
  hash: (text: string) => string,
  made: string,
): readonly IndexEntry[] | null {
  const cut = text.indexOf("\n");
  if (cut < 0) return null;
  let head: unknown;
  let entries: unknown;
  const body = text.slice(cut + 1).replace(/\n$/, "");
  try {
    head = JSON.parse(text.slice(0, cut));
    if (
      !isRecord(head) ||
      head.v !== INDEX_VERSION ||
      head.shard !== n ||
      head.made !== made
    )
      return null;
    if (head.sum !== hash(body)) return null;
    entries = JSON.parse(body);
  } catch {
    return null;
  }
  if (!Array.isArray(entries)) return null;
  const out: IndexEntry[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    if (
      !isRecord(e) ||
      typeof e.path !== "string" ||
      !isEntityFilePath(e.path) ||
      shardOf(e.path) !== n ||
      seen.has(e.path) ||
      !isSha256(e.hash) ||
      !(e.stamp === null || isStamp(e.stamp)) ||
      !(e.header === null || isHeader(e.header))
    )
      return null;
    seen.add(e.path);
    out.push({
      path: e.path,
      hash: e.hash,
      stamp: e.stamp,
      header: e.header,
    });
  }
  return out;
}

/** Shard `n` holding `entries` (all of whose paths are in it), in path order. */
export function shardText(
  entries: readonly IndexEntry[],
  n: number,
  hash: (text: string) => string,
  made: string,
): string {
  const body = JSON.stringify(
    [...entries]
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
      .map((e) => ({
        path: e.path,
        hash: e.hash,
        stamp: e.stamp,
        header: e.header,
      })),
  );
  return `${JSON.stringify({ bardo: "index", v: INDEX_VERSION, made, shard: n, sum: hash(body) })}\n${body}\n`;
}

/**
 * The shard writes that bring the index from `before` (each shard's entries as read, null for a
 * shard that was missing or damaged) to `after`: a shard is written only when its entries
 * differ, and removed when it has none left.
 */
export function indexWrites(
  before: ReadonlyMap<number, readonly IndexEntry[] | null>,
  after: Iterable<IndexEntry>,
  hash: (text: string) => string,
  made: string,
): { readonly path: string; readonly content: string | null }[] {
  const shards = new Map<number, IndexEntry[]>();
  for (const e of after) {
    const n = shardOf(e.path);
    shards.set(n, [...(shards.get(n) ?? []), e]);
  }
  const out: { path: string; content: string | null }[] = [];
  for (let n = 0; n < INDEX_SHARDS; n++) {
    const now = shards.get(n) ?? [];
    const was = before.get(n);
    if (was !== undefined && was !== null && sameEntries(was, now)) continue;
    if (now.length === 0) {
      if (was === undefined) continue;
      out.push({ path: shardPath(n), content: null });
    } else
      out.push({ path: shardPath(n), content: shardText(now, n, hash, made) });
  }
  return out;
}

function sameEntries(a: readonly IndexEntry[], b: readonly IndexEntry[]) {
  if (a.length !== b.length) return false;
  const byPath = new Map(a.map((e) => [e.path, e]));
  return b.every((e) => {
    const o = byPath.get(e.path);
    return (
      o !== undefined &&
      (o === e ||
        (o.hash === e.hash &&
          (o.stamp === null
            ? e.stamp === null
            : e.stamp !== null && sameStamp(o.stamp, e.stamp)) &&
          (o.header === e.header ||
            JSON.stringify(o.header) === JSON.stringify(e.header))))
    );
  });
}
