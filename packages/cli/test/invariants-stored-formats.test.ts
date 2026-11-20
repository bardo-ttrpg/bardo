// The on-disk shapes of .bardo/ files, pinned (m5 no-comments). Some field names look like they
// could be renamed (`before`/`after` mean different things in different files); they are STORED
// data and may never change without a migration.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bardoBin, bardoIn, cleanup, copyExample, lines } from "./helpers.ts";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const COUNTER = ["counter", "hollis", "hp", "-1", "--json"];

describe("event files, undo images and the journal", () => {
  it("an event's files[] holds sha256 hashes: before and after", async () => {
    const dir = copyExample();
    try {
      const was = readFileSync(join(dir, "npcs/hollis.md"), "utf8");
      expect((await bardoIn(dir, ...COUNTER)).code).toBe(0);
      const now = readFileSync(join(dir, "npcs/hollis.md"), "utf8");
      const events = lines(join(dir, ".bardo/events.jsonl"));
      const last = events[events.length - 1];
      const file = last.files.find(
        (f: { path: string }) => f.path === "npcs/hollis.md",
      );
      expect(file).toEqual({
        path: "npcs/hollis.md",
        before: sha(was),
        after: sha(now),
      });
    } finally {
      cleanup(dir);
    }
  });

  it("an undo image's files[] holds the text before, and the hash after", async () => {
    const dir = copyExample();
    try {
      const was = readFileSync(join(dir, "npcs/hollis.md"), "utf8");
      expect((await bardoIn(dir, ...COUNTER)).code).toBe(0);
      const now = readFileSync(join(dir, "npcs/hollis.md"), "utf8");
      const seq = lines(join(dir, ".bardo/events.jsonl")).at(-1).seq;
      const blob = JSON.parse(
        readFileSync(join(dir, `.bardo/undo/${seq}.json`), "utf8"),
      );
      expect(blob).toMatchObject({ v: 1, seq });
      expect(blob.files).toContainEqual({
        path: "npcs/hollis.md",
        before: was,
        after: sha(now),
      });
      expect(
        typeof blob.state?.after === "string" || blob.state === undefined,
      ).toBe(true);
    } finally {
      cleanup(dir);
    }
  });

  it("the journal holds the new text and the hash of what the file held before", () => {
    const dir = copyExample();
    try {
      const was = readFileSync(join(dir, "npcs/hollis.md"), "utf8");
      const crashed = bardoBin(dir, COUNTER, {
        BARDO_TESTING: "1",
        BARDO_TEST_FAULT: "journal",
      });
      expect(crashed.code).toBe(86);
      const file = join(dir, ".bardo/pending.json");
      expect(existsSync(file)).toBe(true);
      const journal = JSON.parse(readFileSync(file, "utf8"));
      expect(journal.v).toBe(2);
      const write = journal.writes.find(
        (w: { path: string }) => w.path === "npcs/hollis.md",
      );
      expect(write.before).toBe(sha(was));
      expect(typeof write.content).toBe("string");
      expect(write.content).not.toBe(was);
      expect(journal.undo.files[0].before).toBe(was);
      expect(journal.undo.files[0].after).toBe(sha(write.content));
    } finally {
      cleanup(dir);
    }
  });
});
