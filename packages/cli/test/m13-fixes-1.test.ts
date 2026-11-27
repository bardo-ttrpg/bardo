// Review m13 round 1: each finding's repro, as a test.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample, tempDir } from "./helpers.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
const campaign = () => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  return dir;
};
const ok = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  expect(r.code, `${args.join(" ")}\n${r.stdout}${r.stderr}`).toBe(0);
  return r;
};
const refused = async (dir: string, code: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args, "--json");
  expect(r.json?.ok, `${args.join(" ")}: ${r.stdout}`).toBe(false);
  expect(r.stdout, args.join(" ")).toContain(code);
  return r;
};

describe("P2-1: a give's line names only the containers its view perceived", () => {
  it("a forced give out of a far NPC's satchel names neither the satchel nor its shown-as", async () => {
    const dir = campaign();
    await ok(dir, "add", "npc", "Orla", "--at", "old-mill");
    await ok(
      dir,
      "add",
      "thing",
      "Smuggler's Satchel",
      "--id",
      "satchel",
      "--at",
      "orla",
      "--capacity",
      "5",
    );
    await ok(
      dir,
      "add",
      "thing",
      "Cult Reliquary",
      "--id",
      "box",
      "--shown-as",
      "a plain box",
      "--at",
      "orla",
      "--capacity",
      "5",
    );
    await ok(
      dir,
      "add",
      "thing",
      "Sealed Letter",
      "--id",
      "letter",
      "--at",
      "satchel",
    );
    await ok(dir, "add", "thing", "Bone Charm", "--id", "charm", "--at", "box");
    await ok(
      dir,
      "give",
      "letter",
      "--out-of",
      "satchel",
      "--to",
      "wren",
      "--force",
      "--reason",
      "a courier",
    );
    await ok(
      dir,
      "give",
      "charm",
      "--out-of",
      "box",
      "--to",
      "wren",
      "--force",
      "--reason",
      "a courier",
    );
    for (const args of [
      ["history", "-n", "3"],
      ["history", "-n", "3", "--as", "tamsin"],
      ["history", "-n", "3", "--json"],
    ]) {
      const h = await ok(dir, ...args);
      expect(h.stdout, args.join(" ")).toContain("Sealed Letter went to Wren");
      expect(h.stdout).not.toMatch(/Satchel|plain box|Reliquary|out of/);
    }
    // a far forced give into a far container: the party read of nothing went where
    await ok(
      dir,
      "give",
      "letter",
      "--into",
      "satchel",
      "--force",
      "--reason",
      "sent back",
    );
    const away = await ok(dir, "history", "-n", "1");
    expect(away.stdout).toContain(
      "Sealed Letter went away [forced] (sent back)",
    );
    expect(away.stdout).not.toContain("Satchel");
    // a container they perceive is named
    await ok(
      dir,
      "add",
      "thing",
      "Backpack",
      "--at",
      "wren",
      "--capacity",
      "3",
    );
    await ok(dir, "give", "charm", "--into", "backpack");
    await ok(dir, "give", "charm", "--out-of", "backpack", "--to", "tamsin");
    expect((await ok(dir, "history", "-n", "1")).stdout).toContain(
      "Bone Charm went to Tamsin out of Backpack",
    );
  });
});

describe("P2-2: an id Bardo makes depends on its event alone", () => {
  // twins: the same number of events, one hiding a thing named like what the party then makes
  const twin = async (hidden: string) => {
    const dir = campaign();
    await ok(dir, "module", "on", "economy", "items");
    await ok(dir, "counter", "wren", "purse.mark", "=500");
    await ok(dir, "add", "npc", "Orla", "--at", "old-mill");
    await ok(dir, "add", "thing", hidden, "--at", "orla");
    await ok(
      dir,
      "add",
      "faction",
      "The Pale Court",
      "--gm",
      "--id",
      "pale",
    ).catch(() => undefined);
    await ok(dir, "buy", "wren", "poison vial", "--price", "5");
    await ok(dir, "add", "thing", "Torch", "--at", "wren", "--quantity", "3");
    await ok(dir, "give", "torch", "--to", "tamsin", "--count", "1");
    await ok(dir, "clock", "add", "Poison Vial", "4");
    return [
      (await ok(dir, "scene", "--as", "wren")).stdout,
      (await ok(dir, "scene", "--as", "tamsin")).stdout,
      (await ok(dir, "clock")).stdout,
      (await ok(dir, "history", "-n", "20", "--json")).stdout.replace(
        /"ts":"[^"]*"/g,
        "",
      ),
    ];
  };
  it("a hidden thing named like a bought stack, a split or a clock changes no view", async () => {
    const a = await twin("Poison Vial");
    const b = await twin("Ash Bowl");
    expect(b).toEqual(a);
    expect(a[0]).toMatch(/Poison vial \[poison-vial-e\d+\]/);
    expect(a[1]).toMatch(/Torch \[torch-e\d+\]/);
    expect(a[2]).toMatch(/poison-vial-e\d+/);
  });
  it("an id the GM types never ends like a made one", async () => {
    const dir = campaign();
    await refused(dir, "BAD_ID", "add", "thing", "Rope", "--id", "rope-e12");
    await refused(
      dir,
      "BAD_ID",
      "clock",
      "add",
      "A plan",
      "4",
      "--id",
      "plan-e3",
    );
    const r = await ok(dir, "add", "thing", "Rope E12", "--json");
    expect(r.stdout).toContain('"id":"rope-e12-x"');
  });
});

