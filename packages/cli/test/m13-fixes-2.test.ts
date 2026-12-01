// Review m13 fixes 1 (round 2): each finding's repro, as a test.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decideThreadAdd, isRefusal } from "@bardo/core";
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
  expect(r.json?.ok, `${args.join(" ")}: ${r.stdout}`).toBe(false);
  expect(r.stdout, args.join(" ")).toContain(code);
  return r;
};
/** A market at the inn: a seed and a market file, as the noninterference setup has. */
const market = (dir: string) => {
  writeFileSync(
    join(dir, "rules/world/markets.md"),
    "# World markets\n<!-- bardo:markets v1 -->\n\n## Settlements\n- lantern-inn | 3 | grain,wool | ore\n",
  );
  const p = join(dir, "bardo.json");
  const cfg = JSON.parse(readFileSync(p, "utf8"));
  writeFileSync(
    p,
    `${JSON.stringify({ ...cfg, world: { seed: "abcdef12" } }, null, 2)}\n`,
  );
};
/** The party's line of the latest event, as history prints it. */
const lastLine = async (dir: string) =>
  (await ok(dir, "history", "-n", "1")).stdout
    .trim()
    .split("\n")
    .at(-1)
    ?.replace(/^\d+ [a-z]+: /, "");

describe("P2-A: every M13 command's party reply is the party's own line", () => {
  it("a far give into a container replies as the party's line, naming no container it never saw", async () => {
    const dir = campaign();
    await ok(
      dir,
      "add",
      "npc",
      "Orla Vane",
      "--id",
      "orla",
      "--at",
      "old-mill",
    );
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
    await ok(dir, "add", "thing", "Tin Spoon", "--id", "spoon", "--at", "wren");
    const into = await ok(
      dir,
      "give",
      "spoon",
      "--into",
      "satchel",
      "--force",
      "--reason",
      "x",
    );
    expect(into.stdout.trim()).toBe(`${await lastLine(dir)}.`);
    expect(into.stdout).not.toMatch(/Satchel|satchel/);
    await ok(
      dir,
      "give",
      "spoon",
      "--out-of",
      "satchel",
      "--to",
      "wren",
      "--force",
      "--reason",
      "y",
    );
    const box = await ok(
      dir,
      "give",
      "spoon",
      "--into",
      "box",
      "--force",
      "--reason",
      "x",
      "--json",
    );
    expect(box.stdout).not.toMatch(/plain box|intoContainer|givenTo/);
    const gm = await ok(
      dir,
      "give",
      "spoon",
      "--out-of",
      "box",
      "--to",
      "wren",
      "--force",
      "--reason",
      "z",
      "--gm-reply",
    );
    expect(gm.stdout).toContain("GM VIEW");
  });

  it("equip, pay, buy, sell, item roll and a give into a pack each reply with the line history shows", async () => {
    const dir = campaign();
    await ok(dir, "module", "on", "items", "economy");
    await ok(dir, "table", "add", "loot", "--from", "starter:items-gear");
    await ok(dir, "counter", "wren", "purse.mark", "=500");
    await ok(dir, "add", "thing", "Knife", "--at", "wren");
    await ok(dir, "add", "thing", "Pack", "--at", "wren", "--capacity", "3");
    for (const args of [
      ["equip", "wren", "knife"],
      ["unequip", "wren", "knife"],
      ["pay", "wren", "tamsin", "3", "mark"],
      ["buy", "wren", "ale", "--price", "2"],
      ["sell", "wren", "ale", "--price", "1"],
      ["item", "roll", "loot", "--to", "wren", "--reason", "a find"],
      ["give", "knife", "--into", "pack"],
      ["give", "knife", "--out-of", "pack"],
    ]) {
      const r = await ok(dir, ...args);
      expect(r.stdout.trim(), args.join(" ")).toBe(`${await lastLine(dir)}.`);
    }
  });
});

describe("P2-B: a market's currency is its place's people as the view believes it", () => {
  it("a --gm change of the inn's people reaches no party market view nor trade", async () => {
    const dir = campaign();
    market(dir);
    await ok(dir, "module", "on", "economy");
    await ok(dir, "counter", "wren", "purse.mark", "=500");
    const before = (await ok(dir, "market")).stdout;
    expect(before).toContain("The Lantern Inn (Marks, today)");
    await ok(dir, "set", "lantern-inn", "people=hill", "--gm");
    expect((await ok(dir, "market")).stdout).toBe(before);
    expect((await ok(dir, "market", "--gm")).stdout).toContain("Hill rings");
    const buy = await ok(dir, "buy", "wren", "grain");
    expect(buy.stdout).toContain("(Marks)");
    expect(buy.stdout).not.toMatch(/rings|\[hidden\]/);
    // once the party sees the inn's people, it trades by them
    await ok(dir, "set", "lantern-inn", "people=hill");
    expect((await ok(dir, "market")).stdout).toContain("Hill rings");
  });
});

