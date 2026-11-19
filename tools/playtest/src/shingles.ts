// The book-text guard: 8-word shingles of the private rulebook text, searched for in the repo's
// tracked files. Results name files and counts only, never the text.
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export const SHINGLE_WORDS = 8;

export const tokens = (text: string) =>
  text.toLowerCase().match(/[\p{L}\p{N}]+(?:'[\p{L}]+)?/gu) ?? [];

/** Every run of `n` consecutive words of `text`, joined by single spaces. */
export function shingles(text: string, n = SHINGLE_WORDS): Set<string> {
  const t = tokens(text);
  const out = new Set<string>();
  for (let i = 0; i + n <= t.length; i++) out.add(t.slice(i, i + n).join(" "));
  return out;
}

/** How many distinct shingles of `book` appear in `text`. */
export function countShared(book: ReadonlySet<string>, text: string): number {
  let n = 0;
  for (const s of shingles(text)) if (book.has(s)) n++;
  return n;
}

const MAX_BYTES = 4 * 1024 * 1024;

const readText = (path: string): string | null => {
  try {
    if (statSync(path).size > MAX_BYTES) return null;
    const buf = readFileSync(path);
    if (buf.includes(0)) return null; // binary
    return buf.toString("utf8");
  } catch {
    return null; // deleted in the working tree
  }
};

export const trackedFiles = (repo: string): string[] =>
  execFileSync("git", ["-C", repo, "ls-files", "-z"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter((f) => f !== "");

export interface ShingleReport {
  readonly bookShingles: number;
  /** Tracked files of the repo that share a shingle with the book (must be none). */
  readonly repoHits: readonly { file: string; shared: number }[];
  readonly repoFilesScanned: number;
  /** Shingles the campaign's own files share with the book (for information only). */
  readonly campaignShared: number;
}

export function shingleReport(args: {
  readonly book: string;
  readonly repo: string;
  readonly campaignFiles: Readonly<Record<string, string>>;
}): ShingleReport {
  const book = shingles(args.book);
  const repoHits: { file: string; shared: number }[] = [];
  let scanned = 0;
  for (const f of trackedFiles(args.repo)) {
    const text = readText(join(args.repo, f));
    if (text === null) continue;
    scanned++;
    const shared = countShared(book, text);
    if (shared > 0) repoHits.push({ file: f, shared });
  }
  const campaign = new Set<string>();
  for (const [path, text] of Object.entries(args.campaignFiles))
    if (!path.startsWith("rulebook/"))
      for (const s of shingles(text)) if (book.has(s)) campaign.add(s);
  return {
    bookShingles: book.size,
    repoHits,
    repoFilesScanned: scanned,
    campaignShared: campaign.size,
  };
}
