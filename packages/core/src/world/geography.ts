// Regional geography graph, lazily instantiated from World DNA. Ported from the old
// world/geography.ts; terrains and names come from the pack. Pure: no store, no clock. It
// PROPOSES places and links; the caller commits them. Committed (canonical) facts always win
// and are never regenerated: a proposal that would contradict one is rejected with a code.
//
// Distances are abstract "stages" of effort; bardo.json's world.minutesPerStage turns them into
// the minutes of a place's exits.
import { makeName, regionCulture } from "./culture.ts";
import { entityId, materialize, type SeedRng, type WorldDna } from "./dna.ts";
import { settleOn, type WorldPack } from "./pack.ts";

export type Terrain = string;
export type PlaceKind = "region" | "subregion" | "settlement" | "landmark";
export const PLACE_KINDS: readonly PlaceKind[] = [
  "region",
  "subregion",
  "settlement",
  "landmark",
];

export interface Place {
  readonly id: string;
  readonly kind: PlaceKind;
  readonly name: string;
  readonly parent: string | null; // containment
  readonly terrain: Terrain;
}

// "border": geographic adjacency between regions/subregions (not a way to travel).
// The others are traversable connections between settlements/landmarks.
export type LinkMode = "border" | "road" | "trail" | "river";
export const LINK_MODES: readonly LinkMode[] = [
  "border",
  "road",
  "trail",
  "river",
];
export type Crossing =
  | "free"
  | "ford"
  | "bridge"
  | "ferry"
  | "pass"
  | "blocked";
export const CROSSINGS: readonly Crossing[] = [
  "free",
  "ford",
  "bridge",
  "ferry",
  "pass",
  "blocked",
];
export interface Link {
  readonly id: string;
  readonly a: string;
  readonly b: string; // a < b
  readonly mode: LinkMode;
  readonly crossing: Crossing;
  readonly stages: number; // integer effort, >= 1
}

// Authoritative facts. `noLink` lists pair keys (see pairKey) declared NOT connected.
export interface Canon {
  readonly places: Readonly<Record<string, Place>>;
  readonly links: Readonly<Record<string, Link>>;
  readonly noLink: readonly string[];
}
export const EMPTY_CANON: Canon = { places: {}, links: {}, noLink: [] };

export const pairKey = (x: string, y: string) =>
  x < y ? `${x}|${y}` : `${y}|${x}`;

export type RejectCode =
  | "CANON_NO_LINK"
  | "CANON_PARENT_MISMATCH"
  | "CANON_KIND_MISMATCH";
export interface Proposal {
  readonly places: readonly Place[]; // only newly generated ones
  readonly links: readonly Link[]; // only newly generated ones
  readonly rejected: readonly {
    readonly id: string;
    readonly code: RejectCode;
  }[];
}

const SUFFIX_KIND = {
  land: "region",
  shire: "subregion",
  ford: "settlement",
  stone: "landmark",
} as const;
type SuffixKey = keyof typeof SUFFIX_KIND;

// Place generator v1 names: a stem plus a fixed suffix. From v2 on, and only when the DNA also
// carries a `culture` generator, names follow the region's own culture instead. A region keeps
// the generator it was created with: saved places are never renamed.
const nameOf = (
  dna: WorldDna,
  regionId: string,
  rng: SeedRng,
  suffix: SuffixKey,
  pack: WorldPack,
) =>
  (dna.generators.place ?? 1) >= 2 && Object.hasOwn(dna.generators, "culture")
    ? makeName(regionCulture(dna, regionId, pack).record, rng)
    : `${rng.pick(pack.names.stems)}${pack.names.suffixes[SUFFIX_KIND[suffix]]}`;

export function seedRegion(
  dna: WorldDna,
  canon: Canon,
  ordinal: number,
  pack: WorldPack,
) {
  return materialize<Place>(
    dna,
    canon.places,
    "place",
    ["region", String(ordinal)],
    (rng) => ({
      id: "",
      kind: "region",
      name: nameOf(
        dna,
        entityId(dna, "place", ["region", String(ordinal)]),
        rng,
        "land",
        pack,
      ),
      parent: null,
      terrain: rng.pick(pack.regionTerrains),
    }),
  );
}

const withId = (m: { id: string; record: Place }): Place => ({
  ...m.record,
  id: m.id,
});

const hasCrossing = (
  pack: WorldPack,
  pair: readonly Terrain[],
  c: "ferry" | "pass" | "ford",
) => pair.some((t) => pack.terrains[t]?.crossing === c);

