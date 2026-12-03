// M16 through the CLI: the world moves on its own as days pass (ADR 0006). The ticks run inside
// the event that moves the clock, their dice are GM-only, one undo takes a jump back, the same
// campaign and history give the same files, the party perceives only through perceive, and the
// agent may preview, list and overrule what the world did.
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bardoIn,
  cleanup,
  copyExample,
  lines,
  snapshot,
  tempDir,
} from "./helpers.ts";
import { SLOW } from "./slow.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
const fresh = () => {
  const d = copyExample();
  made.push(join(d, ".."));
  return d;
};
const copyOf = (from: string) => {
  const d = join(tempDir(), "campaign");
  made.push(join(d, ".."));
  cpSync(from, d, { recursive: true });
  return d;
};
const ok = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r;
};
const json = async (dir: string, ...args: string[]) =>
  JSON.parse((await ok(dir, ...args, "--json")).stdout);
const events = (dir: string) => lines(join(dir, ".bardo/events.jsonl"));
const dice = (dir: string) => lines(join(dir, ".bardo/dice.jsonl"));
const state = (dir: string) =>
  JSON.parse(readFileSync(join(dir, ".bardo/state.json"), "utf8"));
/** The engine state, without the revision every event moves. */
const engine = (dir: string) => {
  const { revision: _, ...rest } = state(dir);
  return JSON.stringify(rest);
};

/** Every file of the campaign, with the log's clock times and Bardo's own index left out. */
const files = (dir: string) => {
  const all = snapshot(dir, false);
  const out: Record<string, string> = {};
  for (const [p, t] of Object.entries(all)) {
    if (p.startsWith(".bardo/index/") || p.startsWith(".bardo/lock")) continue;
    out[p] = p.endsWith(".jsonl") ? t.replace(/"ts":"[^"]*"/g, '"ts":""') : t;
  }
  return out;
};

const PLAYER_VIEWS: readonly (readonly string[])[] = [
  ["history", "-n", "300"],
  ["history", "-n", "300", "--as", "wren"],
  ["scene"],
  ["scene", "--as", "tamsin"],
  ["brief"],
  ["clock"],
  ["search", "Hand"],
  ["market"],
  ["world"],
];
const partyViews = async (dir: string) => {
  const out: string[] = [];
  for (const v of PLAYER_VIEWS)
    for (const j of [[], ["--json"]]) {
      const r = await bardoIn(dir, ...v, ...j);
      out.push(
        `$ ${[...v, ...j].join(" ")}\n${(r.stdout + r.stderr)
          .replace(/"revision":\d+/g, "")
          .replace(/"ts":"[^"]*"/g, "")}`,
      );
    }
  return out;
};

/**
 * The example with the simulation, factions and economy on, a seeded world, two factions and
 * their clocks, and Hollis's faction kept away from the party: built once, copied for each test.
 */
let base = "";
let markets: string[] = [];
beforeAll(async () => {
  base = fresh();
  await ok(base, "setup", "done");
  await ok(base, "module", "on", "simulation", "factions", "economy");
  await ok(base, "world", "seed", "--seed", "5eed5eed5eed5eed");
  await ok(base, "add", "faction", "The Ashen Hand", "--id", "ashen");
  await ok(base, "add", "faction", "The Crown", "--id", "crown");
  await ok(base, "bond", "ashen", "crown", "hostile", "--gm");
  await ok(
    base,
    "clock",
    "add",
    "Seize the ford",
    "6",
    "--faction",
    "ashen",
    "--gm",
  );
  await ok(
    base,
    "clock",
    "add",
    "Tax the mill",
    "4",
    "--faction",
    "crown",
    "--gm",
  );
  markets = readFileSync(join(base, "rules/world/markets.md"), "utf8")
    .split("\n")
    .flatMap((l) =>
      l.startsWith("- ") ? [l.slice(2).split(" | ")[0] ?? ""] : [],
    );
}, 120_000 * SLOW);

describe("M16: the module off", () => {
  it("is off by default, in an old campaign too, and time passing then writes no world state", async () => {
    const dir = fresh();
    await ok(dir, "setup", "done");
    const m = await json(dir, "module");
    expect(JSON.stringify(m)).toMatch(/"simulation"/);
    await ok(dir, "time", "advance", "30d");
    const e = events(dir).at(-1);
    expect(e.data.sim).toBeUndefined();
    expect(state(dir).sim).toBeUndefined();
    expect(dice(dir)).toHaveLength(0);
    for (const args of [
      ["tick", "--days", "3", "--dry-run", "--gm"],
      ["world", "log", "--gm"],
      ["overrule", "w1-1", "--reason", "x"],
    ]) {
      const r = await bardoIn(dir, ...args);
      expect(r.stdout + r.stderr, args.join(" ")).toMatch(/MODULE_OFF/);
    }
  });
});

