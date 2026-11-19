import { describe, expect, it } from "vitest";
import {
  type Canon,
  EMPTY_CANON,
  eraOf,
  expandRegion,
  type HistoryEvent,
  DEFAULT_PACK as P,
  regionHistory,
  settlementHistory,
  validateHistory,
} from "../src/index.ts";

const dna = (seed: string, history = 1) => ({
  seed,
  generators: { place: 1, route: 1, history },
  constraints: {},
});
function canonFor(seed: string): Canon {
  const p = expandRegion(dna(seed), EMPTY_CANON, 0, P);
  return {
    places: Object.fromEntries(p.places.map((x) => [x.id, x])),
    links: {},
    noLink: [],
  };
}

const ERAS = P.eras.map((e) => e.name);

describe("history", () => {
  it("is causally consistent and deterministic for many seeds", () => {
    let conflicts = 0;
    for (let i = 0; i < 100; i++) {
      const seed = `hist${i}`;
      const c = canonFor(seed);
      const h = regionHistory(dna(seed), c);
      expect(validateHistory(c, h)).toEqual([]);
      expect(regionHistory(dna(seed), c)).toEqual(h);
      conflicts += h.filter((e) => e.kind === "conflict").length;
      // sorted by year
      for (let k = 1; k < h.length; k++)
        expect(h[k]!.year).toBeGreaterThanOrEqual(h[k - 1]!.year);
    }
    expect(conflicts).toBeGreaterThan(0); // the cross-settlement path is exercised
  });

  it("each settlement's story is independent of the others", () => {
    const c = canonFor("indep");
    const ids = Object.values(c.places)
      .filter((p) => p.kind === "settlement")
      .map((p) => p.id)
      .sort();
    const fwd = ids.map((id) => settlementHistory(dna("indep"), c, id)!.record);
    const rev = [...ids]
      .reverse()
      .map((id) => settlementHistory(dna("indep"), c, id)!.record)
      .reverse();
    expect(rev).toEqual(fwd);
  });

  it("keeps a saved history untouched after a generator upgrade and refuses non-settlements", () => {
    const c = canonFor("up");
    const id = Object.values(c.places).find((p) => p.kind === "settlement")!.id;
    const v1 = settlementHistory(dna("up", 1), c, id)!;
    const after = settlementHistory(dna("up", 2), c, id, {
      [v1.id]: v1.record,
    })!;
    expect(after.source).toBe("committed");
    expect(after.record).toBe(v1.record);
    const region = Object.values(c.places).find((p) => p.kind === "region")!;
    expect(settlementHistory(dna("up"), c, region.id)).toBeNull();
    expect(settlementHistory(dna("up"), c, "__proto__")).toBeNull();
  });

  it("names every way a timeline can contradict itself", () => {
    const c = canonFor("bad");
    const h = regionHistory(dna("bad"), c);
    const codes = (events: readonly HistoryEvent[]) =>
      validateHistory(c, events).map((i) => i.code);
    const nonFounding = h.find((e) => e.kind === "disaster")!;
    const founding = h.find(
      (e) =>
        e.kind === "founded" && e.settlementId === nonFounding.settlementId,
    )!;
    const swap = (e: HistoryEvent, over: Partial<HistoryEvent>) =>
      h.map((x) => (x === e ? { ...x, ...over } : x));
    expect(codes([...h, h[0]!])).toContain("DUPLICATE_ID");
    expect(codes(swap(nonFounding, { settlementId: "place_nope" }))).toContain(
      "UNKNOWN_SETTLEMENT",
    );
    expect(codes(swap(nonFounding, { year: 0 }))).toContain("BAD_YEAR");
    expect(codes(swap(nonFounding, { causes: ["nothing"] }))).toContain(
      "MISSING_CAUSE",
    );
    expect(codes(swap(nonFounding, { year: founding.year }))).toEqual(
      expect.arrayContaining(["CAUSE_NOT_EARLIER", "BEFORE_FOUNDING"]),
    );
    expect(codes(swap(nonFounding, { causes: [] }))).toContain("CAUSELESS");
    expect(codes(swap(founding, { causes: [nonFounding.id] }))).toEqual(
      expect.arrayContaining(["CAUSELESS", "CYCLE"]),
    );
    expect(codes(h.filter((e) => e !== founding))).toContain("NO_FOUNDING");
    expect(
      codes(swap(nonFounding, { otherId: founding.settlementId })),
    ).toContain("BAD_CONFLICT");
    // a clean timeline has none of them
    expect(codes(h)).toEqual([]);
  });

  it("maps years to eras", () => {
    expect(ERAS.map((_, i) => eraOf([1, 250, 500, 800][i]!, P))).toEqual([
      ...ERAS,
    ]);
    expect(eraOf(249, P)).toBe("Dawn");
    expect(eraOf(1000, P)).toBe("Recent");
  });
});
