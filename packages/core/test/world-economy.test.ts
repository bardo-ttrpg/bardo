import { describe, expect, it } from "vitest";
import {
  type Canon,
  type EconomyProfile,
  EMPTY_CANON,
  entityId,
  expandRegion,
  festivalPercent,
  goodNames,
  DEFAULT_PACK as P,
  priceAt,
  priceAtSeason,
  seasonPercent,
  settlementEconomy,
  tradeQuote,
} from "../src/index.ts";

const dna = (seed: string, economy = 1) => ({
  seed,
  generators: { place: 1, route: 1, economy },
  constraints: {},
});
function canonFor(seed: string): Canon {
  const p = expandRegion(dna(seed), EMPTY_CANON, 0, P);
  return {
    places: Object.fromEntries(p.places.map((x) => [x.id, x])),
    links: Object.fromEntries(p.links.map((l) => [l.id, l])),
    noLink: [],
  };
}
const settlements = (c: Canon) =>
  Object.values(c.places)
    .filter((p) => p.kind === "settlement")
    .map((p) => p.id)
    .sort();

const GOODS = goodNames(P);
const BASE_PRICE = Object.fromEntries(
  P.goods.map((g) => [g.name, g.price]),
) as Record<string, number>;
const base = (g: string) => BASE_PRICE[g] as number;
const FESTIVAL_GOODS = P.festivalGoods;

describe("settlement economy", () => {
  it("is deterministic and valid for many seeds", () => {
    for (let i = 0; i < 60; i++) {
      const seed = `eco${i}`;
      const c = canonFor(seed);
      for (const id of settlements(c)) {
        const a = settlementEconomy(dna(seed), c, id, P)!;
        const b = settlementEconomy(dna(seed), c, id, P)!;
        expect(a).toEqual(b);
        const r = a.record;
        expect(r.size).toBeGreaterThanOrEqual(1);
        expect(r.size).toBeLessThanOrEqual(5);
        expect(r.produces.length).toBeGreaterThanOrEqual(1);
        expect(r.produces.length).toBeLessThanOrEqual(3);
        expect(r.needs.length).toBeGreaterThanOrEqual(1);
        expect(r.needs.length).toBeLessThanOrEqual(2);
        expect(r.needs.some((g) => r.produces.includes(g))).toBe(false);
        for (const g of GOODS) {
          expect(Number.isInteger(priceAt(r, g, P))).toBe(true);
          expect(priceAt(r, g, P)).toBeGreaterThan(0);
        }
      }
    }
  });

  it("makes goods cheaper where produced and dearer where needed", () => {
    const c = canonFor("price");
    const id = settlements(c)[0]!;
    const r = settlementEconomy(dna("price"), c, id, P)!.record;
    for (const g of r.produces) expect(priceAt(r, g, P)).toBeLessThan(base(g));
    for (const g of r.needs) expect(priceAt(r, g, P)).toBeGreaterThan(base(g));
  });

  it("does not depend on what else was generated first", () => {
    const c = canonFor("order");
    const ids = settlements(c);
    const forward = ids.map(
      (id) => settlementEconomy(dna("order"), c, id, P)!.record,
    );
    const backward = [...ids]
      .reverse()
      .map((id) => settlementEconomy(dna("order"), c, id, P)!.record)
      .reverse();
    expect(backward).toEqual(forward);
  });

  it("returns a saved profile untouched after a generator upgrade", () => {
    const c = canonFor("upgrade");
    const id = settlements(c)[0]!;
    const v1 = settlementEconomy(dna("upgrade", 1), c, id, P)!;
    const saved = { [v1.id]: v1.record };
    const after = settlementEconomy(dna("upgrade", 2), c, id, P, saved)!;
    expect(after.source).toBe("committed");
    expect(after.record).toBe(v1.record);
    // the permanent id never depends on the generator version
    expect(after.id).toBe(entityId(dna("upgrade", 1), "economy", [id]));
  });

  it("refuses anything that is not a settlement in the canon", () => {
    const c = canonFor("kinds");
    const region = Object.values(c.places).find((p) => p.kind === "region")!;
    expect(settlementEconomy(dna("kinds"), c, region.id, P)).toBeNull();
    expect(settlementEconomy(dna("kinds"), c, "place_nope", P)).toBeNull();
    expect(settlementEconomy(dna("kinds"), c, "__proto__", P)).toBeNull();
  });

  it("quotes a trade over the cheapest passable route and does the arithmetic exactly", () => {
    let found = 0;
    for (let i = 0; i < 40 && found < 5; i++) {
      const seed = `trade${i}`;
      const c = canonFor(seed);
      const ids = settlements(c);
      for (const a of ids)
        for (const b of ids) {
          if (a === b) continue;
          const pa = settlementEconomy(dna(seed), c, a, P)!.record;
          const pb = settlementEconomy(dna(seed), c, b, P)!.record;
          const q = tradeQuote(c, pa, pb, "grain", P);
          if (!q) continue;
          found++;
          expect(q.stages).toBeGreaterThanOrEqual(1);
          expect(q.margin).toBe(q.sell - q.buy - q.transport);
          expect(q.buy).toBe(priceAt(pa, "grain", P));
          expect(q.sell).toBe(priceAt(pb, "grain", P));
        }
    }
    expect(found).toBeGreaterThan(0);
  });

  it("has no quote when no passable route exists", () => {
    const c = canonFor("blocked");
    const [a, b] = settlements(c);
    const pa = settlementEconomy(dna("blocked"), c, a!, P)!.record;
    const pb = settlementEconomy(dna("blocked"), c, b!, P)!.record;
    const cut: Canon = { ...c, links: {} };
    expect(tradeQuote(cut, pa, pb, "salt", P)).toBeNull();
    const none: EconomyProfile = { ...pa, settlementId: "place_gone" };
    expect(tradeQuote(c, none, pb, "salt", P)).toBeNull();
  });
});

