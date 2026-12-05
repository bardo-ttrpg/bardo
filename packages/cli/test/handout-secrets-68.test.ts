// Issue #68 item 2: a handout file held secrets and hidden names as written, and it is what the
// GM shows the player as it is: no view masks it.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(join(d, ".."));
});
const table = async () => {
  const dir = copyExample();
  made.push(dir);
  for (const args of [
    ["module", "on", "players"],
    ["player", "add", "Ann", "--plays", "wren"],
  ])
    expect((await bardoIn(dir, ...args)).code, args.join(" ")).toBe(0);
  return dir;
};

describe("a handout never holds what the party has not learned (issue #68)", () => {
  it("refuses a hidden name, writes nothing, and takes a handout without it", async () => {
    const dir = await table();
    const r = await bardoIn(
      dir,
      "handout",
      "Ann",
      "Sister Ide waits by the well.",
      "--json",
    );
    expect(r.json).toMatchObject({
      ok: false,
      error: { code: "HANDOUT_REVEALS" },
    });
    expect(existsSync(join(dir, "handouts/ann/1.md"))).toBe(false);
    const ok = await bardoIn(
      dir,
      "handout",
      "Ann",
      "A pilgrim waits by the well.",
    );
    expect(ok.code, ok.stdout + ok.stderr).toBe(0);
    expect(readFileSync(join(dir, "handouts/ann/1.md"), "utf8")).toContain(
      "A pilgrim",
    );
  });
  it("takes the name once the party has learned it", async () => {
    const dir = await table();
    expect(
      (
        await bardoIn(
          dir,
          "learn",
          "wren",
          "She is Sister Ide.",
          "--name",
          "hooded-pilgrim",
        )
      ).code,
    ).toBe(0);
    const r = await bardoIn(
      dir,
      "handout",
      "Ann",
      "Sister Ide waits by the well.",
    );
    expect(r.code, r.stdout + r.stderr).toBe(0);
  });
  // PR #89 review: the file is this player's to read, not the party's
  it("refuses a name only another party member has learned", async () => {
    const dir = await table();
    expect(
      (
        await bardoIn(
          dir,
          "learn",
          "tamsin",
          "She is Sister Ide.",
          "--name",
          "hooded-pilgrim",
        )
      ).code,
    ).toBe(0);
    const r = await bardoIn(
      dir,
      "handout",
      "Ann",
      "Sister Ide waits.",
      "--json",
    );
    expect(r.json).toMatchObject({ error: { code: "HANDOUT_REVEALS" } });
  });
  it("refuses a hidden name in Markdown emphasis, and the views hide it there too", async () => {
    const dir = await table();
    for (const text of ["_Sister Ide_ waits.", "__Sister Ide__ waits."]) {
      const r = await bardoIn(dir, "handout", "Ann", text, "--json");
      expect(r.json, text).toMatchObject({
        error: { code: "HANDOUT_REVEALS" },
      });
    }
    expect(
      (await bardoIn(dir, "record", "The pilgrim, _Sister Ide_, nods.")).code,
    ).toBe(0);
    expect((await bardoIn(dir, "history", "--as", "wren")).stdout).not.toMatch(
      /Ide/,
    );
  });
  it("refuses a GM-only section, which the file would show", async () => {
    const dir = await table();
    const r = await bardoIn(
      dir,
      "handout",
      "Ann",
      "Dear Wren,\n\n## GM only\n\nThe well is poisoned.",
      "--json",
    );
    expect(r.json).toMatchObject({ error: { code: "BAD_TEXT" } });
    expect(existsSync(join(dir, "handouts/ann/1.md"))).toBe(false);
  });
  // PR #89 re-review: `_` at a word's edge is emphasis, but inside a word it joins it: a hidden
  // name inside max_hp or pip_max is no name, and the party's own keys stay readable
  it("leaves a hidden name inside a snake_case word as it is, and hides _Max_", async () => {
    const dir = await table();
    for (const args of [
      ["add", "npc", "Max", "--shown-as", "a stranger", "--at", "square"],
      ["set", "wren", "max_hp=10"],
      ["record", "_Max_ waves."],
    ])
      expect((await bardoIn(dir, ...args)).code, args.join(" ")).toBe(0);
    const roll = await bardoIn(
      dir,
      "roll",
      "1d6",
      "--reason",
      "max_damage test",
    );
    expect(roll.stdout).toContain("(max_damage test)");
    const sheet = (await bardoIn(dir, "scene", "--as", "wren")).stdout;
    expect(sheet).toContain("max_hp=10");
    const history = (await bardoIn(dir, "history", "--as", "wren")).stdout;
    expect(history).not.toMatch(/\bMax\b/);
    expect(history).not.toContain("[hidden]_");
  });
});
