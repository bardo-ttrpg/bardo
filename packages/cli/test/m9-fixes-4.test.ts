// Review m9-fixes-3: revealing a timed hidden condition, a defeat over a timed `defeated`, a
// learned condition across meetings, a check's untimed `gains` over a timer, and the limits.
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
const state = (dir: string) =>
  JSON.parse(read(dir, ".bardo/state.json")) as {
    timers?: { holder: string; condition: string }[];
    masks?: unknown[];
  };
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
const roll = (check: string, who: string, target: string, gm = false) => [
  "roll",
  ...(gm ? ["--gm"] : []),
  "--check",
  check,
  "--who",
  who,
  "--target",
  target,
  "--reason",
  "r",
];
const hereLine = async (dir: string, who: string, ...as: string[]) =>
  (await ok(dir, "scene", ...as)).stdout
    .split("\n")
    .find((l) => l.startsWith(`Here: ${who} [`)) ?? "";

describe("a defeat over a timed defeated (P3-1)", () => {
  const inFight = async () => {
    const dir = fresh();
    await ok(dir, "fight", "settings", "--round", "1m", "--defeat", "hp<=0");
    await ok(dir, "counter", "hollis", "hp", "=5");
    await ok(dir, "fight", "start", "wren", "hollis", "--order", "wren,hollis");
    await ok(dir, "condition", "hollis", "add", "defeated", "--for", "10m");
    return dir;
  };
  const after = async (dir: string) => {
    expect(state(dir).masks).toBeUndefined();
    expect(state(dir).timers ?? []).toEqual([]);
    await ok(dir, "fight", "end");
    await ok(dir, "time", "advance", "20m");
    expect(await hereLine(dir, "Hollis")).toContain("[defeated]");
    expect(await hereLine(dir, "Hollis", "--gm")).toContain("[defeated]");
  };
  it("bardo counter: the defeat lasts until removed in both worlds, and makes no mask", async () => {
    const dir = await inFight();
    const r = await ok(dir, "counter", "hollis", "hp", "=0");
    expect(r.stdout).toContain("Hollis is defeated and out of the fight");
    await after(dir);
  });
  it("a check's effect: the same", async () => {
    const dir = await inFight();
    await rule(dir, "fell", "hit: target hp =0");
    const r = await ok(dir, ...roll("fell", "wren", "hollis"));
    expect(r.stdout).toContain("defeated");
    await after(dir);
  });
});