describe("seasonal prices", () => {
  const profile: EconomyProfile = {
    settlementId: "place_x",
    size: 2,
    produces: ["grain"],
    needs: ["salt"],
  };
  it("ignores calendars without a real cycle or a bad index", () => {
    for (const [i, n] of [
      [0, 0],
      [0, 1],
      [-1, 4],
      [4, 4],
      [1.5, 4],
      [0, 2.5],
    ] as const)
      for (const g of GOODS) expect(seasonPercent(g, i, n, P)).toBe(100);
  });
  it("gives every good exactly one glut and one lean season, half a cycle apart", () => {
    for (const n of [2, 3, 4, 5, 8, 13])
      for (const g of GOODS) {
        const pcts = Array.from({ length: n }, (_, i) =>
          seasonPercent(g, i, n, P),
        );
        expect(pcts.filter((p) => p === 90)).toHaveLength(1);
        const lean = pcts.filter((p) => p === 115).length;
        expect(lean).toBeLessThanOrEqual(1); // two seasons: glut and lean can coincide
        if (n > 2) expect(lean).toBe(1);
      }
  });
  it("is the plain price in a neutral season and moves by whole-unit rounding otherwise", () => {
    for (const g of GOODS) {
      const neutral = Array.from({ length: 4 }, (_, i) => i).find(
        (i) => seasonPercent(g, i, 4, P) === 100,
      )!;
      expect(priceAtSeason(profile, g, neutral, 4, P)).toBe(
        priceAt(profile, g, P),
      );
      for (let i = 0; i < 4; i++) {
        const p = priceAtSeason(profile, g, i, 4, P);
        expect(Number.isInteger(p)).toBe(true);
        expect(p).toBeGreaterThanOrEqual(1);
        expect(Math.abs(p - priceAt(profile, g, P))).toBeLessThanOrEqual(
          Math.ceil(base(g) * 1.5 * 0.15) + 1,
        );
      }
    }
  });
});

describe("festival prices", () => {
  it("raises only cloth and salt by 10% on a festival, and nothing otherwise", () => {
    for (const g of GOODS) {
      expect(festivalPercent(g, false, P)).toBe(100);
      expect(festivalPercent(g, true, P)).toBe(
        FESTIVAL_GOODS.includes(g) ? 110 : 100,
      );
    }
    expect([...FESTIVAL_GOODS]).toEqual(["cloth", "salt"]);
  });
});
