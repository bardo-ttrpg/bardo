// World-scale measurements for the geography file, ported from the old world-geography-scale
// test. The old world kept one file per region and loaded them lazily; the new one keeps the
// whole map in rules/world/geography.md, so the measures are of that file: its size near the
// entity cap, its round trip, and a route across the whole world. The default run checks one
// tier with loose bounds, so a regression in complexity (not speed) is caught.
import { describe, expect, it } from "vitest";
import {
  type Canon,
  generateWorld,
  type Link,
  MAX_WORLD_FILE_BYTES,
  DEFAULT_PACK as P,
  type Place,
  parseGeography,
  route,
  serializeGeography,
} from "../src/index.ts";
import { utf8Length } from "../src/text.ts";

const ms = (f: () => void) => {
  const t = Date.now();
  f();
  return Date.now() - t;
};

describe("geography at world scale", () => {
  it("about 2,000 places: the file stays far under its cap and reads back in time", () => {
    // 260 regions hold about 2,000 settlements and sites, the campaign's entity cap.
    let w!: ReturnType<typeof generateWorld>;
    const gen = ms(() => {
      w = generateWorld("5ca1e5ca", 260, P);
    });
    const leaves = w.places.filter(
      (p) => p.kind === "settlement" || p.kind === "landmark",
    );
    expect(leaves.length).toBeGreaterThan(1800);
    const text = serializeGeography({ places: w.places, routes: w.routes });
    const bytes = utf8Length(text);
    expect(bytes).toBeLessThan(MAX_WORLD_FILE_BYTES / 2);
    let parsed!: ReturnType<typeof parseGeography>;
    const parse = ms(() => {
      parsed = parseGeography(text);
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(serializeGeography(parsed.doc)).toBe(text);
    // Every region is joined to the one before it: a route crosses the whole world.
    const canon: Canon = {
      places: Object.fromEntries(
        parsed.doc.places.map((p) => [p.id, p as unknown as Place]),
      ),
      links: Object.fromEntries(
        parsed.doc.routes.map((r, i) => [
          `l${i}`,
          { ...r, id: `l${i}` } as Link,
        ]),
      ),
      noLink: [],
    };
    const first = w.regions[0]?.first as string;
    const last = w.regions.at(-1)?.first as string;
    let r: ReturnType<typeof route> = null;
    const across = ms(() => {
      r = route(canon, first, last);
    });
    expect(r).not.toBeNull();
    expect(gen + parse + across).toBeLessThan(10_000);
  });

  it("a place record never needs more than a few hundred bytes", () => {
    const p: Place = {
      id: `place_${"a".repeat(20)}`,
      kind: "settlement",
      name: "Oakford",
      parent: `place_${"b".repeat(20)}`,
      terrain: "plains",
    };
    expect(JSON.stringify(p).length).toBeLessThan(300);
  });
});
