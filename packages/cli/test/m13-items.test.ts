// M13 part 2: the items module: rarity, durability and items rolled from tables.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
const campaign = async (items = true) => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  if (items) await ok(dir, "module", "on", "items");
  return dir;
};
const ok = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  expect(r.code, `${args.join(" ")}\n${r.stdout}${r.stderr}`).toBe(0);
  return r;
};
const refused = async (dir: string, code: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args, "--json");
  expect(r.json?.ok, args.join(" ")).toBe(false);
  expect(r.stdout, args.join(" ")).toContain(code);
  return r;
};
const dice = (dir: string) =>
  existsSync(join(dir, ".bardo/dice.jsonl"))
    ? readFileSync(join(dir, ".bardo/dice.jsonl"), "utf8")
    : "";

/** The newest thing Bardo made of `base` (madeId: `<base>-e<event>`). */
const newest = (dir: string, base: string) =>
  readdirSync(join(dir, "things"))
    .map((f) => new RegExp(`^(${base}-e(\\d+))\\.md$`).exec(f))
    .filter((m): m is RegExpExecArray => m !== null)
    .sort((a, b) => Number(b[2]) - Number(a[2]))[0]?.[1] ?? `${base}-e?`;

describe("item roll", () => {
  it("makes the item a table gives, with logged dice; undo takes it away", async () => {
    const dir = await campaign();
    await ok(
      dir,
      "table",
      "add",
      "loot",
      "--name",
      "Loot",
      "--entry",
      "Iron Sword; rarity: rare; value: 40; durability: 3",
      "--entry",
      "Iron Sword; rarity: rare; value: 40; durability: 3",
    );
    const r = await ok(
      dir,
      "item",
      "roll",
      "loot",
      "--to",
      "wren",
      "--reason",
      "the cellar",
    );
    expect(r.stdout).toContain("Iron Sword was rolled on Loot");
    expect(r.stdout).toContain("it went to Wren");
    const sword = newest(dir, "iron-sword");
    const file = readFileSync(join(dir, `things/${sword}.md`), "utf8");
    expect(file).toContain('rarity: "rare"');
    expect(file).toContain("value: 40");
    expect(file).toContain("durability: 3");
    expect(file).toContain("durability_max: 3");
    expect(dice(dir)).toContain('"table":"loot"');
    expect((await ok(dir, "scene", "--as", "wren")).stdout).toContain(
      `Iron Sword [${sword}] (value 4g)`,
    );
    expect(
      (await ok(dir, "history", "-n", "3", "--as", "tamsin")).stdout,
    ).toContain("Iron Sword was rolled on Loot");
    await ok(dir, "undo");
    expect(existsSync(join(dir, `things/${sword}.md`))).toBe(false);
    expect(dice(dir)).toContain("void");
  });

  it("--gm makes a roll and an item no player view shows", async () => {
    const dir = await campaign();
    await ok(dir, "table", "add", "loot", "--from", "starter:items-trinkets");
    const r = await ok(
      dir,
      "item",
      "roll",
      "loot",
      "--at",
      "lantern-inn",
      "--gm",
      "--reason",
      "hidden",
    );
    expect(r.stdout).toContain("GM VIEW");
    for (const args of [
      ["history", "-n", "20"],
      ["scene"],
      ["scene", "--as", "wren"],
    ]) {
      const v = await ok(dir, ...args);
      expect(v.stdout, args.join(" ")).not.toContain("was rolled");
    }
  });

  it("refuses an entry that describes no item before any die, and a module that is off", async () => {
    const dir = await campaign();
    await ok(
      dir,
      "table",
      "add",
      "junk",
      "--name",
      "Junk",
      "--entry",
      "A sword",
      "--entry",
      "Rope; weight: 3",
    );
    const before = dice(dir);
    const bad = await refused(
      dir,
      "BAD_ITEM_ENTRY",
      "item",
      "roll",
      "junk",
      "--to",
      "wren",
    );
    expect(bad.stdout).toContain("Entry 2 of junk");
    expect(dice(dir)).toBe(before);
    await refused(dir, "USAGE", "item", "roll", "junk");
    await ok(dir, "module", "off", "items");
    await refused(dir, "MODULE_OFF", "item", "roll", "junk", "--to", "wren");
    await refused(dir, "MODULE_OFF", "item");
    expect(existsSync(join(dir, "tables/junk.md"))).toBe(true);
  });
});

