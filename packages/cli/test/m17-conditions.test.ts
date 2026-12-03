// Review m17 fixes-1 P2-1: one rule for a condition change, by `bardo condition` and by a check's
// effects alike. A public change makes the truth what the party sees, so a hidden timer never
// outlives the party's view, and a public timed change never ends in the party's world alone.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoBin, cleanup, copyExample } from "./helpers.ts";
import { SLOW } from "./slow.ts";

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) cleanup(join(d, ".."));
});
const ok = (dir: string, ...args: string[]) => {
  const r = bardoBin(dir, args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r.stdout;
};
const campaign = () => {
  const dir = copyExample();
  dirs.push(dir);
  for (const who of ["wren", "hollis"]) ok(dir, "set", who, "pow=20");
  const rule = (id: string, effect: string) => {
    ok(
      dir,
      "rules",
      "add",
      id,
      "--roll",
      "1d6+POW",
      "--band",
      "21+:hit",
      "--band=-20:miss",
      "--effect",
      effect,
    );
    ok(dir, "rules", "approve", id);
  };
  rule("jab", "hit: target gains dazed for 10m");
  rule("stun", "hit: target gains dazed");
  rule("hexmark", "hit: target gains hexed");
  rule("hexfor", "hit: target gains hexed for 10m");
  return dir;
};
const wrenFile = (dir: string) =>
  readFileSync(join(dir, "characters/wren.md"), "utf8");
const roll = (dir: string, rule: string, gm: boolean) =>
  ok(
    dir,
    "roll",
    ...(gm ? ["--gm"] : []),
    "--check",
    rule,
    "--who",
    "hollis",
    "--target",
    "wren",
    "--reason",
    "x",
  );

describe("a public effect over a --gm one", () => {
  it(
    "an untimed public daze over a hidden 10-minute one lasts, in the truth and the party's view",
    () => {
      const dir = campaign();
      roll(dir, "jab", true);
      roll(dir, "stun", false);
      ok(dir, "time", "advance", "15m");
      expect(wrenFile(dir)).toMatch(/conditions:\n {2}- dazed/);
      expect(ok(dir, "scene", "--as", "wren")).toContain("dazed");
      expect(ok(dir, "scene", "--gm")).not.toContain("(the party sees:");
    },
    60_000 * SLOW,
  );

  it(
    "a timed public hex over a hidden untimed one ends on its time, in the truth and the party's view",
    () => {
      const dir = campaign();
      roll(dir, "hexmark", true);
      roll(dir, "hexfor", false);
      ok(dir, "time", "advance", "15m");
      expect(wrenFile(dir)).not.toContain("hexed");
      expect(ok(dir, "scene", "--as", "wren")).not.toContain("hexed");
      expect(ok(dir, "scene", "--gm")).not.toContain("(the party sees:");
    },
    60_000 * SLOW,
  );

  it(
    "bardo condition over a hidden end says so to the GM alone (P3-1)",
    () => {
      const dir = campaign();
      roll(dir, "jab", true);
      const gm = ok(dir, "condition", "wren", "add", "dazed", "--gm-reply");
      expect(gm).toContain(
        "Its hidden end (10m left) is replaced by what the party saw.",
      );
      const dir2 = campaign();
      roll(dir2, "jab", true);
      const party = ok(dir2, "condition", "wren", "add", "dazed");
      expect(party).not.toContain("hidden end");
      expect(
        ok(dir2, "condition", "wren", "add", "dazed", "--json"),
      ).not.toContain("replacedEnd");
    },
    60_000 * SLOW,
  );
});