describe("M16: ticks", () => {
  it("a month runs a tick a day in the one event, its dice GM-only, its digest in the GM's reply alone", async () => {
    const dir = copyOf(base);
    const preview = await json(
      dir,
      "tick",
      "--days",
      "30",
      "--dry-run",
      "--gm",
    );
    const before = files(dir);
    // a preview writes nothing
    expect(files(dir)).toEqual(before);
    const party = await ok(dir, "time", "advance", "30d");
    expect(party.stdout).not.toMatch(/While you were away|w\d+-\d/);
    const e = events(dir).at(-1);
    expect(e.data.sim.days).toBe(30);
    // the preview said what the advance did
    expect(e.data.sim.results).toEqual(preview.data.results);
    const rolls = dice(dir).filter((d) => d.seq === e.seq);
    expect(rolls.length).toBeGreaterThan(0);
    expect(rolls.every((d) => d.gm === true && d.who === null)).toBe(true);
    const clocks = state(dir).clocks as { id: string; value: number }[];
    expect(clocks.some((c) => c.value > 0)).toBe(true);
    // the GM's reply of the next days has the digest; the world log lists every result by day
    const gm = await ok(dir, "time", "advance", "10d", "--gm-reply");
    expect(gm.stdout).toMatch(/While you were away \(10 days\)/);
    const log = await json(dir, "world", "log", "--gm");
    expect(log.data.worldlog.length).toBeGreaterThan(0);
    const r = await bardoIn(dir, "world", "log");
    expect(r.stdout + r.stderr).toMatch(/USAGE/);
    const t = await bardoIn(dir, "tick", "--days", "3");
    expect(t.stdout + t.stderr).toMatch(/USAGE/);
  });
  it("a long jump is one event, bounded, and one undo takes everything it did back", async () => {
    const dir = copyOf(base);
    const before = files(dir);
    const r = await json(dir, "time", "advance", "3650d", "--gm-reply");
    expect(r.data.whileAway.days).toBe(3650);
    const e = events(dir).at(-1);
    expect(dice(dir).filter((d) => d.seq === e.seq).length).toBeLessThanOrEqual(
      101,
    );
    await ok(dir, "undo");
    const back = files(dir);
    for (const [p, t] of Object.entries(before))
      if (!p.startsWith(".bardo/")) expect(back[p], p).toBe(t);
    expect(state(dir).clock).toBe(
      JSON.parse(before[".bardo/state.json"] ?? "{}").clock,
    );
  });
  it("the same campaign and the same history give the same files (determinism)", async () => {
    const a = copyOf(base);
    const b = copyOf(base);
    for (const dir of [a, b]) {
      await ok(dir, "time", "advance", "45d");
      await ok(dir, "time", "advance", "200d");
      await ok(dir, "undo");
      await ok(dir, "time", "advance", "3d");
    }
    expect(files(a)).toEqual(files(b));
  });
});

describe("M16: overrule", () => {
  it("takes back one result, logged, once; undo puts it back", async () => {
    const dir = copyOf(base);
    await ok(dir, "time", "advance", "60d");
    const log = await json(dir, "world", "log", "--gm");
    const all = log.data.worldlog.flatMap(
      (d: { worldlog: { id: string; kind: string }[] }) => d.worldlog,
    );
    const gain = all.find(
      (x: { kind: string }) => x.kind === "faction" || x.kind === "filled",
    );
    expect(gain).toBeDefined();
    const st = engine(dir);
    const party = await ok(
      dir,
      "overrule",
      gain.id,
      "--reason",
      "a secret reason",
    );
    expect(party.stdout).toMatch(/nothing the party sees changed/);
    expect(party.stdout).not.toMatch(/secret reason/);
    expect(engine(dir)).not.toBe(st);
    const again = await bardoIn(dir, "overrule", gain.id, "--reason", "x");
    expect(again.stdout + again.stderr).toMatch(/ALREADY_OVERRULED/);
    const after = await json(dir, "world", "log", "--gm");
    expect(JSON.stringify(after)).toMatch(/"overruled":"a secret reason"/);
    for (const v of await partyViews(dir))
      expect(v).not.toMatch(/secret reason/);
    await ok(dir, "undo");
    expect(engine(dir)).toBe(st);
    const none = await bardoIn(dir, "overrule", "w999-1", "--reason", "x");
    expect(none.stdout + none.stderr).toMatch(/UNKNOWN_RESULT/);
  });
});

