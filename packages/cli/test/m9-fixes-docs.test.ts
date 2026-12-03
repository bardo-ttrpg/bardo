// Review m9-effects P3: what the guide and the README claim is what Bardo does.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { MODULE_IDS } from "@bardo/core";
import { afterAll, describe, expect, it } from "vitest";
import { guideAll } from "../src/templates/guide.ts";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

const g = guideAll("X", MODULE_IDS);
const row = (code: string) =>
  g.split("\n").find((l) => l.startsWith(`| \`${code}\` |`)) ?? "";
const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});

describe("the guide's error rows", () => {
  it("BAD_MODIFIER is the modifier itself; a missing --mod-reason is REASON_REQUIRED", () => {
    expect(row("BAD_MODIFIER")).not.toContain("--mod-reason");
    expect(row("REASON_REQUIRED")).toContain("--mod-reason");
    expect(row("REASON_REQUIRED")).toContain("--force");
  });
  it("BAD_DURATION names rounds", () => {
    expect(row("BAD_DURATION")).toContain("2r");
  });
  it("GM_DEFEAT has its row", () => {
    expect(row("GM_DEFEAT")).toContain("--gm");
  });
});

describe("the guide's claims", () => {
  it("says what a --gm check and the party's views show, as the visibility rule has it", () => {
    expect(g).not.toContain("shows none of them to the player");
    expect(g).toMatch(/A `--gm` check applies its effects in secret/);
    expect(g).toMatch(/keeps what the party last knew/);
    expect(g).toMatch(/`GM_DEFEAT`/);
    expect(g).toMatch(/An NPC's or a thing's counters are yours/);
    expect(g).toMatch(
      /learns a condition only when one of them perceives its holder/,
    );
  });
  it("says a hand change that puts back a check's effects does not part a re-roll", () => {
    expect(g).toMatch(
      /flag re-rolls, also one after a `bardo counter` or `bardo condition` that puts back what the check's effects did/,
    );
  });
  it("bardo fight warns ONE_SIDE_LEFT, as the guide says", async () => {
    expect(g).toMatch(/`bardo fight` says so and warns `ONE_SIDE_LEFT`/);
    const dir = copyExample();
    made.push(join(dir, ".."));
    const ok = async (...args: string[]) => {
      const r = await bardoIn(dir, ...args);
      expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
      return r;
    };
    const codes = async () =>
      (
        ((await ok("fight", "--json")).json?.warnings ?? []) as {
          code: string;
        }[]
      ).map((w) => w.code);
    await ok("fight", "start", "--side", "a:wren", "--side", "b:hollis");
    expect(await codes()).toEqual([]);
    await ok("fight", "leave", "hollis");
    expect(await codes()).toEqual(["ONE_SIDE_LEFT"]);
    expect((await ok("fight")).stderr + (await ok("fight")).stdout).toContain(
      "ONE_SIDE_LEFT",
    );
  });
});

describe("the README", () => {
  it("says a second roll is flagged, not that it cannot happen", () => {
    const readme = readFileSync(
      fileURLToPath(new URL("../../../README.md", import.meta.url)),
      "utf8",
    );
    expect(readme).not.toContain("rolled twice");
    expect(readme).toMatch(/a second roll is flagged/);
  });
});
