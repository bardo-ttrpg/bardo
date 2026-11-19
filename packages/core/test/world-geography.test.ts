import { describe, expect, it } from "vitest";
import type { WorldDna } from "../src/index.ts";
import {
  adjacent,
  type Canon,
  EMPTY_CANON,
  expandRegion,
  type Link,
  DEFAULT_PACK as P,
  type Place,
  pairKey,
  regionOf,
  route,
  seedRegion,
  validateGraph,
  withProposal,
} from "../src/index.ts";

const dna = (seed = "ember-coast", v = 1): WorldDna => ({
  seed,
  generators: { place: v, route: v },
  constraints: {},
});
const commit = (c: Canon, d: WorldDna, n: number) =>
  withProposal(c, expandRegion(d, c, n, P));
const places = (c: Canon, kind: Place["kind"]) =>
  Object.values(c.places).filter((p) => p.kind === kind);

describe("lazy, deterministic expansion", () => {
  it("is reproducible and produces a valid graph", () => {
    const a = expandRegion(dna(), EMPTY_CANON, 0, P);
    expect(expandRegion(dna(), EMPTY_CANON, 0, P)).toEqual(a);
    expect(a.rejected).toEqual([]);
    expect(validateGraph(withProposal(EMPTY_CANON, a), P)).toEqual([]);
    expect(a.places.filter((p) => p.kind === "region")).toHaveLength(1);
    expect(
      a.places.filter((p) => p.kind === "subregion").length,
    ).toBeGreaterThanOrEqual(2);
  });

  it("is idempotent once committed: a second expansion proposes nothing", () => {
    const c = commit(EMPTY_CANON, dna(), 0);
    expect(expandRegion(dna(), c, 0, P)).toEqual({
      places: [],
      links: [],
      rejected: [],
    });
  });

  it("instantiates only the requested region, independent of order", () => {
    const only1 = expandRegion(dna(), EMPTY_CANON, 1, P);
    const after0 = expandRegion(dna(), commit(EMPTY_CANON, dna(), 0), 1, P);
    expect(after0).toEqual(only1);
    const c = commit(commit(EMPTY_CANON, dna(), 0), dna(), 1);
    const c2 = commit(commit(EMPTY_CANON, dna(), 1), dna(), 0);
    expect(c).toEqual(c2);
    expect(places(c, "region")).toHaveLength(2);
  });

  it("keeps every generated graph valid across many seeds", () => {
    for (let i = 0; i < 200; i++) {
      const d = dna(`seed-${i}`);
      const g = commit(commit(EMPTY_CANON, d, 0), d, 1);
      expect(validateGraph(g, P)).toEqual([]);
      for (const p of places(g, "settlement"))
        expect(p.terrain).not.toBe("water");
    }
  });

  it("connects every settlement and landmark of a region by passable routes", () => {
    for (let i = 0; i < 100; i++) {
      const d = dna(`conn-${i}`);
      const g = commit(EMPTY_CANON, d, 0);
      const spots = Object.values(g.places).filter(
        (p) => p.kind === "settlement" || p.kind === "landmark",
      );
      for (const p of spots)
        expect(route(g, spots[0]!.id, p.id)).not.toBeNull();
    }
  });

  it("only ever blocks a non-tree border, and never a traversable route", () => {
    let blocked = 0;
    for (let i = 0; i < 300; i++) {
      const g = commit(EMPTY_CANON, dna(`b-${i}`), 0);
      for (const l of Object.values(g.links)) {
        if (l.mode !== "border" && l.crossing === "blocked")
          throw new Error("blocked route");
        if (l.crossing === "blocked") blocked++;
      }
    }
    expect(blocked).toBeGreaterThan(0); // natural barriers do occur
  });
});

