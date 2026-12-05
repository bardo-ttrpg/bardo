// Issue #76 (world-simulation audit): joining a faction again dropped the rank, and a combatant
// already defeated could start a fight or join one and take turns.
import { cpSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, tempDir } from "./helpers.ts";

const SALT = fileURLToPath(
  new URL("../../../examples/the-salt-road", import.meta.url),
);
const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
const salt = () => {
  const home = tempDir();
  made.push(home);
  const dir = join(home, "c");
  cpSync(SALT, dir, { recursive: true });
  return dir;
};
const ok = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r;
};

describe("world simulation fixes (issue #76)", () => {
  it("joining a faction again without --rank keeps the rank", async () => {
    const dir = salt();
    await ok(dir, "faction", "join", "grey-lanterns", "oda", "--rank", "boss");
    await ok(dir, "faction", "join", "grey-lanterns", "oda");
    expect(readFileSync(join(dir, "characters/oda.md"), "utf8")).toMatch(
      /relationship\.grey-lanterns\.member: "boss"/,
    );
  });
  it("a combatant the defeat rule already takes out, or marked defeated, cannot start or join a fight", async () => {
    const dir = salt();
    await ok(dir, "module", "on", "combat");
    await ok(dir, "fight", "settings", "--defeat", "hp<=0");
    await ok(dir, "counter", "pell", "hp", "=0");
    const start = await bardoIn(
      dir,
      "fight",
      "start",
      "oda",
      "pell",
      "--side",
      "a:oda",
      "--side",
      "b:pell",
      "--order",
      "pell,oda",
      "--json",
    );
    expect(start.json).toMatchObject({
      ok: false,
      error: { code: "ALREADY_DEFEATED" },
    });
    await ok(dir, "counter", "pell", "hp", "=5");
    await ok(dir, "condition", "pell", "add", "defeated");
    const marked = await bardoIn(
      dir,
      "fight",
      "start",
      "oda",
      "pell",
      "--order",
      "pell,oda",
      "--json",
    );
    expect(marked.json).toMatchObject({ error: { code: "ALREADY_DEFEATED" } });
    await ok(dir, "condition", "pell", "remove", "defeated");
    await ok(dir, "counter", "pell", "hp", "=0");
    await ok(dir, "fight", "start", "oda", "--order", "oda");
    const join_ = await bardoIn(dir, "fight", "join", "pell", "--json");
    expect(join_.json).toMatchObject({ error: { code: "ALREADY_DEFEATED" } });
  });
  // PR #85 review: the refusal never prints a counter's value, which may be the GM's secret
  it("refusing a defeated NPC never shows its secret counter's value", async () => {
    const dir = salt();
    await ok(dir, "module", "on", "combat");
    await ok(dir, "fight", "settings", "--defeat", "hp<=0");
    await ok(dir, "set", "brannoc", "hp=5", "--secret", "--gm");
    await ok(dir, "counter", "brannoc", "hp", "=0");
    await ok(dir, "counter", "brannoc", "hp", "--", "-6");
    const r = await bardoIn(
      dir,
      "fight",
      "start",
      "oda",
      "brannoc",
      "--side",
      "a:oda",
      "--side",
      "b:brannoc",
      "--order",
      "oda,brannoc",
      "--force",
      "--reason",
      "x",
      "--json",
    );
    expect(r.json).toMatchObject({ error: { code: "ALREADY_DEFEATED" } });
    expect(r.stdout + r.stderr).not.toMatch(/-6/);
  });
});
