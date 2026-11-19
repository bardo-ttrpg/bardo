import { describe, expect, it } from "vitest";
import {
  type Canon,
  EMPTY_CANON,
  expandRegion,
  joinRegions,
  DEFAULT_PACK as P,
  regionOf,
  route,
  validateGraph,
  withProposal,
} from "../src/index.ts";

const dna = (seed: string) => ({
  seed,
  generators: { place: 2, route: 1, economy: 1, history: 1, culture: 1 },
  constraints: {},
});
function world(a = "alpha", b = "beta") {
  const one = withProposal(
    EMPTY_CANON,
    expandRegion(dna(a), EMPTY_CANON, 0, P),
  );
  const two = withProposal(one, expandRegion(dna(b), one, 0, P));
  const regions = Object.values(two.places).filter((p) => p.kind === "region");
  return { g: two, ra: regions[0]!.id, rb: regions[1]!.id };
}

describe("joining regions", () => {
  it("adds one valid road between settlements of the two regions", () => {
    const { g, ra, rb } = world();
    const r = joinRegions(g, ra, rb);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const joined: Canon = {
      ...g,
      links: { ...g.links, [r.link.id]: r.link },
    };
    expect(validateGraph(joined, P)).toEqual([]);
    expect(r.link.mode).toBe("road");
    expect(r.link.a < r.link.b).toBe(true);
    expect(r.link.stages).toBeGreaterThanOrEqual(4);
    expect(r.link.stages).toBeLessThanOrEqual(8);
    expect(
      [regionOf(joined, r.link.a), regionOf(joined, r.link.b)].sort(),
    ).toEqual([ra, rb].sort());
    // routes now cross between the regions, in either order
    expect(route(joined, r.link.a, r.link.b)).not.toBeNull();
    expect(joinRegions(g, rb, ra)).toEqual(r);
  });

  it("recognises a repeat and never adds a second road", () => {
    const { g, ra, rb } = world();
    const r = joinRegions(g, ra, rb);
    if (!r.ok) throw new Error("join");
    const joined: Canon = { ...g, links: { ...g.links, [r.link.id]: r.link } };
    expect(joinRegions(joined, ra, rb)).toEqual({
      ok: false,
      code: "ALREADY_JOINED",
    });
  });

  it("refuses same, unknown or empty regions and a declared no-link pair", () => {
    const { g, ra, rb } = world();
    expect(joinRegions(g, ra, ra)).toEqual({ ok: false, code: "SAME_REGION" });
    expect(joinRegions(g, ra, "nope")).toEqual({
      ok: false,
      code: "UNKNOWN_REGION",
    });
    const r = joinRegions(g, ra, rb);
    if (!r.ok) throw new Error("join");
    const blocked: Canon = { ...g, noLink: [`${r.link.a}|${r.link.b}`] };
    expect(joinRegions(blocked, ra, rb).ok).toBe(false);
    const bare: Canon = {
      places: { [ra]: g.places[ra]!, [rb]: g.places[rb]! },
      links: {},
      noLink: [],
    };
    expect(joinRegions(bare, ra, rb)).toEqual({
      ok: false,
      code: "NO_SETTLEMENT",
    });
  });

  it("is deterministic across 40 seed pairs and always valid", () => {
    for (let i = 0; i < 40; i++) {
      const { g, ra, rb } = world(`a${i}`, `b${i}`);
      const r = joinRegions(g, ra, rb);
      expect(r).toEqual(joinRegions(g, ra, rb));
      if (!r.ok) throw new Error("join");
      expect(
        validateGraph({ ...g, links: { ...g.links, [r.link.id]: r.link } }, P),
      ).toEqual([]);
    }
  });

  it("never throws on damaged graphs and never adds to one it cannot place", () => {
    const { g, ra, rb } = world();
    const places = Object.values(g.places);
    for (let i = 0; i < 200; i++) {
      const drop = new Set(
        places.filter((_, j) => (i * 7 + j * 13) % 5 === 0).map((p) => p.id),
      );
      const damaged: Canon = {
        places: Object.fromEntries(
          places.filter((p) => !drop.has(p.id)).map((p) => [p.id, p]),
        ),
        links: i % 3 === 0 ? {} : g.links,
        noLink: i % 4 === 0 ? ["junk"] : [],
      };
      expect(() => joinRegions(damaged, ra, rb)).not.toThrow();
      expect(() => joinRegions(damaged, "x", i % 2 ? ra : "")).not.toThrow();
    }
    for (const bad of [null, undefined, 5, {}, "a|b"] as never[])
      expect(joinRegions(g, bad, rb).ok).toBe(false);
  });
});