describe("canonical facts always win", () => {
  const base = () => commit(EMPTY_CANON, dna(), 0);

  it("never regenerates or proposes a saved place, even after a generator upgrade", () => {
    const c = base();
    const sub = places(c, "subregion")[0]!;
    const edited: Canon = {
      ...c,
      places: {
        ...c.places,
        [sub.id]: { ...sub, name: "Owner's Vale", terrain: "desert" },
      },
    };
    for (const v of [1, 2]) {
      const p = expandRegion(dna("ember-coast", v), edited, 0, P);
      expect(p.places.map((x) => x.id)).not.toContain(sub.id);
      expect(withProposal(edited, p).places[sub.id]).toEqual({
        ...sub,
        name: "Owner's Vale",
        terrain: "desert",
      });
    }
  });

  it("keeps a saved link untouched and does not duplicate it", () => {
    const c = base();
    const l = Object.values(c.links).find(
      (x) => x.mode === "road" || x.mode === "trail",
    )!;
    const edited: Canon = {
      ...c,
      links: { ...c.links, [l.id]: { ...l, stages: 99 } },
    };
    const p = expandRegion(dna(), edited, 0, P);
    expect(p.links).toEqual([]);
    expect(withProposal(edited, p).links[l.id]!.stages).toBe(99);
  });

  it("refuses to create a route between nodes the owner declared unconnected", () => {
    const c = base();
    const l = Object.values(c.links).find((x) => x.mode !== "border")!;
    const stripped: Canon = {
      places: c.places,
      links: Object.fromEntries(
        Object.entries(c.links).filter(([, x]) => x.id !== l.id),
      ),
      noLink: [pairKey(l.a, l.b)],
    };
    const p = expandRegion(dna(), stripped, 0, P);
    expect(p.links.map((x) => x.id)).not.toContain(l.id);
    expect(p.rejected).toEqual([{ id: l.id, code: "CANON_NO_LINK" }]);
    expect(validateGraph(withProposal(stripped, p), P)).toEqual([]);
  });

  it("rejects, instead of overwriting, a saved place with a different parent or kind", () => {
    const c = base();
    const sub = places(c, "subregion")[0]!;
    const moved: Canon = {
      ...c,
      places: Object.fromEntries(
        Object.entries(c.places).map(([k, v]) => [
          k,
          k === sub.id ? { ...v, parent: "elsewhere" } : v,
        ]),
      ),
      links: {},
    };
    const p = expandRegion(dna(), moved, 0, P);
    expect(p.rejected).toContainEqual({
      id: sub.id,
      code: "CANON_PARENT_MISMATCH",
    });
    expect(p.links.every((x) => x.a !== sub.id && x.b !== sub.id)).toBe(true);
    const wrongKind: Canon = {
      ...c,
      places: { ...c.places, [sub.id]: { ...sub, kind: "landmark" } },
      links: {},
    };
    expect(expandRegion(dna(), wrongKind, 0, P).rejected).toContainEqual({
      id: sub.id,
      code: "CANON_KIND_MISMATCH",
    });
  });

  it("does not expand an id that canon says is not a region", () => {
    const r = seedRegion(dna(), EMPTY_CANON, 0, P);
    const odd: Canon = {
      ...EMPTY_CANON,
      places: {
        [r.id]: { ...r.record, id: r.id, kind: "landmark", parent: null },
      },
    };
    expect(expandRegion(dna(), odd, 0, P)).toEqual({
      places: [],
      links: [],
      rejected: [{ id: r.id, code: "CANON_KIND_MISMATCH" }],
    });
  });
});

describe("queries", () => {
  const P = (
    id: string,
    kind: Place["kind"] = "settlement",
    parent: string | null = "s",
  ): Place => ({ id, kind, name: id, parent, terrain: "plains" });
  const L = (
    a: string,
    b: string,
    stages: number,
    over: Partial<Link> = {},
  ): Link => ({
    id: `${a}${b}`,
    a,
    b,
    mode: "road",
    crossing: "free",
    stages,
    ...over,
  });
  const g = (links: Link[]): Canon => ({
    places: {
      r: P("r", "region", null),
      s: P("s", "subregion", "r"),
      a: P("a"),
      b: P("b"),
      c: P("c"),
      d: P("d"),
    },
    links: Object.fromEntries(links.map((l) => [l.id, l])),
    noLink: [],
  });

  it("finds the cheapest route and reports its stages", () => {
    const r = route(
      g([L("a", "b", 10), L("a", "c", 2), L("b", "c", 3)]),
      "a",
      "b",
    );
    expect(r).toEqual({
      path: ["a", "c", "b"],
      links: ["ac", "bc"],
      stages: 5,
    });
  });

  it("skips blocked crossings and borders, and honours the filter", () => {
    const graph = g([
      L("a", "b", 1, { crossing: "blocked" }),
      L("a", "b", 1, { id: "bd", mode: "border" }),
      L("a", "c", 4),
      L("c", "b", 4),
    ]);
    expect(route(graph, "a", "b")?.stages).toBe(8);
    expect(route(graph, "a", "b", (l) => l.mode !== "road")).toBeNull();
  });

  it("returns null for unreachable or unknown places, and a zero route to itself", () => {
    expect(route(g([L("a", "b", 1)]), "a", "d")).toBeNull();
    expect(route(g([]), "a", "nope")).toBeNull();
    expect(route(g([]), "a", "a")).toEqual({
      path: ["a"],
      links: [],
      stages: 0,
    });
  });

  it("breaks ties deterministically whatever the link order", () => {
    const links = [L("a", "b", 2), L("a", "c", 1), L("c", "b", 1)];
    expect(route(g(links), "a", "b")).toEqual(
      route(g([...links].reverse()), "a", "b"),
    );
  });

  it("reports geographic adjacency separately from travel", () => {
    const graph = g([L("a", "b", 1, { mode: "border", crossing: "pass" })]);
    expect(adjacent(graph, "a")).toEqual(["b"]);
    expect(route(graph, "a", "b")).toBeNull();
  });

  it("finds the containing region", () => {
    expect(regionOf(g([]), "a")).toBe("r");
    expect(regionOf(g([]), "missing")).toBeNull();
  });
});