describe("durability and rarity", () => {
  it("a thing wears down to broken by hand and by a rule's effect, and check warns while it is equipped", async () => {
    const dir = await campaign();
    await ok(
      dir,
      "add",
      "thing",
      "Iron Sword",
      "--id",
      "sword",
      "--at",
      "wren",
      "--counter",
      "durability=2",
      "--counter",
      "durability_max=2",
    );
    await ok(dir, "equip", "wren", "sword", "--slot", "hand");
    await ok(dir, "counter", "sword", "durability", "+5");
    expect(readFileSync(join(dir, "things/sword.md"), "utf8")).toContain(
      "durability: 2",
    );
    await ok(
      dir,
      "rules",
      "add",
      "strain",
      "--roll",
      "1d6",
      "--band",
      "4+:hit",
      "--band=-3:graze",
      "--effect",
      "hit: target durability -1",
      "--effect",
      "graze: target durability -1",
    );
    await ok(dir, "rules", "approve", "strain");
    await ok(
      dir,
      "roll",
      "--check",
      "strain",
      "--who",
      "wren",
      "--target",
      "sword",
      "--reason",
      "parry",
    );
    const hit = await ok(dir, "counter", "sword", "durability", "-3");
    expect(hit.stdout).toContain("Iron Sword is now broken.");
    expect(readFileSync(join(dir, "things/sword.md"), "utf8")).toContain(
      "durability: 0",
    );
    const sheet = await ok(dir, "scene", "--as", "wren");
    expect(sheet.stdout).toContain(
      "Iron Sword [sword] (equipped: hand; broken)",
    );
    expect((await ok(dir, "history", "-n", "2")).stdout).toContain(
      "Iron Sword is now broken",
    );
    expect((await ok(dir, "check", "--gm")).stdout).toContain(
      "BROKEN_EQUIPPED",
    );
    expect((await ok(dir, "check")).stdout).not.toContain("BROKEN_EQUIPPED");
    const mend = await ok(dir, "counter", "sword", "durability", "+1");
    expect(mend.stdout).toContain("Iron Sword is no longer broken.");
  });

  it("a rule's effect breaks a thing as a condition the party sees", async () => {
    const dir = await campaign();
    await ok(
      dir,
      "add",
      "thing",
      "Shield",
      "--at",
      "wren",
      "--counter",
      "durability=1",
    );
    await ok(
      dir,
      "rules",
      "add",
      "block",
      "--roll",
      "1d6",
      "--band",
      "4+:hit",
      "--band=-3:graze",
      "--effect",
      "hit: target durability -1",
      "--effect",
      "graze: target durability -1",
    );
    await ok(dir, "rules", "approve", "block");
    const r = await ok(
      dir,
      "roll",
      "--check",
      "block",
      "--who",
      "wren",
      "--target",
      "shield",
      "--reason",
      "a blow",
    );
    expect(r.stdout).toContain("broken");
    expect(readFileSync(join(dir, "things/shield.md"), "utf8")).toContain(
      "- broken",
    );
    expect((await ok(dir, "scene", "--as", "wren")).stdout).toContain(
      "Shield [shield] (broken)",
    );
  });

  it("with the module off, durability is a plain counter", async () => {
    const dir = await campaign(false);
    await ok(
      dir,
      "add",
      "thing",
      "Cup",
      "--at",
      "wren",
      "--counter",
      "durability=1",
    );
    await ok(dir, "counter", "cup", "durability", "-3");
    const file = readFileSync(join(dir, "things/cup.md"), "utf8");
    expect(file).toContain("durability: -2");
    expect(file).not.toContain("broken");
  });

  it("check names a rarity off the scale, and a secret that is a rarity word", async () => {
    const dir = await campaign();
    await ok(dir, "add", "thing", "Odd Coin", "--id", "coin", "--at", "wren");
    await ok(dir, "set", "coin", "rarity=shiny");
    expect((await ok(dir, "check", "--gm")).stdout).toContain("BAD_RARITY");
    await ok(
      dir,
      "add",
      "npc",
      "Fence",
      "--at",
      "square",
      "--secret",
      "grade=rare",
    );
    expect((await ok(dir, "check")).stdout).toContain("SECRET_NOW_UNHIDEABLE");
  });
});