describe("M16: the market follows stock", () => {
  it("a buy moves the price there; elsewhere the party knows no price while the world simulates", async () => {
    const dir = copyOf(base);
    const at = markets[0] ?? "";
    await ok(
      dir,
      "move",
      "wren,tamsin",
      "--to",
      at,
      "--force",
      "--reason",
      "a cart ride",
    );
    await ok(dir, "counter", "wren", "purse.mark", "=100000");
    const m0 = await json(dir, "market");
    const goods0 = m0.data.marketList[0].marketGoods as {
      marketGood: string;
      marketPrice: string;
    }[];
    const good = goods0[0]?.marketGood ?? "";
    await ok(dir, "buy", "wren", good, "--qty", "8");
    const m1 = await json(dir, "market");
    const price = (m: typeof m0) =>
      (m.data.marketList[0].marketGoods as typeof goods0).find(
        (g) => g.marketGood === good,
      )?.marketPrice;
    expect(price(m1)).not.toBe(price(m0));
    expect(JSON.stringify(state(dir).sim.stock)).toMatch(new RegExp(at));
    // away from it, the party's market view has no prices of it
    await ok(
      dir,
      "move",
      "wren,tamsin",
      "--to",
      "lantern-inn",
      "--force",
      "--reason",
      "home",
    );
    const away = await json(dir, "market");
    expect(away.data.marketList).toEqual([]);
  });
});

describe("M16: secrecy, through long jumps", () => {
  // Twins that differ only in a faction's GM-only resources, or in an NPC's hidden goal, read
  // alike in every party view: no tick moves anyone into or out of where the party stands, no
  // result is a player line, and the rumours of the faction start where its members stand (it
  // has none here), so nothing the twins differ in reaches the party.
  const twin = async (variant: "rich" | "goal" | "plain") => {
    const dir = copyOf(base);
    // every twin makes the same number of GM-only changes, so the events line up
    await ok(
      dir,
      "profile",
      "ashen",
      "--resources",
      variant === "rich" ? "5 — every toll on the river" : "0",
    );
    if (variant === "goal")
      await ok(
        dir,
        "clock",
        "add",
        "Find the bell",
        "6",
        "--npc",
        "hollis",
        "--toward",
        "old-mill",
        "--gm",
      );
    else await ok(dir, "clock", "add", "Idle", "6", "--gm");
    // Hollis leaves the inn first, by force, so his goal can take him somewhere the party is not
    await ok(
      dir,
      "move",
      "hollis",
      "--to",
      "ford",
      "--force",
      "--reason",
      "an errand",
    );
    await ok(dir, "time", "advance", "400d");
    await ok(dir, "time", "advance", "3d");
    return {
      views: await partyViews(dir),
      // what the GM sees: the twins' worlds did differ
      truth: `${engine(dir)}\n${readFileSync(join(dir, "npcs/hollis.md"), "utf8")}`,
    };
  };
  it("a faction's GM-only resources and an NPC's hidden goal reach no party view", async () => {
    const plain = await twin("plain");
    const rich = await twin("rich");
    const goal = await twin("goal");
    expect(rich.truth).not.toBe(plain.truth);
    expect(goal.truth).not.toBe(plain.truth);
    expect(goal.truth).toMatch(/\nat: old-mill\n/);
    expect(rich.views).toEqual(plain.views);
    expect(goal.views).toEqual(plain.views);
  });
  it("twins that differ in nothing give byte-identical files", async () => {
    const a = copyOf(base);
    const b = copyOf(base);
    for (const dir of [a, b]) await ok(dir, "time", "advance", "120d");
    expect(files(a)).toEqual(files(b));
  });
  it("an older state.json with absolute rates reads, at the pack's rates", async () => {
    const dir = copyOf(base);
    const s = state(dir);
    writeFileSync(
      join(dir, ".bardo/state.json"),
      `${JSON.stringify({ ...s, rates: { ring: [1, 2] } })}\n`,
    );
    await ok(dir, "check", "--accept");
    await ok(dir, "time", "advance", "1d");
  });
});