describe("P2-C: the pack is the source of the exchange rates", () => {
  it("a pack edited after the economy goes on takes effect", async () => {
    const dir = campaign();
    market(dir);
    await ok(dir, "module", "on", "economy");
    await ok(dir, "world", "pack", "use", "default");
    const p = join(dir, "rules/world/pack.json");
    const pack = JSON.parse(readFileSync(p, "utf8"));
    for (const c of pack.currencies) if (c.id === "ring") c.rate = [1, 1];
    writeFileSync(p, `${JSON.stringify(pack, null, 2)}\n`);
    await ok(dir, "check", "--accept");
    expect((await ok(dir, "market")).stdout).toContain("Hill rings: 1c = 1b");
    await ok(dir, "counter", "wren", "purse.ring", "=1000");
    const buy = await ok(dir, "buy", "wren", "grain", "--in", "ring");
    expect(buy.stdout).toMatch(
      /for (\d+)b \(Marks\) at The Lantern Inn, paid \1c \(Hill rings\)/,
    );
  });
});

describe("P3s", () => {
  it("a neutral id keeps clear of a made id's shape (P3-2)", async () => {
    const dir = campaign();
    const r = await ok(
      dir,
      "add",
      "thing",
      "Cursed Rope",
      "--shown-as",
      "a rope e40",
      "--at",
      "hollis",
      "--json",
    );
    expect(r.stdout).toContain('"id":"rope-e40-x"');
  });

  it("CONTAINER_FULL into a container the party does not perceive gives no bound (P3-3)", async () => {
    const dir = campaign();
    await ok(dir, "add", "thing", "Box", "--at", "hollis", "--capacity", "1");
    await ok(dir, "add", "thing", "Note", "--at", "box");
    await ok(dir, "add", "thing", "Rope", "--at", "hollis");
    const full = await refused(
      dir,
      "CONTAINER_FULL",
      "give",
      "rope",
      "--into",
      "box",
    );
    expect(full.stdout).not.toMatch(/at most|too many/);
  });

  it("SLOT_TAKEN names an NPC's gear in the GM's reply alone (P3-4)", async () => {
    const dir = campaign();
    await ok(dir, "add", "thing", "Club", "--at", "hollis");
    await ok(dir, "add", "thing", "Ring", "--at", "hollis");
    await ok(dir, "equip", "hollis", "club", "--slot", "hand");
    expect(
      (
        await refused(
          dir,
          "SLOT_TAKEN",
          "equip",
          "hollis",
          "ring",
          "--slot",
          "hand",
        )
      ).stdout,
    ).not.toContain("club");
    const gm = await bardoIn(
      dir,
      "equip",
      "hollis",
      "ring",
      "--slot",
      "hand",
      "--gm-reply",
      "--json",
    );
    expect(gm.stdout).toContain("SLOT_TAKEN");
    expect(gm.stdout).toContain("club");
  });

  it("a trade line names the thing as the view knows it (P3-6)", async () => {
    const dir = campaign();
    await ok(dir, "module", "on", "economy");
    await ok(
      dir,
      "add",
      "thing",
      "Dull Coins",
      "--id",
      "coins",
      "--at",
      "tamsin",
      "--quantity",
      "2",
    );
    const r = await ok(dir, "sell", "tamsin", "coins", "--price", "1");
    expect(r.stdout).toContain("Tamsin sold 1 × Dull Coins");
  });

  it("a thread's id is its event's; a hand-made file under it refuses rather than steps (P3-7)", () => {
    const thread = {
      id: "th5",
      text: "Made by hand.",
      status: "open",
      gm: true,
      about: [],
      quest: null,
    } as unknown as Parameters<typeof decideThreadAdd>[1]["threads"][number];
    const r = decideThreadAdd(
      { text: "Who rang the bell?", about: [], quest: null, gm: false },
      { threads: [thread], quests: [], entities: new Map() },
      { seq: 5, ts: "", today: "2026-01-01", minute: 0 },
    );
    expect(isRefusal(r) && r.code).toBe("ID_TAKEN");
    const free = decideThreadAdd(
      { text: "Who rang the bell?", about: [], quest: null, gm: false },
      { threads: [thread], quests: [], entities: new Map() },
      { seq: 6, ts: "", today: "2026-01-01", minute: 0 },
    );
    expect(
      !isRefusal(free) && "output" in free && JSON.stringify(free.output),
    ).toContain("th6");
  });
});