describe("validateGraph catches inconsistent graphs", () => {
  const ok = withProposal(EMPTY_CANON, expandRegion(dna(), EMPTY_CANON, 0, P));
  const firstRoute = () =>
    Object.values(ok.links).find((l) => l.mode !== "border")!;
  const cases: [string, (c: Canon) => Canon, string][] = [
    [
      "dangling link",
      (c) => ({ ...c, links: { x: { ...firstRoute(), id: "x", b: "ghost" } } }),
      "DANGLING_LINK",
    ],
    [
      "self link",
      (c) => ({
        ...c,
        links: { x: { ...firstRoute(), id: "x", b: firstRoute().a } },
      }),
      "SELF_LINK",
    ],
    [
      "unordered link",
      (c) => ({
        ...c,
        links: {
          x: { ...firstRoute(), id: "x", a: firstRoute().b, b: firstRoute().a },
        },
      }),
      "UNORDERED_LINK",
    ],
    [
      "duplicate pair",
      (c) => ({
        ...c,
        links: { ...c.links, dup: { ...firstRoute(), id: "dup" } },
      }),
      "DUPLICATE_PAIR",
    ],
    [
      "zero stages",
      (c) => ({
        ...c,
        links: {
          ...c.links,
          [firstRoute().id]: { ...firstRoute(), stages: 0 },
        },
      }),
      "BAD_STAGES",
    ],
    [
      "fractional stages",
      (c) => ({
        ...c,
        links: {
          ...c.links,
          [firstRoute().id]: { ...firstRoute(), stages: 1.5 },
        },
      }),
      "BAD_STAGES",
    ],
    [
      "blocked route",
      (c) => ({
        ...c,
        links: {
          ...c.links,
          [firstRoute().id]: { ...firstRoute(), crossing: "blocked" },
        },
      }),
      "BLOCKED_ROUTE",
    ],
    [
      "route across a no-link pair",
      (c) => ({ ...c, noLink: [pairKey(firstRoute().a, firstRoute().b)] }),
      "NO_LINK_VIOLATED",
    ],
    [
      "missing parent",
      (c) => ({
        ...c,
        places: {
          ...c.places,
          z: {
            id: "z",
            kind: "settlement",
            name: "z",
            parent: "gone",
            terrain: "plains",
          },
        },
      }),
      "PARENT_MISSING",
    ],
    [
      "wrong hierarchy",
      (c) => ({
        ...c,
        places: {
          ...c.places,
          z: {
            id: "z",
            kind: "settlement",
            name: "z",
            parent: Object.values(c.places).find((p) => p.kind === "region")!
              .id,
            terrain: "plains",
          },
        },
      }),
      "BAD_HIERARCHY",
    ],
    [
      "settlement in water",
      (c) => ({
        ...c,
        places: {
          ...c.places,
          z: {
            id: "z",
            kind: "settlement",
            name: "z",
            parent: Object.values(c.places).find((p) => p.kind === "subregion")!
              .id,
            terrain: "water",
          },
        },
      }),
      "SETTLEMENT_IN_WATER",
    ],
    [
      "containment cycle",
      (c) => ({
        ...c,
        places: {
          p: {
            id: "p",
            kind: "subregion",
            name: "p",
            parent: "q",
            terrain: "plains",
          },
          q: {
            id: "q",
            kind: "subregion",
            name: "q",
            parent: "p",
            terrain: "plains",
          },
        },
        links: {},
      }),
      "PARENT_CYCLE",
    ],
  ];
  it("starts from a valid graph", () =>
    expect(validateGraph(ok, P)).toEqual([]));
  it.each(cases)("detects a %s", (_n, mutate, code) => {
    expect(validateGraph(mutate(ok), P)).toContain(code);
  });
});

