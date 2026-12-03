// M13 part 3: the economy module: purses, paying, buying and selling at a market's prices.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseEntityFile } from "@bardo/core";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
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
const counter = (dir: string, file: string, key: string) =>
  parseEntityFile(readFileSync(join(dir, file), "utf8")).header?.counters[key];

/** The seeded world these tests trade in: a town (size 4) a road away, and a hamlet. */
const TOWN = "nurnsustead-42e14e";
const HAMLET = "drudraernlaest-db987b";
const campaign = async (seed = true) => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  await ok(dir, "module", "on", "economy");
  // a world seeded the old way (version 1), whose markets these tests trade in (M17 makes a new
  // seed a deep world, whose terrains, and so markets, differ)
  if (seed) {
    const cfg = JSON.parse(readFileSync(join(dir, "bardo.json"), "utf8"));
    writeFileSync(
      join(dir, "bardo.json"),
      `${JSON.stringify({ ...cfg, world: { seed: "abcdef12" } }, null, 2)}\n`,
    );
  }
  if (seed)
    await ok(
      dir,
      "world",
      "seed",
      "--regions",
      "1",
      "--join",
      "square",
      "--seed",
      "abcdef12",
    );
  await ok(dir, "counter", "wren", "purse.mark", "=500");
  await ok(dir, "counter", "tamsin", "purse.ring", "=100");
  return dir;
};

/** The newest thing Bardo made of `base` (madeId: `<base>-e<event>`). */
const newest = (dir: string, base: string) =>
  readdirSync(join(dir, "things"))
    .map((f) => new RegExp(`^(${base}-e(\\d+))\\.md$`).exec(f))
    .filter((m): m is RegExpExecArray => m !== null)
    .sort((a, b) => Number(b[2]) - Number(a[2]))[0]?.[1] ?? `${base}-e?`;

describe("purses and paying", () => {
  it("pay moves money between purses in one event; undo restores both", async () => {
    const dir = await campaign(false);
    const r = await ok(dir, "pay", "wren", "tamsin", "1m2g", "mark");
    expect(r.stdout).toContain("Wren paid Tamsin 1m 2g (Marks).");
    expect(counter(dir, "characters/wren.md", "purse.mark")).toBe(380);
    expect(counter(dir, "characters/tamsin.md", "purse.mark")).toBe(120);
    const shown = await ok(dir, "purse", "tamsin");
    expect(shown.stdout).toContain("1m 2g (Marks), 5r (Hill rings)");
    await ok(dir, "undo");
    expect(counter(dir, "characters/wren.md", "purse.mark")).toBe(500);
    expect(counter(dir, "characters/tamsin.md", "purse.mark")).toBeUndefined();
  });

  it("refuses a short purse with the gap, an unknown currency, a bad amount, and payers apart", async () => {
    const dir = await campaign(false);
    const short = await refused(
      dir,
      "NOT_ENOUGH_MONEY",
      "pay",
      "tamsin",
      "wren",
      "6r",
      "ring",
    );
    expect(short.stdout).toContain("1r short of 6r");
    await refused(
      dir,
      "UNKNOWN_CURRENCY",
      "pay",
      "wren",
      "tamsin",
      "5",
      "gold",
    );
    await refused(dir, "BAD_AMOUNT", "pay", "wren", "tamsin", "5x", "mark");
    await ok(dir, "move", "tamsin", "--to", "square");
    await refused(dir, "NOT_TOGETHER", "pay", "wren", "tamsin", "5", "mark");
    await ok(
      dir,
      "pay",
      "wren",
      "tamsin",
      "5",
      "mark",
      "--force",
      "--reason",
      "a runner",
    );
  });

  it("an NPC's purse is the GM's; a payment the party sees shows, its purse does not", async () => {
    const dir = await campaign(false);
    await ok(dir, "pay", "wren", "hollis", "3g", "mark");
    expect((await ok(dir, "purse", "hollis")).stdout).toContain(
      "is not the party's to know",
    );
    expect((await ok(dir, "purse", "hollis", "--gm")).stdout).toContain(
      "3g (Marks)",
    );
    expect((await ok(dir, "history", "-n", "2")).stdout).toContain(
      "Wren paid Hollis 3g (Marks)",
    );
    // five digits: no event's timestamp holds a run that long (it held .999Z in CI run 47011667783)
    await ok(dir, "counter", "hollis", "purse.mark", "=98765");
    const gm = await ok(dir, "history", "-n", "5", "--json", "--gm");
    expect(gm.stdout).toContain("98765");
    const party = await ok(dir, "history", "-n", "5", "--json");
    expect(party.stdout).not.toContain("98765");
    await ok(
      dir,
      "add",
      "npc",
      "Far Merchant",
      "--id",
      "merchant",
      "--at",
      "old-mill",
    );
    await ok(dir, "counter", "merchant", "purse.mark", "=50");
    await ok(
      dir,
      "pay",
      "merchant",
      "hollis",
      "10",
      "mark",
      "--force",
      "--reason",
      "a debt",
    );
    const far = await ok(dir, "history", "-n", "10");
    expect(far.stdout).not.toContain("Merchant");
    await refused(dir, "UNKNOWN_ENTITY", "purse", "merchant");
  });

  it("an older pack without currencies has one currency, coins", async () => {
    const dir = await campaign(false);
    await ok(dir, "world", "pack", "use", "default");
    const p = join(dir, "rules/world/pack.json");
    const pack = JSON.parse(readFileSync(p, "utf8"));
    delete pack.currencies;
    for (const people of Object.values(pack.peoples ?? {}))
      delete (people as Record<string, unknown>).currency;
    writeFileSync(p, `${JSON.stringify(pack, null, 2)}\n`);
    await ok(dir, "check", "--accept");
    await ok(dir, "counter", "wren", "purse.coin", "=7");
    expect((await ok(dir, "purse", "wren")).stdout).toContain("7c (Coins)");
  });
});

