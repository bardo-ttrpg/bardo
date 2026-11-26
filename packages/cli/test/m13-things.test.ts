// M13 part 1: containers, equipment, a thing's value and its history (core).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseEntityFile, serializeEntityFile } from "@bardo/core";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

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
  expect(r.json?.ok, args.join(" ")).toBe(false);
  expect(r.stdout, args.join(" ")).toContain(code);
  return r;
};

describe("containers", () => {
  it("give --into and --out-of move a thing in and out; refusals name what is wrong", async () => {
    const dir = campaign();
    await ok(
      dir,
      "add",
      "thing",
      "Backpack",
      "--at",
      "wren",
      "--capacity",
      "2",
    );
    await ok(dir, "add", "thing", "Rope", "--at", "wren");
    await ok(dir, "add", "thing", "Torch", "--at", "wren", "--quantity", "3");
    const into = await ok(dir, "give", "rope", "--into", "backpack");
    expect(into.stdout).toContain("Rope [rope] went into Backpack.");
    await refused(dir, "CONTAINER_FULL", "give", "torch", "--into", "backpack");
    await ok(dir, "give", "torch", "--into", "backpack", "--count", "1");
    await refused(
      dir,
      "CONTAINER_FULL",
      "give",
      "torch",
      "--into",
      "backpack",
      "--count",
      "1",
    );
    await refused(dir, "NOT_A_CONTAINER", "give", "torch", "--into", "rope");
    await refused(
      dir,
      "CONTAINER_LOOP",
      "give",
      "backpack",
      "--into",
      "backpack",
    );
    await refused(dir, "NOT_INSIDE", "give", "torch", "--out-of", "backpack");
    await refused(dir, "BAD_LOCATION", "give", "torch", "--to", "backpack");
    await ok(dir, "condition", "backpack", "add", "closed");
    await refused(
      dir,
      "CONTAINER_CLOSED",
      "give",
      "rope",
      "--out-of",
      "backpack",
    );
    await refused(
      dir,
      "CONTAINER_CLOSED",
      "give",
      "torch",
      "--into",
      "backpack",
    );
    await ok(dir, "condition", "backpack", "remove", "closed");
    const out = await ok(dir, "give", "rope", "--out-of", "backpack");
    expect(out.stdout).toContain("went to Wren");
    expect(
      parseEntityFile(readFileSync(join(dir, "things/rope.md"), "utf8")).header
        ?.at,
    ).toBe("wren");
    await ok(dir, "undo");
    expect(
      parseEntityFile(readFileSync(join(dir, "things/rope.md"), "utf8")).header
        ?.at,
    ).toBe("backpack");
    // a thing in a container is sound; one in a thing that is no container is as it always was
    expect((await bardoIn(dir, "check", "--json")).stdout).not.toContain(
      "BAD_LOCATION",
    );
    writeFileSync(
      join(dir, "things/torch.md"),
      readFileSync(join(dir, "things/torch.md"), "utf8").replace(
        "at: wren",
        "at: rope",
      ),
    );
    const bad = await bardoIn(dir, "check", "--json");
    expect(bad.stdout).toContain("BAD_LOCATION");
    expect(bad.stdout).toContain("no container");
  });

  it("nests at most four containers deep, and never inside itself", async () => {
    const dir = campaign();
    for (const id of ["a", "b", "c", "d", "e"])
      await ok(
        dir,
        "add",
        "thing",
        id.toUpperCase(),
        "--id",
        id,
        "--at",
        "wren",
        "--capacity",
        "5",
      );
    await ok(dir, "give", "b", "--into", "a");
    await ok(dir, "give", "c", "--into", "b");
    await ok(dir, "give", "d", "--into", "c");
    await refused(dir, "CONTAINER_LOOP", "give", "a", "--into", "d");
    await ok(dir, "give", "e", "--into", "d");
    await ok(
      dir,
      "add",
      "thing",
      "F",
      "--id",
      "f",
      "--at",
      "wren",
      "--capacity",
      "1",
    );
    await refused(dir, "CONTAINER_LOOP", "give", "f", "--into", "e");
    await refused(dir, "CONTAINER_LOOP", "add", "thing", "G", "--at", "e");
  });

  it("an open chest at a place shows what it holds; a closed one hides it from every player view", async () => {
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
    await ok(dir, "add", "thing", "Silver Cup", "--id", "cup", "--at", "chest");
    let scene = await ok(dir, "scene");
    expect(scene.stdout).toContain("Chest [chest] (holding: Silver Cup [cup])");
    await ok(dir, "condition", "chest", "add", "closed");
    await ok(
      dir,
      "add",
      "thing",
      "Ledger of Debts",
      "--id",
      "ledger",
      "--at",
      "chest",
    );
    scene = await ok(dir, "scene");
    expect(scene.stdout).not.toContain("Silver Cup");
    for (const args of [
      ["scene", "--as", "wren"],
      ["history", "-n", "50"],
      ["search", "ledger"],
      ["thing", "ledger"],
    ]) {
      const r = await bardoIn(dir, ...args, "--json");
      expect(r.stdout, args.join(" ")).not.toContain("Ledger");
    }
    const gm = await ok(dir, "scene", "--gm");
    expect(gm.stdout).toContain("Ledger of Debts");
  });

  it("an older campaign's capacity: or equipped: line this Bardo does not read stays as it was", () => {
    const text = `---\nbardo: npc\nid: ogre\nname: "Ogre"\ncapacity: 9\nequipped: "club"\n---\n`;
    const { header, body } = parseEntityFile(text);
    expect(header?.capacity).toBeUndefined();
    expect(header && serializeEntityFile(header, body)).toBe(text);
    const odd = `---\nbardo: thing\nid: sack\nname: "Sack"\ncapacity: "big"\nequipped: yes\n---\n`;
    const p = parseEntityFile(odd);
    expect(p.header?.capacity).toBeUndefined();
    expect(p.header?.equipped).toBeUndefined();
    expect(p.header && serializeEntityFile(p.header, p.body)).toBe(odd);
    const mine = `---\nbardo: thing\nid: sack\nname: "Sack"\ncapacity: 4\nequipped: true\n---\n`;
    const q = parseEntityFile(mine);
    expect([q.header?.capacity, q.header?.equipped]).toEqual([4, true]);
    expect(q.header && serializeEntityFile(q.header, q.body)).toBe(mine);
  });
});

