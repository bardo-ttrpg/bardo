// The book-text guard, on invented text (never book text): shingles, shared counts, and a scan
// of a throwaway git repository's tracked files.
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  countShared,
  countSharedInFile,
  shingleReport,
  shingles,
  tokens,
} from "../src/shingles.ts";

const BOOK =
  "When the lantern gutters, every traveller in the hall must name one thing they fear, and the keeper writes it in chalk upon the door.";

describe("shingles", () => {
  it("are runs of 8 lower-case words, punctuation and case ignored", () => {
    expect(tokens("The Keeper's door, CHALKED!")).toEqual([
      "the",
      "keeper's",
      "door",
      "chalked",
    ]);
    const s = shingles(BOOK);
    expect(s.size).toBe(tokens(BOOK).length - 7);
    expect(s.has("when the lantern gutters every traveller in the")).toBe(true);
    expect(shingles("one two three four five six seven").size).toBe(0);
  });
  it("counts shared shingles: 8 words in a row match, 7 do not", () => {
    const book = shingles(BOOK);
    expect(
      countShared(
        book,
        "Notes: WHEN the lantern gutters, every traveller in the inn.",
      ),
    ).toBe(1);
    expect(
      countShared(book, "when the lantern gutters every traveller in a hall"),
    ).toBe(0);
    expect(countShared(book, BOOK)).toBe(book.size);
  });
});

describe("shingleReport", () => {
  const repo = mkdtempSync(join(tmpdir(), "bardo-shingles-"));
  afterAll(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...a: string[]) =>
    execFileSync("git", ["-C", repo, ...a], { stdio: "ignore" });
  git("init", "-q");
  writeFileSync(join(repo, "clean.md"), "Our own rules: roll two dice.\n");
  writeFileSync(
    join(repo, "copied.md"),
    "As the book says: every traveller in the hall must name one thing they fear.\n",
  );
  writeFileSync(join(repo, "binary.bin"), Buffer.from([0, 1, 2, 3]));
  writeFileSync(join(repo, "untracked.md"), BOOK);
  git("add", "clean.md", "copied.md", "binary.bin");

  it("names tracked files that share a shingle, skips binaries and untracked files, and counts the campaign's own", () => {
    const r = shingleReport({
      book: BOOK,
      repo,
      campaignFiles: {
        "rules/fear.md": BOOK,
        "rulebook/book.txt": BOOK, // the copy of the book itself is not counted
      },
    });
    expect(r.bookShingles).toBe(shingles(BOOK).size);
    expect(r.repoFilesScanned).toBe(2);
    expect(r.repoHits).toEqual([{ file: "copied.md", shared: 4 }]);
    expect(r.skipped).toEqual([{ file: "binary.bin", reason: "binary" }]);
    expect(r.unreadable).toEqual([]);
    expect(r.campaignShared).toBe(shingles(BOOK).size);
    // the report names files and counts, never the text
    expect(JSON.stringify(r)).not.toMatch(/traveller/);
  });
});

describe("files of any size (review m4 F10)", () => {
  const dir = mkdtempSync(join(tmpdir(), "bardo-shingles-big-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const book = shingles(BOOK);

  it("streams a file in chunks: the same count at any chunk size, words cut at a boundary included", () => {
    const f = join(dir, "small.md");
    // invented accented words too, so a chunk boundary can fall inside a UTF-8 sequence
    const accented =
      "Über die Brücke gehen wir öfter als früher, sagt die Fährfrau.";
    writeFileSync(f, `${BOOK}\n${accented}\n${BOOK}`);
    const accentedBook = shingles(accented);
    for (const chunk of [1, 2, 3, 5, 7, 64, 1 << 20]) {
      expect(countSharedInFile(book, f, chunk), `chunk ${chunk}`).toEqual({
        kind: "text",
        shared: book.size,
      });
      expect(countSharedInFile(accentedBook, f, chunk)).toEqual({
        kind: "text",
        shared: accentedBook.size,
      });
    }
  });

  it("finds a shingle planted before and after 5 MiB of blanks", () => {
    const f = join(dir, "big.md");
    writeFileSync(
      f,
      `Every traveller in the hall must name one thing.${" ".repeat(5 * 1024 * 1024)}The keeper writes it in chalk upon the door.\n`,
    );
    expect(countSharedInFile(book, f)).toEqual({ kind: "text", shared: 4 });
  });

  it("a file with a NUL byte is binary, wherever the NUL is", () => {
    const f = join(dir, "late-nul.bin");
    writeFileSync(f, Buffer.concat([Buffer.from(BOOK), Buffer.alloc(1)]));
    expect(countSharedInFile(book, f, 16)).toEqual({ kind: "binary" });
  });

  it("the report: big files scanned, binaries listed as skipped, a read failure listed as unreadable", () => {
    const repo = mkdtempSync(join(dir, "repo-"));
    const git = (...a: string[]) =>
      execFileSync("git", ["-C", repo, ...a], { stdio: "ignore" });
    git("init", "-q");
    writeFileSync(
      join(repo, "big.md"),
      `Every traveller in the hall must name one thing.${" ".repeat(5 * 1024 * 1024)}\n`,
    );
    writeFileSync(join(repo, "blob.bin"), Buffer.from([1, 0, 2]));
    writeFileSync(join(repo, "gone.md"), "soon deleted\n");
    symlinkSync(".", join(repo, "here")); // a link to a folder: git tracks its text
    git("add", "big.md", "blob.bin", "gone.md", "here");
    unlinkSync(join(repo, "gone.md"));
    const r = shingleReport({ book: BOOK, repo, campaignFiles: {} });
    expect(r.repoHits).toEqual([{ file: "big.md", shared: 2 }]);
    expect(r.repoFilesScanned).toBe(2); // big.md and the link's own text
    expect(r.skipped).toEqual([{ file: "blob.bin", reason: "binary" }]);
    expect(r.unreadable.map((u) => u.file)).toEqual(["gone.md"]);
    expect(r.unreadable[0]?.error).toMatch(/ENOENT/);
  });
});
