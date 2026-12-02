// M16 review round 2: each finding's repro as a test (twins where it is secrecy).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import type { Claim } from "../src/knowledge/knowledge.ts";
import { stockPercent, tradeLot } from "../src/sim/stock.ts";
import { runTicks, type SimRun, type SimWorld } from "../src/sim/tick.ts";
import { SIM_DEFAULTS, simTuning } from "../src/sim/tuning.ts";
import { defaultEngine } from "../src/state.ts";
import {
  MAX_RUMOURS_HELD,
  staying,
  witnessWrite,
} from "../src/time/schedule.ts";
import type { EconomyProfile } from "../src/world/economy.ts";
import { DEFAULT_PACK } from "../src/world/packs.ts";
import type { Entity, Knowledge } from "../src/world.ts";

const DAY = 1440;
const ent = (text: string): Entity => {
  const { header, body } = parseEntityFile(text);
  if (!header) throw new Error(text);
  return { path: `${header.kind}s/${header.id}.md`, header, body };
};
const place = (id: string, exits: readonly string[], hidden = false) =>
  ent(
    `---\nbardo: place\nid: ${id}\nname: "${id}"\n${hidden ? "hidden: true\n" : ""}${exits.length ? `exits:\n${exits.map((x) => `  - ${x}`).join("\n")}\n` : ""}---\n`,
  );

/**
 * The reviewer's 10x10 grid: the market at (0,0), the party at (6,6); twin B adds two secret
 * places reached by hidden ways from the market, whose ids sort before every other.
 */
const grid = (secret: boolean) => {
  const id = (x: number, y: number) => `zz-${x}-${y}`;
  const out: Entity[] = [];
  for (let x = 0; x < 10; x++)
    for (let y = 0; y < 10; y++) {
      const exits = [
        [x + 1, y],
        [x - 1, y],
        [x, y + 1],
        [x, y - 1],
      ]
        .filter(([a = -1, b = -1]) => a >= 0 && a < 10 && b >= 0 && b < 10)
        .map(([a = 0, b = 0]) => `${id(a, b)}: 60`);
      if (secret && x === 0 && y === 0)
        exits.push("a0000a: 60 hidden", "a0000b: 60 hidden");
      out.push(place(id(x, y), exits));
    }
  if (secret) {
    out.push(place("a0000a", [`${id(0, 0)}: 60 hidden`], true));
    out.push(place("a0000b", [`${id(0, 0)}: 60 hidden`], true));
  }
  out.push(
    ent(
      `---\nbardo: character\nid: wren\nname: "Wren"\nat: ${id(6, 6)}\n---\n`,
    ),
  );
  return new Map(out.map((e) => [e.header.id, e]));
};
const market: EconomyProfile = {
  settlementId: "zz-0-0",
  size: 3,
  produces: ["grain"],
  needs: ["salt"],
};
const world = (seed: string): SimWorld => ({
  seed,
  tuning: simTuning({ marketEvents: 1000 }),
  calendar: null,
  factions: false,
  markets: { pack: DEFAULT_PACK, markets: [market], currencies: [] },
  encounters: null,
  chronicle: null,
  named: () => null,
});
const heardAtParty = (secret: boolean, seed: string) => {
  const entities = grid(secret);
  const r: SimRun | null = runTicks({
    engine: defaultEngine,
    to: 14 * DAY,
    entities,
    party: ["wren"],
    where: staying(entities),
    w: world(seed),
    seq: 5,
  });
  return JSON.stringify(
    (r?.arrivals ?? [])
      .filter((a) => a.at === "zz-6-6")
      .map((a) => [a.id, a.due, a.text]),
  );
};

describe("P1-A: no cap decides whether the party's place hears a rumour", () => {
  it("the reviewer's seeds: secret places by the market change nothing at the party's place", () => {
    for (const seed of ["200a00c0ffee0000", "202e00c0ffee0000"])
      expect(heardAtParty(true, seed), seed).toBe(heardAtParty(false, seed));
  });
  it("over many seeds (property), and the party does hear in some", () => {
    let heard = 0;
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 0xffffff }), (n) => {
        const seed = `${n.toString(16).padStart(6, "0")}00c0ffee0000`;
        const a = heardAtParty(false, seed);
        if (a !== "[]") heard++;
        expect(heardAtParty(true, seed)).toBe(a);
      }),
      { numRuns: 80 },
    );
    expect(heard).toBeGreaterThan(0);
  });
});