describe("equipment, value and a thing's history", () => {
  it("equip and unequip: one thing to a slot, only what is carried in hand; a give takes it off", async () => {
    const dir = campaign();
    await ok(
      dir,
      "add",
      "thing",
      "Iron Sword",
      "--id",
      "sword",
      "--at",
      "wren",
    );
    await ok(dir, "add", "thing", "Dagger", "--at", "wren");
    await refused(dir, "NOT_CARRIED", "equip", "tamsin", "sword");
    await refused(dir, "NOT_EQUIPPED", "unequip", "wren", "sword");
    const on = await ok(dir, "equip", "wren", "sword", "--slot", "hand");
    expect(on.stdout).toContain("Wren equipped Iron Sword (hand).");
    await refused(
      dir,
      "SLOT_TAKEN",
      "equip",
      "wren",
      "dagger",
      "--slot",
      "hand",
    );
    await refused(
      dir,
      "ALREADY_THERE",
      "equip",
      "wren",
      "sword",
      "--slot",
      "hand",
    );
    const sheet = await ok(dir, "scene", "--as", "wren");
    expect(sheet.stdout).toContain("Equipped: Iron Sword [sword] (hand)");
    const party = await ok(dir, "history", "-n", "5", "--as", "tamsin");
    expect(party.stdout).toContain("Wren equipped Iron Sword (hand)");
    await ok(dir, "give", "sword", "--to", "tamsin");
    expect(readFileSync(join(dir, "things/sword.md"), "utf8")).not.toContain(
      "equipped",
    );
    await ok(dir, "undo");
    expect(readFileSync(join(dir, "things/sword.md"), "utf8")).toContain(
      'equipped: "hand"',
    );
    await ok(dir, "unequip", "wren", "sword");
    expect(readFileSync(join(dir, "things/sword.md"), "utf8")).not.toContain(
      "equipped",
    );
  });

  it("a value shows on the sheet only as the party knows it", async () => {
    const dir = campaign();
    await ok(dir, "add", "thing", "Ring", "--at", "wren");
    await ok(
      dir,
      "add",
      "thing",
      "Gem",
      "--at",
      "wren",
      "--secret",
      "value=900",
    );
    await ok(dir, "set", "ring", "value=40");
    let sheet = await ok(dir, "scene", "--as", "wren");
    expect(sheet.stdout).toContain("Ring [ring] (value 4g)");
    expect(sheet.stdout).not.toContain("value 9m");
    await ok(dir, "set", "ring", "value=70", "--gm");
    sheet = await ok(dir, "scene", "--as", "wren");
    expect(sheet.stdout).toContain("value 4g");
    expect((await ok(dir, "scene", "--gm", "--as", "wren")).stdout).toContain(
      "value 7g",
    );
    await ok(
      dir,
      "learn",
      "wren",
      "A jeweller named its price.",
      "--secret",
      "gem:value",
    );
    sheet = await ok(dir, "scene", "--as", "wren");
    expect(sheet.stdout).toContain("value 9m");
  });

  it("an older campaign's value fact that is no whole number is a plain fact, never a value", async () => {
    const dir = campaign();
    await ok(
      dir,
      "add",
      "thing",
      "Relic",
      "--at",
      "wren",
      "--fact",
      "value=priceless",
    );
    const sheet = await ok(dir, "scene", "--as", "wren");
    expect(sheet.stdout).toContain("Carrying: Relic [relic]");
    expect(sheet.stdout).not.toContain("value");
  });

  it("bardo thing lists who held it and where it went, as the view saw it", async () => {
    const dir = campaign();
    await ok(
      dir,
      "give",
      "brass-key",
      "--to",
      "hollis",
      "--force",
      "--reason",
      "found",
    );
    await ok(dir, "give", "brass-key", "--to", "wren");
    await ok(dir, "give", "brass-key", "--to", "tamsin");
    const party = await ok(dir, "thing", "brass-key");
    expect(party.stdout).toContain("Brass Key [brass-key]: carried by Tamsin.");
    expect(party.stdout).toContain("Brass Key went to Wren");
    expect(party.stdout).toContain("Brass Key went to Tamsin");
    const gm = await ok(dir, "thing", "brass-key", "--gm");
    expect(gm.stdout).toContain("GM VIEW");
    expect(gm.stdout).toContain("went to Hollis");
    await refused(dir, "UNKNOWN_ENTITY", "thing", "no-such-thing");
  });
});

describe("hidden things in a closed pack stay the carrier's", () => {
  it("a closed pack's contents show on its carrier's sheet alone", async () => {
    const dir = campaign();
    await ok(dir, "add", "thing", "Pack", "--at", "wren", "--capacity", "3");
    await ok(dir, "condition", "pack", "add", "closed");
    await ok(dir, "add", "thing", "Map", "--at", "pack");
    expect((await ok(dir, "scene", "--as", "wren")).stdout).toContain(
      "holding: Map [map]",
    );
    const tamsin = await bardoIn(
      dir,
      "thing",
      "map",
      "--as",
      "tamsin",
      "--json",
    );
    expect(tamsin.stdout).toContain("UNKNOWN_ENTITY");
  });
});