describe("buying and selling", () => {
  it("at a market's price in its currency; another currency converts, rounded against the trader", async () => {
    const dir = await campaign();
    await ok(dir, "travel", "wren", "tamsin", "--to", TOWN);
    const market = await ok(dir, "market");
    expect(market.stdout).toMatch(
      /Nurnsustead \(Marks, today\): .*cloth 2g 1b/,
    );
    const b = await ok(dir, "buy", "wren", "cloth", "--qty", "2");
    expect(b.stdout).toContain(
      "Wren bought 2 × Cloth for 4g 2b (Marks) at Nurnsustead.",
    );
    await ok(dir, "buy", "wren", "cloth");
    const cloth = parseEntityFile(
      readFileSync(join(dir, `things/${newest(dir, "cloth")}.md`), "utf8"),
    ).header;
    expect([cloth?.quantity, cloth?.at, cloth?.facts.good]).toEqual([
      3,
      "wren",
      "cloth",
    ]);
    expect(counter(dir, "characters/wren.md", "purse.mark")).toBe(500 - 63);
    const t = await ok(dir, "buy", "tamsin", "tools", "--in", "ring");
    // 22 bits at 4 chips to 5 bits is 17.6 chips: the buyer pays 18
    expect(t.stdout).toContain("paid 18c (Hill rings)");
    await ok(dir, "undo");
    expect(counter(dir, "characters/tamsin.md", "purse.ring")).toBe(100);
    expect(
      readdirSync(join(dir, "things")).some((f) => f.startsWith("tools-e")),
    ).toBe(false);
    const s = await ok(dir, "sell", "wren", "cloth", "--qty", "3");
    expect(s.stdout).toContain("Wren sold 3 × Cloth");
    expect(
      parseEntityFile(
        readFileSync(join(dir, `things/${newest(dir, "cloth")}.md`), "utf8"),
      ).header?.at,
    ).toBeNull();
    expect(counter(dir, "characters/wren.md", "purse.mark")).toBe(500);
  });

  it("refuses a short purse, a hamlet's missing good, a place with no market, and no price without the world", async () => {
    const dir = await campaign();
    await refused(dir, "NO_MARKET", "buy", "wren", "cloth");
    await ok(dir, "buy", "wren", "ale", "--price", "3");
    await ok(dir, "travel", "wren", "--to", TOWN);
    await refused(
      dir,
      "NOT_ENOUGH_MONEY",
      "buy",
      "wren",
      "salt",
      "--qty",
      "100",
    );
    await refused(dir, "NOT_SOLD_HERE", "buy", "wren", "spice");
    await ok(dir, "travel", "wren", "--to", HAMLET);
    await refused(dir, "NOT_SOLD_HERE", "buy", "wren", "cloth");
    await ok(dir, "buy", "wren", "grain");
    await ok(dir, "module", "off", "world");
    await refused(dir, "PRICE_REQUIRED", "buy", "wren", "grain");
    await ok(dir, "buy", "wren", "grain", "--price", "1g");
  });

  it("the market view lists what the party knows: today where it stands, as last seen elsewhere", async () => {
    const dir = await campaign();
    expect((await ok(dir, "market")).stdout).toContain(
      "No market the view knows",
    );
    await refused(dir, "NO_MARKET", "market", TOWN);
    await ok(dir, "travel", "wren", "tamsin", "--to", TOWN);
    await ok(dir, "travel", "wren", "--to", HAMLET);
    const tamsin = await ok(dir, "market", "--as", "tamsin");
    expect(tamsin.stdout).toContain("Nurnsustead (Marks, today)");
    expect(tamsin.stdout).not.toContain("Drudra");
    const wren = await ok(dir, "market", "--as", "wren");
    expect(wren.stdout).toMatch(/Nurnsustead \(Marks, as of /);
    const quote = await ok(dir, "market", TOWN, "--to", HAMLET, "--as", "wren");
    expect(quote.stdout).toMatch(/grain: buy .* carry \d+ stage/);
    expect((await ok(dir, "market", "--gm")).stdout).toContain("Kaenaihaven");
  });

  it("with the module off its commands refuse and its files stay", async () => {
    const dir = await campaign(false);
    await ok(dir, "module", "off", "economy");
    for (const args of [
      ["purse", "wren"],
      ["pay", "wren", "tamsin", "1", "mark"],
      ["buy", "wren", "ale", "--price", "1"],
      ["sell", "wren", "ale", "--price", "1"],
      ["market"],
    ])
      await refused(dir, "MODULE_OFF", ...args);
    expect(counter(dir, "characters/wren.md", "purse.mark")).toBe(500);
  });
});