describe("P2-B: no buying and selling without time passing makes money", () => {
  it("whatever the tuning, lots and order (property)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 10, max: 100 }),
        fc.integer({ min: 100, max: 1000 }),
        fc.integer({ min: 0, max: 90 }),
        fc.integer({ min: 1, max: 5 }),
        fc.integer({ min: 1, max: 500 }),
        fc.array(
          fc.record({
            op: fc.constantFrom("buy" as const, "sell" as const),
            qty: fc.integer({ min: 1, max: 120 }),
          }),
          { minLength: 1, maxLength: 12 },
        ),
        (priceMin, priceMax, sellMargin, size, base, steps) => {
          const tuning = { ...SIM_DEFAULTS, priceMin, priceMax, sellMargin };
          const p: EconomyProfile = {
            settlementId: "m",
            size: size as 1,
            produces: ["grain"],
            needs: [],
          };
          const price = (off: number) =>
            Math.max(
              1,
              Math.round((base * stockPercent(p, "grain", off, tuning)) / 100),
            );
          let off = 0;
          let purse = 0;
          let held = 0;
          for (const s of steps) {
            const qty = s.op === "sell" ? Math.min(s.qty, held) : s.qty;
            if (qty === 0) continue;
            const lot = tradeLot(price, off, qty, s.op, sellMargin);
            purse += s.op === "buy" ? -lot.total : lot.total;
            held += s.op === "buy" ? qty : -qty;
            off += s.op === "buy" ? -qty : qty;
          }
          // sell what is left back: the round never ends above where it began
          if (held > 0)
            purse += tradeLot(price, off, held, "sell", sellMargin).total;
          expect(purse).toBeLessThanOrEqual(0);
        },
      ),
      { numRuns: 300 },
    );
  });
  it("the reviewer's lots: one buy, then a unit at a time, under priceMax 1000 or sellMargin 0", () => {
    for (const [tuning, qty] of [
      [simTuning({ priceMax: 1000 }), 72],
      [simTuning({ sellMargin: 0 }), 40],
    ] as const) {
      const p: EconomyProfile = {
        settlementId: "k",
        size: 4,
        produces: ["cloth"],
        needs: [],
      };
      const price = (off: number) =>
        Math.max(
          1,
          Math.round((20 * stockPercent(p, "cloth", off, tuning)) / 100),
        );
      let purse = -tradeLot(price, 0, qty, "buy", tuning.sellMargin).total;
      for (let i = 0; i < qty; i++)
        purse += tradeLot(price, -qty + i, 1, "sell", tuning.sellMargin).total;
      expect(purse).toBeLessThanOrEqual(0);
    }
  });
});

describe("round 2 P3: a witness's rumours, bounded by what a view shows", () => {
  const rumour = (n: number, extra: Partial<Claim> = {}): Claim => ({
    id: `k_${String(n).padStart(24, "0")}`,
    holder: "wren",
    about: { kind: "event", id: `ev-2.u${String(n).padStart(10, "0")}` },
    mode: "rumor",
    aware: true,
    state: "active",
    asserts: `They say thing ${n}.`,
    source: { kind: "event", ref: "ev-2" },
    sourceRevision: 2,
    at: 2,
    time: n,
    secret: false,
    ...extra,
  });
  const gmLine = (n: number): Claim => ({
    ...rumour(10_000 + n),
    about: { kind: "event", id: `ev-3.c${n + 1}` },
    mode: "observed",
    gmOnly: true,
    asserts: `A GM note ${n}.`,
  });
  const k = (claims: Claim[]): Knowledge => ({
    path: "knowledge/wren.md",
    holder: "wren",
    text: null,
    claims,
  });
  const visible = (r: ReturnType<typeof witnessWrite>) => {
    const w = r.write;
    if (w === null || !("content" in w)) return String(w);
    return w.content
      .split("\n")
      .filter((l) => l.startsWith("- They say"))
      .join("\n");
  };
  it("GM-only lines change neither which rumours are kept nor whether one is heard again", () => {
    const held = Array.from({ length: MAX_RUMOURS_HELD }, (_, i) => rumour(i));
    const added = [rumour(900), rumour(0, { id: "k_new" })];
    const plain = witnessWrite(k(held), added);
    const withGm = witnessWrite(
      k([...held, ...Array.from({ length: 200 }, (_, i) => gmLine(i))]),
      added,
    );
    expect(visible(withGm)).toBe(visible(plain));
    // the same words are not heard again, and the oldest went for the new one
    expect(visible(plain)).toMatch(/thing 900/);
    expect(visible(plain)).not.toMatch(/thing 0\./);
  });
  it("a consequence witnessed by a full holder is not written, never refused (round 3 F-2)", () => {
    const full = Array.from({ length: 400 }, (_, i) => gmLine(i));
    const { gmOnly: _, ...open } = gmLine(999);
    const consequence: Claim = { ...open, asserts: "The bell tolls." };
    const w = witnessWrite(k(full), [consequence]);
    expect(w).toEqual({ write: null, unwritten: true });
    // a rumour to a holder full of what views show is simply not written, and is no unwritten
    const shown = full.map(({ gmOnly: _, ...c }) => c);
    expect(witnessWrite(k(shown), [rumour(5)])).toEqual({
      write: null,
      unwritten: false,
    });
  });
});
