// The book-text guard, on invented text (never book text): shingles, shared counts, and a scan
// of a throwaway git repository's tracked files.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  countShared,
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
    expect(r.campaignShared).toBe(shingles(BOOK).size);
    // the report names files and counts, never the text
    expect(JSON.stringify(r)).not.toMatch(/traveller/);
  });
});