function crossingFor(
  a: Terrain,
  b: Terrain,
  rng: SeedRng,
  mayBlock: boolean,
  pack: WorldPack,
): Crossing {
  const pair = [a, b];
  if (hasCrossing(pack, pair, "ferry"))
    return mayBlock && rng.next() < 0.5 ? "blocked" : "ferry";
  if (hasCrossing(pack, pair, "pass"))
    return mayBlock && rng.next() < 0.5 ? "blocked" : "pass";
  return hasCrossing(pack, pair, "ford") ? "ford" : "free";
}

// Expand ONE region: its subregions, their settlements and landmarks, and the links between
// them. Idempotent: expanding again with the proposal committed returns nothing new.
export function expandRegion(
  dna: WorldDna,
  canon: Canon,
  regionOrdinal: number,
  pack: WorldPack,
): Proposal {
  const regionPath = ["region", String(regionOrdinal)];
  const region = withId(seedRegion(dna, canon, regionOrdinal, pack));
  const places: Place[] = [];
  const links: Link[] = [];
  const rejected: { id: string; code: RejectCode }[] = [];
  const noLink = new Set(canon.noLink);
  const savedRegion = Object.hasOwn(canon.places, region.id)
    ? canon.places[region.id]
    : undefined;
  if (!savedRegion) {
    places.push(region);
  } else if (savedRegion.kind !== "region") {
    return {
      places,
      links,
      rejected: [{ id: region.id, code: "CANON_KIND_MISMATCH" }],
    };
  }

  // A link is generated only when at least one end is new in this proposal. Two saved places
  // with no saved link between them mean "no link".
  const fresh = new Set<string>(places.map((p) => p.id));
  const emitted = new Set<string>(); // a chord can repeat a spanning-tree edge

  const place = (
    path: readonly string[],
    kind: PlaceKind,
    parent: Place,
    gen: (rng: SeedRng) => Omit<Place, "id" | "kind" | "parent">,
  ) => {
    const m = materialize<Place>(dna, canon.places, "place", path, (rng) => ({
      id: "",
      kind,
      parent: parent.id,
      ...gen(rng),
    }));
    const p = withId(m);
    if (m.source === "committed") {
      // A saved place that disagrees about where it lives or what it is blocks its subtree.
      if (p.kind !== kind) {
        rejected.push({ id: p.id, code: "CANON_KIND_MISMATCH" });
        return null;
      }
      if (p.parent !== parent.id) {
        rejected.push({ id: p.id, code: "CANON_PARENT_MISMATCH" });
        return null;
      }
    } else {
      places.push(p);
      fresh.add(p.id);
    }
    return p;
  };

  const link = (
    x: Place,
    y: Place,
    type: "border" | "route",
    make: (rng: SeedRng) => Omit<Link, "id" | "a" | "b">,
  ) => {
    const [lo, hi] = x.id < y.id ? [x, y] : [y, x];
    const key = pairKey(lo.id, hi.id);
    const path = [lo.id, hi.id, type];
    const id = entityId(dna, "route", path);
    if (Object.hasOwn(canon.links, id) || emitted.has(id)) return;
    if (noLink.has(key) && type === "route") {
      rejected.push({ id, code: "CANON_NO_LINK" });
      return;
    }
    if (!fresh.has(x.id) && !fresh.has(y.id)) return;
    const m = materialize<Link>(dna, canon.links, "route", path, (rng) => ({
      id: "",
      a: lo.id,
      b: hi.id,
      ...make(rng),
    }));
    emitted.add(id);
    links.push({ ...m.record, id: m.id });
  };

  // The layout (how many children) is not stored, so a region that already has committed
  // children keeps exactly that many: a generator upgrade must never reshape saved ground.
  const savedCount = (path: readonly string[], max: number) => {
    let n = 0;
    for (let i = 0; i < max; i++)
      if (
        Object.hasOwn(
          canon.places,
          entityId(dna, "place", [...path, String(i)]),
        )
      )
        n = i + 1;
    return n;
  };
  const subCount =
    savedCount([...regionPath, "sub"], 4) ||
    materialize<number>(
      dna,
      {},
      "place",
      [...regionPath, "layout"],
      (rng) => 2 + rng.int(3),
    ).record;
  const subs: { sub: Place | null; anchor: Place | null }[] = [];
  for (let i = 0; i < subCount; i++) {
    const sub = place(
      [...regionPath, "sub", String(i)],
      "subregion",
      region,
      (rng) => ({
        name: nameOf(dna, region.id, rng, "shire", pack),
        terrain:
          rng.next() < 0.7 ? region.terrain : rng.pick(pack.subregionTerrains),
      }),
    );
    if (!sub) {
      subs.push({ sub: null, anchor: null });
      continue;
    }
    const count =
      savedCount([...regionPath, "sub", String(i), "settlement"], 2) ||
      materialize<number>(
        dna,
        {},
        "place",
        [...regionPath, "sub", String(i), "layout"],
        (rng) => 1 + rng.int(2),
      ).record;
    let anchor: Place | null = null;
    for (let s = 0; s < count; s++) {
      const p = place(
        [...regionPath, "sub", String(i), "settlement", String(s)],
        "settlement",
        sub,
        (rng) => ({
          name: nameOf(dna, region.id, rng, "ford", pack),
          // Settlements never stand in open water; landmarks may.
          terrain: settleOn(pack, sub.terrain),
        }),
      );
      if (p && !anchor) anchor = p;
      else if (p && anchor)
        link(anchor, p, "route", (rng) => ({
          mode: "trail",
          crossing: "free",
          stages: 1 + rng.int(3),
        }));
    }
    const lm = place(
      [...regionPath, "sub", String(i), "landmark", "0"],
      "landmark",
      sub,
      (rng) => ({
        name: nameOf(dna, region.id, rng, "stone", pack),
        terrain: sub.terrain,
      }),
    );
    if (lm && anchor)
      link(anchor, lm, "route", (rng) => ({
        mode: "trail",
        crossing: "free",
        stages: 1 + rng.int(4),
      }));
    subs.push({ sub, anchor });
  }

  // Subregion adjacency: a spanning tree (so the region is connected) plus one extra chord
  // that may be a natural barrier. Tree borders are never blocked.
  for (let i = 1; i < subs.length; i++) {
    const cur = subs[i] as (typeof subs)[number];
    const parentIndex = materialize<number>(
      dna,
      {},
      "place",
      [...regionPath, "sub", String(i), "tree"],
      (rng) => rng.int(i),
    ).record;
    const par = subs[parentIndex] as (typeof subs)[number];
    const curSub = cur.sub;
    const parSub = par.sub;
    if (!curSub || !parSub) continue;
    let crossing: Crossing = "free";
    link(parSub, curSub, "border", (rng) => {
      crossing = crossingFor(parSub.terrain, curSub.terrain, rng, false, pack);
      return { mode: "border", crossing, stages: 1 };
    });
    if (cur.anchor && par.anchor)
      link(par.anchor, cur.anchor, "route", (rng) => ({
        mode:
          crossing === "ferry"
            ? "river"
            : hasCrossing(pack, [parSub.terrain, curSub.terrain], "pass")
              ? "trail"
              : "road",
        crossing: crossing === "free" ? "free" : crossing,
        stages: 2 + rng.int(9),
      }));
  }
  const first = subs[0]?.sub;
  const last = subs.at(-1)?.sub;
  if (subs.length >= 3 && first && last) {
    link(first, last, "border", (rng) => ({
      mode: "border",
      crossing: crossingFor(first.terrain, last.terrain, rng, true, pack),
      stages: 1,
    }));
  }
  return { places, links, rejected };
}

