// M14 part 3: puzzles. The solution is the GM's alone; hints are given in order and are the
// party's once given; every answer tried is logged, and the reply says only solved or not.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  bardoIn,
  cleanup,
  copyExample,
  copyShippedExample,
} from "./helpers.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
const ok = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r;
};
const code = async (dir: string, ...args: string[]) =>
  (
    (await bardoIn(dir, ...args, "--json")).json?.error as
      | { code?: string }
      | undefined
  )?.code;
const campaign = async () => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  await ok(dir, "module", "on", "puzzles");
  return dir;
};
const PLAYER_VIEWS = [
  ["puzzle"],
  ["puzzle", "--as", "wren"],
  ["puzzle", "show", "door"],
  ["history", "-n", "100"],
  ["history", "-n", "100", "--as", "tamsin"],
  ["scene"],
  ["brief", "--long"],
  ["session", "draft"],
  ["search", "moon"],
  ["check"],
];
const views = async (dir: string) => {
  const out: string[] = [];
  for (const v of PLAYER_VIEWS)
    for (const json of [[], ["--json"]])
      out.push(
        (await bardoIn(dir, ...v, ...json)).stdout
          .replace(/"revision":\d+/g, "")
          .replace(/"ts":"[^"]*"/g, ""),
      );
  return out;
};

describe("puzzles", () => {
  it("are a module: off by default, MODULE_OFF", async () => {
    const dir = copyExample();
    made.push(join(dir, ".."));
    expect(await code(dir, "puzzle")).toBe("MODULE_OFF");
    expect(await code(dir, "puzzle", "attempt", "door", "x")).toBe(
      "MODULE_OFF",
    );
  });

  it("a riddle solved after one hint: the reply says only solved or not, the solution in no party view", async () => {
    const dir = await campaign();
    const add = await ok(
      dir,
      "puzzle",
      "add",
      "door",
      "What has a face but never smiles?",
      "--solution",
      "A Clock|the sundial",
      "--json",
    );
    expect(JSON.stringify(add.json)).not.toMatch(/clock|sundial/i);
    const miss = await ok(
      dir,
      "puzzle",
      "attempt",
      "door",
      "a mirror",
      "--by",
      "wren",
      "--json",
    );
    expect(miss.json?.data).toMatchObject({
      solvedNow: false,
      puzzleStatus: "open",
      puzzleAttempts: 1,
    });
    await ok(dir, "puzzle", "hint", "add", "door", "It keeps the hours.");
    const hit = await ok(
      dir,
      "puzzle",
      "attempt",
      "door",
      "  The CLOCK!  ",
      "--json",
    );
    expect(hit.json?.data).toMatchObject({
      solvedNow: true,
      puzzleStatus: "solved",
      puzzleAttempts: 2,
    });
    expect(await code(dir, "puzzle", "attempt", "door", "clock")).toBe(
      "PUZZLE_SOLVED",
    );
    const shown = await ok(dir, "puzzle", "show", "door", "--json");
    expect(shown.json?.data).toMatchObject({
      puzzleHints: ["It keeps the hours."],
      puzzleStatus: "solved",
    });
    const h = await ok(dir, "history", "-n", "10");
    expect(h.stdout).toContain(
      "Wren tried “a mirror” on puzzle door: not solved",
    );
    expect(h.stdout).toContain("Puzzle door, hint 1: It keeps the hours.");
    for (const v of await views(dir)) expect(v).not.toMatch(/sundial/i);
    const gm = await ok(dir, "puzzle", "--gm");
    expect(gm.stdout).toContain("solution: A Clock|the sundial");
  });

  it("solving completes the quest step it is linked to; undo takes both back", async () => {
    const dir = await campaign();
    await ok(
      dir,
      "puzzle",
      "add",
      "door",
      "A lock of five rings.",
      "--solution",
      "bell",
      "--quest",
      "q0",
      "--step",
      "1",
    );
    const before = readFileSync(join(dir, "story/quests.md"), "utf8");
    await ok(
      dir,
      "puzzle",
      "solve",
      "door",
      "--reason",
      "they rang the chapel bell",
    );
    const after = readFileSync(join(dir, "story/quests.md"), "utf8");
    expect(after).not.toBe(before);
    const q = await ok(dir, "quest", "show", "q0", "--json");
    expect(JSON.stringify(q.json)).toMatch(/"isDone":true/);
    await ok(dir, "undo");
    expect(readFileSync(join(dir, "story/quests.md"), "utf8")).toBe(before);
    expect(
      await code(
        dir,
        "puzzle",
        "add",
        "x",
        "Y",
        "--solution",
        "z",
        "--quest",
        "q0",
        "--step",
        "1",
        "--gm",
      ),
    ).toBe("USAGE");
  });

  it("a GM-only puzzle is in no party view until it is revealed", async () => {
    const dir = await campaign();
    await ok(
      dir,
      "puzzle",
      "add",
      "door",
      "A riddle in moon-script.",
      "--solution",
      "night",
      "--gm",
    );
    // without --gm a GM-only puzzle's id answers as no puzzle (review m14 P3-8)
    expect(await code(dir, "puzzle", "hint", "add", "door", "Look up.")).toBe(
      "UNKNOWN_PUZZLE",
    );
    await ok(dir, "puzzle", "hint", "add", "door", "Look up.", "--gm");
    expect(await code(dir, "puzzle", "show", "door")).toBe("UNKNOWN_PUZZLE");
    expect((await ok(dir, "puzzle", "--json")).json?.data).toEqual({
      puzzleList: [],
    });
    await ok(dir, "puzzle", "reveal", "door");
    const shown = await ok(dir, "puzzle", "show", "door", "--json");
    expect(shown.json?.data).toMatchObject({
      puzzleText: "A riddle in moon-script.",
      puzzleHints: ["Look up."],
    });
  });

  it("twins that differ only in the solution give every party view alike", async () => {
    const twin = async (solution: string) => {
      const dir = await campaign();
      await ok(
        dir,
        "puzzle",
        "add",
        "door",
        "Pale and round, it walks the night.",
        "--solution",
        solution,
      );
      await ok(dir, "puzzle", "attempt", "door", "a lantern");
      await ok(dir, "puzzle", "hint", "add", "door", "It waxes.");
      await ok(dir, "puzzle", "attempt", "door", "a ghost", "--by", "tamsin");
      return views(dir);
    };
    expect(await twin("the sundial")).toEqual(await twin("a moon|the moon"));
  });

  it("an older campaign keeps working: its state reads without puzzles", async () => {
    const dir = copyShippedExample();
    made.push(join(dir, ".."));
    await ok(dir, "check");
    expect(await code(dir, "puzzle")).toBe("MODULE_OFF");
  });
});
