// The second m11 fix review's smaller findings, each pinned.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MODULE_IDS } from "@bardo/core";
import { afterAll, describe, expect, it } from "vitest";
import { guideTopic } from "../src/templates/guide.ts";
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
const example = () => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  return dir;
};

describe("review m11-fixes-1", () => {
  it("P3-1: a fact under a key Bardo manages is named, with the fix", async () => {
    const dir = copyShippedExample();
    made.push(join(dir, ".."));
    const file = join(dir, "characters/wren.md");
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace(
        "  wits: 2\n",
        "  wits: 2\n  progress: 2\n",
      ),
    );
    const check = await bardoIn(dir, "check");
    expect(check.stdout).toContain(
      "error BAD_FILE: A fact uses the key “progress”, which Bardo manages: rename that fact.",
    );
  });

  it("P3-6: --believes on a key Bardo manages is refused, so no tip names a refused command", async () => {
    const dir = example();
    for (const key of ["progress", "status", "status.x"]) {
      const r = await bardoIn(
        dir,
        "learn",
        "wren",
        "x",
        "--believes",
        `hollis:${key}=1`,
        "--json",
      );
      expect(r.json?.ok, r.stdout).toBe(false);
      expect(r.stdout).toContain("USAGE");
      expect(r.stdout).not.toContain("BELIEF_TIP");
      expect(r.stdout).toContain(`“${key}” is reserved for Bardo`);
    }
    // the tip's own command is accepted
    const tip = await bardoIn(
      dir,
      "learn",
      "wren",
      "x",
      "--believes",
      "hollis:loyalty=loyal",
      "--json",
    );
    expect(tip.stdout).toContain("bardo set hollis loyalty=<the truth> --gm");
    expect(
      (await bardoIn(dir, "set", "hollis", "loyalty=sold", "--gm")).code,
    ).toBe(0);
  });

  it("P3-7: FACTIONS_FOLDER names the kind with its article", async () => {
    const dir = example();
    mkdirSync(join(dir, "factions"));
    writeFileSync(
      join(dir, "factions/orla.md"),
      '---\nbardo: npc\nid: orla\nname: "Orla"\nat: square\n---\nA guild woman.\n',
    );
    writeFileSync(
      join(dir, "factions/key.md"),
      '---\nbardo: thing\nid: key\nname: "Key"\nat: square\n---\nA key.\n',
    );
    const check = await bardoIn(dir, "check");
    expect(check.stdout).toContain("this is an NPC, so Bardo skips it");
    expect(check.stdout).toContain("this is a thing, so Bardo skips it");
    expect(check.stdout).not.toContain("a npc");
  });

  it("P3-5: the guide calls NOT_A_MEMBER the GM's own refusal", () => {
    expect(guideTopic("factions", MODULE_IDS)).toMatch(
      /- Membership: [^\n]*`NOT_A_MEMBER`[^\n]*never show[^\n]*player/,
    );
  });
});