// Canon plus a proposal, as one read-only view for queries. Does not persist anything.
export function withProposal(canon: Canon, p: Proposal): Canon {
  return {
    places: {
      ...canon.places,
      ...Object.fromEntries(p.places.map((x) => [x.id, x])),
    },
    links: {
      ...canon.links,
      ...Object.fromEntries(p.links.map((x) => [x.id, x])),
    },
    noLink: canon.noLink,
  };
}

export type GraphIssue =
  | "DUPLICATE_PAIR"
  | "DANGLING_LINK"
  | "SELF_LINK"
  | "PARENT_MISSING"
  | "PARENT_CYCLE"
  | "BAD_HIERARCHY"
  | "SETTLEMENT_IN_WATER"
  | "BAD_STAGES"
  | "UNORDERED_LINK"
  | "BLOCKED_ROUTE"
  | "NO_LINK_VIOLATED";

const PARENT_KIND: Record<PlaceKind, PlaceKind[] | null> = {
  region: null,
  subregion: ["region"],
  settlement: ["subregion"],
  landmark: ["subregion"],
};

export function validateGraph(g: Canon, pack: WorldPack): GraphIssue[] {
  const issues = new Set<GraphIssue>();
  for (const p of Object.values(g.places)) {
    const allowed = PARENT_KIND[p.kind];
    if (allowed === null ? p.parent !== null : p.parent === null)
      issues.add("BAD_HIERARCHY");
    if (p.parent !== null) {
      const par = g.places[p.parent];
      if (!par) issues.add("PARENT_MISSING");
      else if (allowed && !allowed.includes(par.kind))
        issues.add("BAD_HIERARCHY");
    }
    const seen = new Set<string>();
    for (let c: Place | undefined = p; c?.parent; c = g.places[c.parent]) {
      if (seen.has(c.id)) {
        issues.add("PARENT_CYCLE");
        break;
      }
      seen.add(c.id);
    }
    if (
      p.kind === "settlement" &&
      pack.terrains[p.terrain]?.settleAs !== undefined
    )
      issues.add("SETTLEMENT_IN_WATER");
  }
  const pairs = new Set<string>();
  const none = new Set(g.noLink);
  for (const l of Object.values(g.links)) {
    if (!g.places[l.a] || !g.places[l.b]) issues.add("DANGLING_LINK");
    if (l.a === l.b) issues.add("SELF_LINK");
    if (l.a > l.b) issues.add("UNORDERED_LINK");
    if (!Number.isSafeInteger(l.stages) || l.stages < 1)
      issues.add("BAD_STAGES");
    const key = `${pairKey(l.a, l.b)}|${l.mode === "border" ? "b" : "r"}`;
    if (pairs.has(key)) issues.add("DUPLICATE_PAIR");
    pairs.add(key);
    if (l.mode !== "border" && l.crossing === "blocked")
      issues.add("BLOCKED_ROUTE");
    if (l.mode !== "border" && none.has(pairKey(l.a, l.b)))
      issues.add("NO_LINK_VIOLATED");
  }
  return [...issues].sort();
}

