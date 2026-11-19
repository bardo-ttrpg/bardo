// Joins two regions with one road between their lowest-id settlements, ported from the old
// world/joinRegions.ts. Pure and deterministic: the same two places always give the same link
// (id, crossing, effort), so a repeat is recognised and nothing is ever added twice. It never
// edits a saved place or link, refuses a pair declared NOT connected, and refuses regions that
// are already joined by any road, trail or river. `joinPlaces` is the same road between any two
// place ids (a generated settlement and a hand-made place).
import { materialize, type WorldDna } from "./dna.ts";
import {
  type Canon,
  type Crossing,
  type Link,
  pairKey,
  regionOf,
} from "./geography.ts";

export type JoinResult =
  | { ok: true; link: Link }
  | {
      ok: false;
      code:
        | "SAME_REGION"
        | "UNKNOWN_REGION"
        | "NO_SETTLEMENT"
        | "NO_LINK_DECLARED"
        | "ALREADY_JOINED";
    };

const JOIN_CROSSINGS: readonly Crossing[] = [
  "free",
  "free",
  "ford",
  "bridge",
  "pass",
];
const JOIN_DNA: WorldDna = {
  seed: "join",
  generators: { route: 1 },
  constraints: {},
};

export const firstSettlement = (g: Canon, region: string): string | null => {
  const ids = Object.values(g.places)
    .filter((p) => p.kind === "settlement" && regionOf(g, p.id) === region)
    .map((p) => p.id)
    .sort();
  return ids[0] ?? null;
};

/** The road between two places, as joinRegions makes it (the link a < b). */
export function joinPlaces(
  g: Pick<Canon, "links">,
  x: string,
  y: string,
): Link {
  const [lo, hi] = x < y ? [x, y] : [y, x];
  const m = materialize<Link>(
    JOIN_DNA,
    g.links,
    "route",
    [lo, hi, "join"],
    (rng) => ({
      id: "",
      a: lo,
      b: hi,
      mode: "road",
      crossing: rng.pick(JOIN_CROSSINGS),
      stages: 4 + rng.int(5),
    }),
  );
  return { ...m.record, id: m.id };
}

export function joinRegions(
  g: Canon,
  regionA: string,
  regionB: string,
): JoinResult {
  if (regionA === regionB) return { ok: false, code: "SAME_REGION" };
  for (const r of [regionA, regionB])
    if (g.places[r]?.kind !== "region")
      return { ok: false, code: "UNKNOWN_REGION" };
  const sa = firstSettlement(g, regionA);
  const sb = firstSettlement(g, regionB);
  if (!sa || !sb) return { ok: false, code: "NO_SETTLEMENT" };
  const [lo, hi] = sa < sb ? [sa, sb] : [sb, sa];
  if (g.noLink.includes(pairKey(lo, hi)))
    return { ok: false, code: "NO_LINK_DECLARED" };
  for (const l of Object.values(g.links)) {
    if (l.mode === "border") continue;
    const ra = regionOf(g, l.a);
    const rb = regionOf(g, l.b);
    if (
      (ra === regionA && rb === regionB) ||
      (ra === regionB && rb === regionA)
    )
      return { ok: false, code: "ALREADY_JOINED" };
  }
  return { ok: true, link: joinPlaces(g, lo, hi) };
}