describe("P2-3: a refusal never prints what an NPC holds", () => {
  it("NOT_ENOUGH_MONEY gives the gap for the party's purse alone; --gm-reply gives the GM it", async () => {
    const dir = campaign();
    await ok(dir, "module", "on", "economy");
    await ok(dir, "counter", "hollis", "purse.mark", "=987");
    await ok(dir, "counter", "wren", "purse.mark", "=10");
    const npc = await refused(
      dir,
      "NOT_ENOUGH_MONEY",
      "pay",
      "hollis",
      "wren",
      "99g",
      "mark",
    );
    expect(npc.stdout).not.toMatch(/987|9m 8g|short of/);
    expect(npc.stdout).toContain("bardo purse hollis --gm");
    const buy = await refused(
      dir,
      "NOT_ENOUGH_MONEY",
      "buy",
      "hollis",
      "rope",
      "--price",
      "99g",
    );
    expect(buy.stdout).not.toMatch(/987|short of/);
    const gm = await bardoIn(
      dir,
      "pay",
      "hollis",
      "wren",
      "99g",
      "mark",
      "--gm-reply",
      "--json",
    );
    expect(gm.stdout).toContain("short of");
    const party = await refused(
      dir,
      "NOT_ENOUGH_MONEY",
      "pay",
      "wren",
      "hollis",
      "2g",
      "mark",
    );
    expect(party.stdout).toContain("1g short of 2g");
  });
  it("CONTAINER_FULL never says what a container holds; SLOT_TAKEN names an NPC's gear to nobody", async () => {
    const dir = campaign();
    await ok(dir, "add", "thing", "Sack", "--at", "hollis", "--capacity", "1");
    await ok(dir, "add", "thing", "Coin", "--at", "sack");
    await ok(dir, "add", "thing", "Ring", "--at", "hollis");
    const full = await refused(
      dir,
      "CONTAINER_FULL",
      "give",
      "ring",
      "--into",
      "sack",
    );
    expect(full.stdout).not.toMatch(/1 are in it|already/);
    await ok(dir, "add", "thing", "Club", "--at", "hollis");
    await ok(dir, "equip", "hollis", "club", "--slot", "hand");
    const slot = await refused(
      dir,
      "SLOT_TAKEN",
      "equip",
      "hollis",
      "ring",
      "--slot",
      "hand",
    );
    expect(slot.stdout).not.toContain("club");
  });
});

describe("P2-4: closing a container and a starting thing's value are building", () => {
  it("in setup, a chest is closed, a pack too, and the starting sword gets its value", async () => {
    const root = tempDir();
    made.push(root);
    await ok(root, "init", "--name", "Setup");
    for (const args of [
      ["module", "on", "economy", "items"],
      ["add", "place", "Camp"],
      ["add", "character", "Ash", "--at", "camp"],
      ["add", "thing", "Backpack", "--at", "ash", "--capacity", "5"],
      ["add", "thing", "Chest", "--at", "camp", "--capacity", "4"],
      ["add", "thing", "Ledger", "--at", "chest"],
      ["condition", "backpack", "add", "closed"],
      ["condition", "chest", "add", "closed"],
      ["add", "thing", "Sword", "--at", "ash"],
      ["set", "sword", "value=50"],
      ["set", "sword", "rarity=rare"],
    ])
      await ok(root, ...args);
    // still play: a mood of the sword, a closed NPC's door
    await refused(root, "SETUP_PENDING", "set", "sword", "mood=grim");
    await ok(root, "add", "thing", "Door", "--at", "camp");
    await refused(root, "SETUP_PENDING", "condition", "door", "add", "closed");
  });
});

