// The book-text guard: 8-word shingles of the private rulebook text, searched for in the repo's
// tracked files. Results name files and counts only, never the text.
import { execFileSync } from "node:child_process";
import { closeSync, openSync, readlinkSync, readSync } from "node:fs";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";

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

/** Counts how many distinct shingles of `book` a stream of text chunks holds. */
class ShingleCounter {
  private carry = "";
  private readonly window: string[] = [];
  private readonly hits = new Set<string>();
  private readonly book: ReadonlySet<string>;
  private readonly n: number;
  constructor(book: ReadonlySet<string>, n = SHINGLE_WORDS) {
    this.book = book;
    this.n = n;
  }
  /** Feeds the next piece of text; `last` for the final one. */
  feed(text: string, last = false) {
    const s = this.carry + text;
    // A word may go on in the next piece: hold it back.
    const cut = last
      ? s.length
      : (/[\p{L}\p{N}']+$/u.exec(s)?.index ?? s.length);
    this.carry = s.slice(cut);
    for (const t of tokens(s.slice(0, cut))) {
      this.window.push(t);
      if (this.window.length > this.n) this.window.shift();
      if (this.window.length === this.n) {
        const sh = this.window.join(" ");
        if (this.book.has(sh)) this.hits.add(sh);
      }
    }
  }
  get shared() {
    return this.hits.size;
  }
}

const CHUNK_BYTES = 1024 * 1024;

/**
 * Distinct shingles of `book` in the file at `path`, read in chunks of any total size (review
 * m4 F10), or "binary" when it holds a NUL byte. A read failure throws.
 */
export function countSharedInFile(
  book: ReadonlySet<string>,
  path: string,
  chunkBytes = CHUNK_BYTES,
): { kind: "text"; shared: number } | { kind: "binary" } {
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(chunkBytes);
    const decoder = new StringDecoder("utf8");
    const counter = new ShingleCounter(book);
    for (;;) {
      const n = readSync(fd, buf, 0, chunkBytes, null);
      if (n === 0) break;
      const piece = buf.subarray(0, n);
      if (piece.includes(0)) return { kind: "binary" };
      counter.feed(decoder.write(piece));
    }
    counter.feed(decoder.end(), true);
    return { kind: "text", shared: counter.shared };
  } finally {
    closeSync(fd);
  }
}

/** Tracked files of `repo`, with git's mode (120000: a symlink; 160000: a submodule). */
export const trackedFiles = (repo: string): { file: string; mode: string }[] =>
  execFileSync("git", ["-C", repo, "ls-files", "-s", "-z"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter((l) => l !== "")
    .map((l) => {
      const tab = l.indexOf("\t");
      return { file: l.slice(tab + 1), mode: l.slice(0, l.indexOf(" ")) };
    });

export interface ShingleReport {
  readonly bookShingles: number;
  /** Tracked files of the repo that share a shingle with the book (must be none). */
  readonly repoHits: readonly { file: string; shared: number }[];
  readonly repoFilesScanned: number;
  /** Tracked files not scanned, by name: binaries (a NUL byte) and submodules. */
  readonly skipped: readonly { file: string; reason: "binary" | "submodule" }[];
  /** Tracked files that could not be read (must be none: the check would be incomplete). */
  readonly unreadable: readonly { file: string; error: string }[];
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
  const skipped: { file: string; reason: "binary" | "submodule" }[] = [];
  const unreadable: { file: string; error: string }[] = [];
  let scanned = 0;
  for (const { file, mode } of trackedFiles(args.repo)) {
    if (mode === "160000") {
      skipped.push({ file, reason: "submodule" });
      continue;
    }
    const path = join(args.repo, file);
    let r: ReturnType<typeof countSharedInFile>;
    try {
      // A tracked symlink is its link text, as git stores it.
      r =
        mode === "120000"
          ? { kind: "text", shared: countShared(book, readlinkSync(path)) }
          : countSharedInFile(book, path);
    } catch (e) {
      unreadable.push({
        file,
        error: (e as NodeJS.ErrnoException).code ?? String(e),
      });
      continue;
    }
    if (r.kind === "binary") {
      skipped.push({ file, reason: "binary" });
      continue;
    }
    scanned++;
    if (r.shared > 0) repoHits.push({ file, shared: r.shared });
  }
  const campaign = new Set<string>();
  for (const [path, text] of Object.entries(args.campaignFiles))
    if (!path.startsWith("rulebook/"))
      for (const s of shingles(text)) if (book.has(s)) campaign.add(s);
  return {
    bookShingles: book.size,
    repoHits,
    repoFilesScanned: scanned,
    skipped,
    unreadable,
    campaignShared: campaign.size,
  };
}