export const regionOf = (g: Canon, id: string): string | null => {
  const seen = new Set<string>();
  for (
    let c: Place | undefined = g.places[id];
    c && !seen.has(c.id);
    c = c.parent ? g.places[c.parent] : undefined
  ) {
    if (c.kind === "region") return c.id;
    seen.add(c.id);
  }
  return null;
};

export function adjacent(g: Canon, id: string): string[] {
  const out = new Set<string>();
  for (const l of Object.values(g.links))
    if (l.mode === "border") {
      if (l.a === id) out.add(l.b);
      if (l.b === id) out.add(l.a);
    }
  return [...out].sort();
}

// Cheapest passable route over traversable links (never borders), deterministic ties by id.
export function route(
  g: Canon,
  from: string,
  to: string,
  allow: (l: Link) => boolean = () => true,
) {
  if (!g.places[from] || !g.places[to]) return null;
  const edges = new Map<string, Link[]>();
  for (const l of Object.values(g.links).sort((x, y) =>
    x.id < y.id ? -1 : 1,
  )) {
    if (l.mode === "border" || l.crossing === "blocked" || !allow(l)) continue;
    for (const x of [l.a, l.b]) edges.set(x, [...(edges.get(x) ?? []), l]);
  }
  const best = new Map<
    string,
    { cost: number; via: Link | null; prev: string | null }
  >([[from, { cost: 0, via: null, prev: null }]]);
  // Binary heap of [cost, id]; stale entries are skipped. Order is (cost, id), so ties resolve
  // the same way whatever the insertion order.
  const heap: [number, string][] = [[0, from]];
  const less = (a: [number, string], b: [number, string]) =>
    a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
  const at = (i: number) => heap[i] as [number, string];
  const swap = (i: number, j: number) => {
    const t = at(i);
    heap[i] = at(j);
    heap[j] = t;
  };
  const push = (item: [number, string]) => {
    heap.push(item);
    for (let i = heap.length - 1; i > 0; ) {
      const parent = (i - 1) >> 1;
      if (!less(at(i), at(parent))) break;
      swap(i, parent);
      i = parent;
    }
  };
  const pop = () => {
    const top = at(0);
    const last = heap.pop() as [number, string];
    if (heap.length > 0) {
      heap[0] = last;
      for (let i = 0; ; ) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < heap.length && less(at(l), at(m))) m = l;
        if (r < heap.length && less(at(r), at(m))) m = r;
        if (m === i) break;
        swap(i, m);
        i = m;
      }
    }
    return top;
  };
  while (heap.length > 0) {
    const [dist, cur] = pop();
    if (dist > (best.get(cur)?.cost ?? Number.POSITIVE_INFINITY)) continue;
    if (cur === to) break;
    for (const l of edges.get(cur) ?? []) {
      const next = l.a === cur ? l.b : l.a;
      const cost = dist + l.stages;
      const old = best.get(next);
      if (!old || cost < old.cost) {
        best.set(next, { cost, via: l, prev: cur });
        push([cost, next]);
      }
    }
  }
  const end = best.get(to);
  if (!end) return null;
  const path: string[] = [to];
  const via: string[] = [];
  for (let c = to; best.get(c)?.prev != null; ) {
    const b = best.get(c) as { via: Link; prev: string };
    path.unshift(b.prev);
    via.unshift(b.via.id);
    c = b.prev;
  }
  return { path, links: via, stages: end.cost };
}
