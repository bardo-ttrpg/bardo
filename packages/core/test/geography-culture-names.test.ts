import { describe, expect, it } from "vitest";
import {
  type Canon,
  EMPTY_CANON,
  expandRegion,
  DEFAULT_PACK as P,
  regionCulture,
  validateGraph,
} from "../src/index.ts";

const dna = (seed: string, place: number, culture = true) => ({
  seed,
  generators: { place, route: 1, ...(culture ? { culture: 1 } : {}) },
  constraints: {},
});
const canonOf = (p: ReturnType<typeof expandRegion>): Canon => ({
  places: Object.fromEntries(p.places.map((x) => [x.id, x])),
  links: Object.fromEntries(p.links.map((l) => [l.id, l])),
  noLink: [],
});

describe("culture-based place names (place generator v2)", () => {
  it("leaves v1 exactly as it was, with or without a culture generator", () => {
    for (let i = 0; i < 20; i++) {
      const a = expandRegion(dna(`n${i}`, 1, false), EMPTY_CANON, 0, P);
      const b = expandRegion(dna(`n${i}`, 1, true), EMPTY_CANON, 0, P);
      expect(b).toEqual(a);
    }
  });

  it("without a culture generator v2 uses the old names (same seeds, so same places)", () => {
    for (let i = 0; i < 20; i++) {
      const plain = expandRegion(dna(`p${i}`, 2, false), EMPTY_CANON, 0, P);
      const cultured = expandRegion(dna(`p${i}`, 2, true), EMPTY_CANON, 0, P);
      expect(cultured.places.map((p) => p.id)).toEqual(
        plain.places.map((p) => p.id),
      );
      expect(
        plain.places.every((p) => /(land|shire|ford|stone)$/.test(p.name)),
      ).toBe(true);
    }
  });

  it("keeps permanent ids and a valid graph (terrain and routes may differ: names draw from the same rng)", () => {
    for (let i = 0; i < 40; i++) {
      const v1 = expandRegion(dna(`s${i}`, 2, false), EMPTY_CANON, 0, P);
      const v2 = expandRegion(dna(`s${i}`, 2), EMPTY_CANON, 0, P);
      expect(v2.places.map((p) => p.id)).toEqual(v1.places.map((p) => p.id));
      expect(validateGraph(canonOf(v2), P)).toEqual([]);
      const changed = v2.places.filter((p, k) => p.name !== v1.places[k]!.name);
      expect(changed.length).toBeGreaterThan(0);
    }
  });

  it("v2 names follow the region's culture endings and are valid file names", () => {
    const d = dna("endings", 2);
    const p = expandRegion(d, EMPTY_CANON, 0, P);
    const region = p.places.find((x) => x.kind === "region")!;
    const culture = regionCulture(d, region.id, P).record;
    for (const place of p.places) {
      expect(place.name).toMatch(/^[A-Z][a-z]{2,13}$/);
      expect(
        culture.endings.some((e) => place.name.toLowerCase().endsWith(e)) ||
          place.name.length === 14,
      ).toBe(true);
    }
  });

  it("a saved v1 region is never renamed by a v2 expansion", () => {
    const v1 = expandRegion(dna("keep", 1), EMPTY_CANON, 0, P);
    const saved = canonOf(v1);
    const v2 = expandRegion(dna("keep", 2), saved, 0, P);
    expect(v2.places).toEqual([]); // everything already committed: nothing new, nothing renamed
    expect(v2.rejected).toEqual([]);
  });
});
