// Review m9-fixes-2: a player view's output depends only on what the view believes, never on the
// truth. Each test here pins one finding of that review; the differential property in
// noninterference-property.test.ts proves the rule as a whole.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

const made: string[] = [];
const fresh = () => {
  const d = copyExample();
  made.push(join(d, ".."));
  return d;
};
afterAll(() => {
  for (const d of made) cleanup(d);
});
const read = (dir: string, f: string) => readFileSync(join(dir, f), "utf8");
const ok = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r;
};
/** An approved rule that always hits whoever rolls it with pow 20 (wren, hollis, tamsin). */
const rule = async (dir: string, id: string, ...effects: string[]) => {
  for (const [who, folder] of [
    ["wren", "characters"],
    ["tamsin", "characters"],
    ["hollis", "npcs"],
  ] as const)
    if (!read(dir, `${folder}/${who}.md`).includes("pow:"))
      await ok(dir, "set", who, "pow=20", "--gm");
  await ok(
    dir,
    "rules",
    "add",
    id,
    "--roll",
    "1d6+POW",
    "--band",
    "21+:hit",
    "--band=-20:miss",
    ...effects.flatMap((e) => ["--effect", e]),
  );
  await ok(dir, "rules", "approve", id);
};
const sceneLine = async (dir: string, who: string, ...as: string[]) =>
  (await ok(dir, "scene", ...as)).stdout
    .split("\n")
    .find((l) => l.startsWith(`Here: ${who} [`)) ?? "";

describe("where someone stands is where their routine has them (P2-5)", () => {
  /** Vask, at home at the old mill, spends 01:00 to 03:00 at the inn, where the party is. */
  const withVaskAtInn = async () => {
    const dir = fresh();
    await ok(
      dir,
      "add",
      "npc",
      "Vask",
      "--at",
      "old-mill",
      "--text",
      "A thin man",
    );
    await ok(
      dir,
      "world",
      "routine",
      "vask",
      "--home",
      "old-mill",
      "--slot",
      "01:00-03:00 lantern-inn",
    );
    await ok(dir, "time", "advance", "70m");
    expect(await sceneLine(dir, "Vask")).toContain("A thin man");
    return dir;
  };

  it("set: the party at the inn sees a change to Vask there by routine (main's set was wrong)", async () => {
    const dir = await withVaskAtInn();
    const r = await ok(dir, "set", "vask", "mood=angry");
    expect(r.stdout).not.toContain("no party member saw it");
    expect(r.stdout).toMatch(/Seen by: .*Wren/);
    expect((await ok(dir, "history", "-n", "1")).stdout).toContain("mood");
  });

  it("a check reaches Vask where his routine has him, and the party sees what it did", async () => {
    const dir = await withVaskAtInn();
    await rule(dir, "poison", "hit: target gains poisoned");
    const r = await ok(
      dir,
      "roll",
      "--check",
      "poison",
      "--who",
      "wren",
      "--target",
      "vask",
      "--reason",
      "r1",
    );
    expect(r.stdout).toContain("Vask is now poisoned");
    expect(await sceneLine(dir, "Vask")).toContain("[poisoned]");
  });

  it("a condition put on Vask in front of the party shows to them, and its end too", async () => {
    const dir = await withVaskAtInn();
    const r = await ok(
      dir,
      "condition",
      "vask",
      "add",
      "cursed",
      "--for",
      "10m",
    );
    expect(r.stdout).toContain("Vask is now cursed for 10m");
    expect(await sceneLine(dir, "Vask")).toContain("[cursed");
    const t = await ok(dir, "time", "advance", "15m");
    expect(t.stdout).toContain("Vask is no longer cursed");
  });

  it("undo of a change to Vask names his file to the party he stands beside", async () => {
    const dir = await withVaskAtInn();
    await ok(dir, "condition", "vask", "add", "cursed");
    expect((await ok(dir, "undo")).stdout).toContain("Restored: Vask.");
  });

  it("Hollis away by routine is not seen at the inn: neither a condition nor its end", async () => {
    const dir = fresh();
    await ok(
      dir,
      "world",
      "routine",
      "hollis",
      "--home",
      "lantern-inn",
      "--slot",
      "01:00-03:00 square",
    );
    await ok(dir, "time", "advance", "70m");
    expect(await sceneLine(dir, "Hollis")).toBe("");
    const r = await ok(
      dir,
      "condition",
      "hollis",
      "add",
      "drunk",
      "--for",
      "20m",
    );
    expect(r.stdout).toContain("no party member saw it");
    await ok(dir, "time", "advance", "30m");
    const h = (await ok(dir, "history", "-n", "5")).stdout;
    expect(h).not.toContain("drunk");
    await rule(dir, "poison", "hit: target gains poisoned");
    const refused = await bardoIn(
      dir,
      "roll",
      "--check",
      "poison",
      "--who",
      "wren",
      "--target",
      "hollis",
      "--reason",
      "r1",
    );
    expect(refused.stdout + refused.stderr).toContain("NOT_TOGETHER");
    expect(read(dir, "npcs/hollis.md")).toContain("at: lantern-inn");
  });
});