describe("route against an independent oracle", () => {
  it("matches Bellman-Ford costs on 300 random graphs and scales to a 10,000-node grid", () => {
    let seed = 11;
    const next = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    for (let n = 0; n < 300; n++) {
      const size = 3 + Math.floor(next() * 9);
      const ids = Array.from(
        { length: size },
        (_v, i) => `n${String(i).padStart(2, "0")}`,
      );
      const places = Object.fromEntries(
        ids.map((id) => [
          id,
          {
            id,
            kind: "settlement",
            name: id,
            parent: null,
            terrain: "plains",
          } as Place,
        ]),
      );
      const links: Record<string, Link> = {};
      for (let k = 0; k < size * 2; k++) {
        const a = ids[Math.floor(next() * size)]!;
        const b = ids[Math.floor(next() * size)]!;
        if (a === b) continue;
        const [lo, hi] = a < b ? [a, b] : [b, a];
        links[`${lo}${hi}`] = {
          id: `${lo}${hi}`,
          a: lo,
          b: hi,
          mode: "road",
          crossing: next() < 0.2 ? "blocked" : "free",
          stages: 1 + Math.floor(next() * 9),
        };
      }
      const g: Canon = { places, links, noLink: [] };
      const dist: Record<string, number> = { [ids[0]!]: 0 };
      for (let pass = 0; pass < size; pass++)
        for (const l of Object.values(links)) {
          if (l.crossing === "blocked") continue;
          for (const [x, y] of [
            [l.a, l.b],
            [l.b, l.a],
          ] as const)
            if (
              dist[x] !== undefined &&
              dist[x]! + l.stages < (dist[y] ?? Infinity)
            )
              dist[y] = dist[x]! + l.stages;
        }
      for (const id of ids) {
        const r = route(g, ids[0]!, id);
        expect(r?.stages ?? null).toBe(dist[id] ?? null);
        if (r) expect(r.path[0]).toBe(ids[0]);
      }
    }

    const n = 100;
    const name = (x: number, y: number) =>
      `p${String(x).padStart(3, "0")}_${String(y).padStart(3, "0")}`;
    const places: Record<string, Place> = {};
    const links: Record<string, Link> = {};
    for (let x = 0; x < n; x++)
      for (let y = 0; y < n; y++) {
        places[name(x, y)] = {
          id: name(x, y),
          kind: "settlement",
          name: "",
          parent: null,
          terrain: "plains",
        };
        if (x + 1 < n)
          links[`h${x}_${y}`] = {
            id: `h${x}_${y}`,
            a: name(x, y),
            b: name(x + 1, y),
            mode: "road",
            crossing: "free",
            stages: 1 + ((x * y) % 5),
          };
        if (y + 1 < n)
          links[`v${x}_${y}`] = {
            id: `v${x}_${y}`,
            a: name(x, y),
            b: name(x, y + 1),
            mode: "road",
            crossing: "free",
            stages: 1 + ((x + y) % 5),
          };
      }
    const started = Date.now();
    const r = route(
      { places, links, noLink: [] },
      name(0, 0),
      name(n - 1, n - 1),
    );
    expect(r?.stages).toBe(319);
    expect(Date.now() - started).toBeLessThan(1500); // measured ~100 ms; generous for slow machines
  });
});

describe("saved layout survives a generator upgrade", () => {
  it("re-expanding an expanded region under new versions adds no places", () => {
    let changed = 0;
    for (let n = 0; n < 40; n++) {
      const seed = `layout-${n}`;
      const canon = commit(EMPTY_CANON, dna(seed, 1), 0);
      const again = expandRegion(dna(seed, 2), canon, 0, P);
      expect(again.rejected).toEqual([]);
      expect(again.places).toEqual([]);
      if (
        Object.keys(commit(EMPTY_CANON, dna(seed, 2), 0).places).length !==
        Object.keys(canon.places).length
      )
        changed++;
    }
    // the upgrade really would have reshaped some regions had the layout not been kept
    expect(changed).toBeGreaterThan(0);
  });
});

describe("a proposal never repeats an id", () => {
  it("300 seeds: place and link ids are unique within one proposal", () => {
    for (let n = 0; n < 300; n++) {
      const p = expandRegion(dna(`uniq-${n}`), EMPTY_CANON, n % 5, P);
      const ids = [...p.places, ...p.links].map((x) => x.id);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  it("saved places with no saved link between them gain no link on re-expansion", () => {
    for (let n = 0; n < 40; n++) {
      const canon = commit(EMPTY_CANON, dna(`nolink-${n}`, 1), 0);
      const again = expandRegion(dna(`nolink-${n}`, 2), canon, 0, P);
      expect(again.links).toEqual([]);
    }
  });
});