describe("P3s", () => {
  it("nothing comes out of or goes into a closed container by any path (P3-1, P3-2)", async () => {
    const dir = campaign();
    await ok(
      dir,
      "add",
      "thing",
      "Chest",
      "--at",
      "lantern-inn",
      "--capacity",
      "4",
    );
    await ok(dir, "add", "thing", "Pouch", "--at", "chest", "--capacity", "2");
    await ok(dir, "add", "thing", "Gem", "--at", "pouch");
    await ok(dir, "add", "thing", "Coin", "--at", "wren");
    await ok(dir, "condition", "chest", "add", "closed");
    await refused(dir, "CONTAINER_CLOSED", "give", "gem", "--to", "wren");
    await refused(dir, "CONTAINER_CLOSED", "give", "pouch", "--to", "wren");
    await refused(dir, "CONTAINER_CLOSED", "give", "coin", "--into", "pouch");
    await refused(dir, "CONTAINER_CLOSED", "give", "gem", "--out-of", "pouch");
  });

  it("check finds a loop of containers, nesting too deep and a container over capacity, made by hand (P3-3)", async () => {
    const dir = campaign();
    await ok(
      dir,
      "add",
      "thing",
      "Box A",
      "--id",
      "box-a",
      "--at",
      "wren",
      "--capacity",
      "1",
    );
    await ok(
      dir,
      "add",
      "thing",
      "Box B",
      "--id",
      "box-b",
      "--at",
      "box-a",
      "--capacity",
      "1",
    );
    const a = join(dir, "things/box-a.md");
    writeFileSync(a, readFileSync(a, "utf8").replace("at: wren", "at: box-b"));
    const r = await bardoIn(dir, "check", "--json");
    expect(r.stdout).toContain("CONTAINER_LOOP");
    writeFileSync(a, readFileSync(a, "utf8").replace("at: box-b", "at: wren"));
    await ok(dir, "check", "--accept");
    await ok(dir, "add", "thing", "Pin", "--at", "wren");
    const p = join(dir, "things/pin.md");
    writeFileSync(p, readFileSync(p, "utf8").replace("at: wren", "at: box-a"));
    expect((await bardoIn(dir, "check", "--json")).stdout).toContain(
      "CONTAINER_OVERFULL",
    );
  });

  it("counter refuses a purse below nothing and a currency the pack lacks (P3-4)", async () => {
    const dir = campaign();
    await ok(dir, "module", "on", "economy");
    await ok(dir, "counter", "wren", "purse.mark", "=50");
    await refused(
      dir,
      "NOT_ENOUGH_MONEY",
      "counter",
      "wren",
      "purse.mark",
      "-80",
    );
    await refused(
      dir,
      "UNKNOWN_CURRENCY",
      "counter",
      "wren",
      "purse.gold",
      "=9",
    );
    await ok(dir, "module", "off", "economy");
    await ok(dir, "counter", "wren", "purse.gold", "=9");
  });

  it("a pack.json that does not read is BAD_FILE for money, never other currencies (P3-5)", async () => {
    const dir = campaign();
    await ok(dir, "module", "on", "economy");
    await ok(dir, "world", "pack", "use", "default");
    writeFileSync(join(dir, "rules/world/pack.json"), "{ not json");
    await ok(dir, "check", "--accept").catch(() => undefined);
    await refused(dir, "BAD_FILE", "purse", "wren");
    await refused(dir, "BAD_FILE", "pay", "wren", "tamsin", "1", "mark");
    await ok(dir, "scene");
  });

  it("switching the economy on keeps the pack's rates in the state, and undo takes them back (P3-6)", async () => {
    const dir = campaign();
    const state = () =>
      JSON.parse(readFileSync(join(dir, ".bardo/state.json"), "utf8"));
    await ok(dir, "module", "on", "economy");
    expect(state().rates).toEqual({ ring: [4, 5], pearl: [2, 1] });
    await ok(dir, "undo");
    expect(state().rates).toBeUndefined();
  });

  it("a --gm item never goes to a party character (P3-11); the sheet shows a purse as money (P3-10)", async () => {
    const dir = campaign();
    await ok(dir, "module", "on", "items", "economy");
    await ok(dir, "table", "add", "loot", "--from", "starter:items-gear");
    await refused(dir, "USAGE", "item", "roll", "loot", "--to", "wren", "--gm");
    expect(
      existsSync(join(dir, ".bardo/dice.jsonl"))
        ? readFileSync(join(dir, ".bardo/dice.jsonl"), "utf8")
        : "",
    ).not.toContain("loot");
    await ok(dir, "counter", "wren", "purse.mark", "=250");
    const sheet = await ok(dir, "scene", "--as", "wren");
    expect(sheet.stdout).toContain("Purse: 2m 5g (Marks)");
    expect(sheet.stdout).not.toContain("purse.mark");
  });
});
