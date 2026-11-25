// Invariants the review of m5 no-comments found unpinned in the CLI: malformed data marks in the
// output boundary and the repair hint on an error that carries a report.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { dataRanges, PATHS_HIDDEN_HINT } from "../src/boundary.ts";
import { bardoBin, bardoIn, cleanup, copyExample } from "./helpers.ts";

const made: string[] = [];
const fresh = () => {
  const d = copyExample();
  made.push(join(d, ".."));
  return d;
};
afterAll(() => {
  for (const d of made) cleanup(d);
});

/** The example with the pilgrim hidden behind shown_as, filed under its real name. */
const sisterIde = (dir: string) => {
  const from = join(dir, "npcs/hooded-pilgrim.md");
  writeFileSync(
    join(dir, "npcs/sister-ide.md"),
    readFileSync(from, "utf8").replace("id: hooded-pilgrim", "id: sister-ide"),
  );
  rmSync(from);
};

describe("dataRanges: marks that do not pair up leave the source of the text unknown", () => {
  const O = "\u0002";
  const C = "\u0003";
  it("pairs up one open and one close", () => {
    expect(dataRanges(`a${O}bc${C}d`, "abcd")).toEqual([[1, 3]]);
    expect(dataRanges(`${O}ab${C}${O}c${C}`, "abc")).toEqual([
      [0, 2],
      [2, 3],
    ]);
  });
  it("an open inside an open is not a pair", () => {
    expect(dataRanges(`a${O}b${O}c${C}d`, "abcd")).toBeNull();
    expect(dataRanges(`${O}${O}ab${C}${C}`, "ab")).toBeNull();
  });
  it("a close with no open, an unclosed open, or text that differs is not a pair", () => {
    expect(dataRanges(`a${C}b`, "ab")).toBeNull();
    expect(dataRanges(`a${O}b`, "ab")).toBeNull();
    expect(dataRanges(`a${O}b${C}`, "ax")).toBeNull();
  });
});

describe("undo names an entity it removes as the party knows it, from the file as it was", () => {
  it("an added NPC hidden behind shown_as is restored away with nothing named: no id, no path, no name", async () => {
    const dir = fresh();
    const add = await bardoIn(
      dir,
      "add",
      "npc",
      "Marrow",
      "--shown-as",
      "a gaunt stranger",
      "--at",
      "lantern-inn",
      "--json",
    );
    expect(add.json, add.stdout + add.stderr).toMatchObject({ ok: true });
    const r = await bardoIn(dir, "undo", "--json");
    expect(r.json, r.stdout + r.stderr).toMatchObject({ ok: true });
    const files = (r.json as unknown as { data: { files: unknown[] } }).data
      .files;
    // an add is not in the party's view: undo names no file of it (review m10-fixes-4 P2-1)
    expect(files).toEqual([]);
    expect(JSON.stringify(r.json)).not.toMatch(/marrow/i);
    const text = await bardoIn(
      dir,
      "add",
      "npc",
      "Marrow",
      "--shown-as",
      "a gaunt stranger",
      "--at",
      "lantern-inn",
    );
    expect(text.code).toBe(0);
    const undone = await bardoIn(dir, "undo");
    expect(undone.stdout).toMatch(
      /^Undid event \d+ \(an event hidden from the party\)\.\n$/,
    );
    expect(undone.stdout).not.toMatch(/marrow/i);
  });
});

describe("an error that carries a report names check --gm when a path is shown with a hidden name replaced", () => {
  const crash = (dir: string, who: string) => {
    const crashed = bardoBin(dir, ["counter", who, "hp", "-1", "--json"], {
      BARDO_TESTING: "1",
      BARDO_TEST_FAULT: "journal",
    });
    expect(crashed.code, crashed.stdout + crashed.stderr).toBe(86);
  };
  const hintOf = (r: { json: unknown }) =>
    String((r.json as { error?: { hint?: string } }).error?.hint);

  it("a pending journal that writes a hidden-name path gets the hint, and no hidden name", async () => {
    const dir = fresh();
    sisterIde(dir);
    crash(dir, "sister-ide");
    const r = await bardoIn(dir, "check", "--json");
    expect(r.json).toMatchObject({
      ok: false,
      error: { code: "PENDING_RECOVERY" },
    });
    expect(hintOf(r)).toContain(PATHS_HIDDEN_HINT);
    expect(JSON.stringify(r.json)).not.toMatch(/sister/i);
    const text = await bardoIn(dir, "check");
    expect(text.stderr + text.stdout).not.toMatch(/sister/i);
  });
  it("one whose paths hide nothing gets no such hint", async () => {
    const dir = fresh();
    crash(dir, "hollis");
    const r = await bardoIn(dir, "check", "--json");
    expect(r.json).toMatchObject({
      ok: false,
      error: { code: "PENDING_RECOVERY" },
    });
    expect(hintOf(r)).not.toContain(PATHS_HIDDEN_HINT);
  });
});
