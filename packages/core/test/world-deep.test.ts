// M17 parts 2 to 4: a deep world. Same seed and pack, same world byte for byte; the region graph
// stays connected and is not a chain; a world grown keeps what it had; polities, faiths and
// peoples are linked to regions; history is dated on the calendar and holds together.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  BUILT_IN_PACKS,
  chokepoints,
  conditionsFit,
  DEFAULT_PACK,
  dateFacts,
  faithsAt,
  festivalsOfYear,
  generateCalendar,
  generateDeepWorld,
  keepWorldWords,
  NO_CONDITIONS,
  parseAtlas,
  parseCalendar,
  parseGeography,
  parseHistory,
  realmIds,
  serializeAtlas,
  serializeCalendar,
  serializeGeography,
  serializeHistory,
  serializeMarkets,
  situationAt,
  structureOf,
  travelLeg,
  validateHistory,
  validatePack,
  type WorldPack,
} from "../src/index.ts";

const calendarOf = (seed: string) => {
  const c = generateCalendar(seed, 24, DEFAULT_PACK, 2);
  if (!c.ok) throw new Error("no calendar");
  return c.calendar;
};
const world = (seed: string, n: number) =>
  generateDeepWorld(seed, n, DEFAULT_PACK, calendarOf(seed));
const bytes = (w: ReturnType<typeof world>) =>
  serializeGeography({ places: w.places, routes: w.routes }) +
  serializeHistory(w.history) +
  serializeMarkets(w.markets) +
  serializeAtlas(w.atlas);
const seedArb = fc.stringMatching(/^[0-9a-f]{8,16}$/);

/** The regions' graph: borders and the region links of roads and sea routes between first settlements. */
function regionGraph(w: ReturnType<typeof world>) {
  const regionOf = new Map<string, string>();
  const byId = new Map(w.places.map((p) => [p.id, p]));
  for (const p of w.places) {
    let c = p;
    while (c.parent !== null) c = byId.get(c.parent) ?? c;
    regionOf.set(p.id, c.id);
  }
  const edges = new Set<string>();
  for (const r of w.routes) {
    const a = regionOf.get(r.a);
    const b = regionOf.get(r.b);
    if (a && b && a !== b) edges.add(a < b ? `${a}|${b}` : `${b}|${a}`);
  }
  return { regions: w.regions.map((r) => r.id), edges: [...edges] };
}

describe("a deep world", () => {
  it("is the same world for the same seed and pack, byte for byte", () => {
    fc.assert(
      fc.property(seedArb, fc.integer({ min: 1, max: 12 }), (seed, n) => {
        expect(bytes(world(seed, n))).toBe(bytes(world(seed, n)));
      }),
      { numRuns: 15 },
    );
  });

  it("keeps a connected region graph, and grows without changing what it had", () => {
    fc.assert(
      fc.property(seedArb, fc.integer({ min: 2, max: 16 }), (seed, n) => {
        const w = world(seed, n);
        const { regions, edges } = regionGraph(w);
        const seen = new Set([regions[0]]);
        for (let grew = true; grew; ) {
          grew = false;
          for (const e of edges) {
            const [a, b] = e.split("|") as [string, string];
            if (seen.has(a) !== seen.has(b)) {
              seen.add(a);
              seen.add(b);
              grew = true;
            }
          }
        }
        expect(seen.size).toBe(regions.length);
        const less = world(seed, n - 1);
        const keys = new Set(w.places.map((p) => JSON.stringify(p)));
        for (const p of less.places)
          expect(keys.has(JSON.stringify(p))).toBe(true);
        expect(w.atlas.regions.slice(0, n - 1)).toEqual(less.atlas.regions);
      }),
      { numRuns: 15 },
    );
  });

  it("is not a chain: some seed's world has a region with three neighbours, a sea route and an island", () => {
    const ws = ["0a1b2c3d", "7f3e9c21", "deadbeef", "12345678", "cafef00d"].map(
      (s) => world(s, 16),
    );
    expect(
      ws.some((w) => {
        const { edges } = regionGraph(w);
        const deg = new Map<string, number>();
        for (const e of edges)
          for (const r of e.split("|")) deg.set(r, (deg.get(r) ?? 0) + 1);
        return [...deg.values()].some((d) => d >= 3);
      }),
    ).toBe(true);
    expect(ws.some((w) => w.routes.some((r) => r.mode === "sea"))).toBe(true);
    expect(ws.some((w) => w.atlas.lands.some((l) => l.kind === "island"))).toBe(
      true,
    );
  });

  it("links polities, faiths and peoples to regions, and its history holds together", () => {
    fc.assert(
      fc.property(seedArb, fc.integer({ min: 1, max: 14 }), (seed, n) => {
        const w = world(seed, n);
        const a = w.atlas;
        const parsed = parseAtlas(serializeAtlas(a));
        expect(parsed.ok).toBe(true);
        const settlements = new Set(
          w.places.filter((p) => p.kind === "settlement").map((p) => p.id),
        );
        for (const p of a.polities) expect(settlements.has(p.seat)).toBe(true);
        for (const r of a.regions) expect(r.people).not.toBeNull();
        for (const f of a.faiths) {
          expect(f.tenets).toHaveLength(3);
          expect(f.holy.length).toBeGreaterThan(0);
          expect(f.festival).not.toBeNull();
        }
        expect(a.polities.every((p) => p.faith !== null)).toBe(true);
        expect(
          validateHistory(settlements, w.history, DEFAULT_PACK, realmIds(a)),
        ).toEqual([]);
        for (const e of w.history) {
          expect(e.month).toBeDefined();
          expect(e.year).toBeLessThan(calendarOf(seed).start.year);
        }
      }),
      { numRuns: 15 },
    );
  });

  it("history has wars, faiths and migrations across seeds", () => {
    const kinds = new Set(
      ["0a1b2c3d", "7f3e9c21", "deadbeef", "12345678", "cafef00d"].flatMap(
        (s) => world(s, 16).history.map((e) => e.kind),
      ),
    );
    for (const k of ["founded", "war", "faith", "migration"])
      expect(kinds).toContain(k);
  });
});

describe("a deep world's calendar", () => {
  it("names its eras and 1 to 3 moons, and reads back", () => {
    for (const seed of ["0a1b2c3d", "7f3e9c21", "deadbeef"]) {
      const c = calendarOf(seed);
      expect(c.moons?.length).toBeGreaterThanOrEqual(1);
      expect(c.moons?.length).toBeLessThanOrEqual(3);
      expect(c.eras?.at(-1)?.until).toBeNull();
      const back = parseCalendar(serializeCalendar(c));
      expect(back.ok && back.calendar).toEqual(c);
    }
    const old = generateCalendar("0a1b2c3d", 24, DEFAULT_PACK);
    expect(old.ok && old.calendar.moons).toBeUndefined();
  });
});

describe("the starfaring pack", () => {
  const sf = BUILT_IN_PACKS.starfaring as WorldPack;
  const sfWorld = (seed: string, n: number) => {
    const c = generateCalendar(seed, 24, sf, 2);
    if (!c.ok) throw new Error("calendar");
    return { w: generateDeepWorld(seed, n, sf, c.calendar), c: c.calendar };
  };

  it("makes systems, worlds and belts, stations, and burns, lanes and jumps", () => {
    const { w, c } = sfWorld("7f3e9c21", 8);
    const types = new Set(w.places.map((p) => p.type ?? p.kind));
    expect(
      [...types].every((t) =>
        ["system", "world", "belt", "station", "wreck", "beacon"].includes(t),
      ),
    ).toBe(true);
    expect(types).toContain("system");
    expect(types).toContain("station");
    const modes = new Set(w.routes.map((r) => r.mode));
    expect(
      [...modes].every((m) => ["border", "burn", "lane", "jump"].includes(m)),
    ).toBe(true);
    expect(modes).toContain("jump");
    expect(c.moons).toEqual([]);
    const text = serializeGeography({ places: w.places, routes: w.routes });
    expect(parseGeography(text, sf).ok).toBe(true);
    const kinds = new Set(w.history.map((e) => e.kind));
    for (const k of kinds) expect(Object.keys(sf.history ?? {})).toContain(k);
    expect(parseHistory(serializeHistory(w.history), sf).ok).toBe(true);
    const atlasText = serializeAtlas(w.atlas).toLowerCase();
    for (const word of ["kingdom", "church", "priest", "king"])
      expect(atlasText).not.toMatch(new RegExp(`\\b${word}\\b`));
  });

  it("a pack chosen after a starfaring seed keeps the kinds the world uses", () => {
    const { w } = sfWorld("7f3e9c21", 4);
    const kept = keepWorldWords(DEFAULT_PACK, sf, {
      goods: w.markets.flatMap((m) => [...m.produces, ...m.needs]),
      terrains: w.places.map((p) => p.terrain),
      places: w.places.flatMap((p) => p.type ?? []),
      routes: w.routes.map((r) => r.mode),
      history: w.history.map((e) => e.kind),
    });
    expect(kept.ok).toBe(true);
    if (!kept.ok) return;
    expect(kept.kept.kinds).toEqual(
      expect.arrayContaining(["system", "station", "jump"]),
    );
    expect(
      parseGeography(
        serializeGeography({ places: w.places, routes: w.routes }),
        kept.pack,
      ).ok,
    ).toBe(true);
  });
});

describe("faith feasts and chokepoints", () => {
  it("a faith's feast joins the year's festivals on its date, in order; a date the calendar lacks is left out", () => {
    const c = calendarOf("0a1b2c3d");
    const plain = festivalsOfYear(c, "0a1b2c3d", 3, DEFAULT_PACK);
    const holy = [
      { name: "Feast of Test", month: 1, day: 2, days: 2 },
      { name: "Feast of Nowhere", month: 40, day: 1, days: 1 },
    ];
    const all = festivalsOfYear(c, "0a1b2c3d", 3, DEFAULT_PACK, holy);
    expect(all).toHaveLength(plain.length + 1);
    const feast = all.find((f) => f.name === "Feast of Test");
    expect(feast?.firstDayOfYear).toBe((c.months[0]?.days ?? 0) + 1);
    expect(all.map((f) => f.firstDayOfYear)).toEqual(
      [...all.map((f) => f.firstDayOfYear)].sort((a, b) => a - b),
    );
  });

  it("chokepoints are the links whose loss splits the regions", () => {
    expect(
      chokepoints(
        ["a", "b", "c", "d", "e"],
        [
          ["a", "b"],
          ["b", "c"],
          ["c", "a"],
          ["c", "d"],
          ["d", "e"],
        ],
      ),
    ).toEqual([
      ["c", "d"],
      ["d", "e"],
    ]);
  });
});

describe("a leg's time reads the pack's kinds of way (with exploration)", () => {
  it("a jump takes the starfaring pack's pace; travel tuning still wins; an unknown kind is none", () => {
    const routes = structureOf(BUILT_IN_PACKS.starfaring as WorldPack).routes;
    const leg = (kind: string, tuning?: object) =>
      travelLeg({
        exit: { minutes: 100, kind },
        weather: null,
        explores: true,
        routes,
        ...(tuning ? { tuning } : {}),
      }).minutes;
    expect(leg("jump")).toBe(40);
    expect(leg("lane")).toBe(80);
    expect(leg("jump", { kinds: { jump: { pace: 200, weather: 0 } } })).toBe(
      200,
    );
    expect(leg("wormhole")).toBe(100);
  });
});

describe("encounter tables in a starfaring world", () => {
  it("a station reads as place station and as its level, and its terrain is the pack's", () => {
    const sf = BUILT_IN_PACKS.starfaring as WorldPack;
    const c = generateCalendar("5eed5eed", 24, sf, 2);
    if (!c.ok) throw new Error("calendar");
    const w = generateDeepWorld("5eed5eed", 3, sf, c.calendar);
    const station = w.places.find((p) => p.type === "station");
    if (!station) throw new Error("no station");
    const s = situationAt(station.id, 0, {
      files: { tables: [] } as never,
      world: {
        seed: "5eed5eed",
        pack: sf,
        calendar: c.calendar,
        geography: { places: w.places, routes: w.routes },
        markets: w.markets,
        history: w.history,
        atlas: w.atlas,
        minutesPerStage: 60,
      },
      entities: new Map(),
      calendar: c.calendar,
    });
    expect(s.place).toBe("station");
    expect(s.terrain).toBe(station.terrain);
    const fit = (place: string[]) =>
      conditionsFit({ ...NO_CONDITIONS, place }, s);
    expect(fit(["station"])).toBe(true);
    expect(fit(["settlement"])).toBe(true);
    expect(fit(["landmark", "wreck"])).toBe(false);
    expect(
      conditionsFit({ ...NO_CONDITIONS, terrain: [station.terrain] }, s),
    ).toBe(true);
  });
});

describe("kinds of way are the pack's everywhere (review m17 P2-2)", () => {
  it("travel tuning takes the pack's route kinds, and refuses a word its routes lack", () => {
    const sf = BUILT_IN_PACKS.starfaring as WorldPack;
    const ok = validatePack({
      ...sf,
      travel: {
        kinds: {
          jump: { pace: 50, weather: 0 },
          none: { pace: 100, weather: 0 },
        },
      },
    });
    expect(ok.ok).toBe(true);
    const road = validatePack({
      ...sf,
      travel: { kinds: { road: { pace: 50, weather: 0 } } },
    });
    expect(road.ok ? [] : road.issues.map((i) => i.at)).toEqual([
      "travel.kinds.road",
    ]);
  });

  it("an exit kind that is a prototype key travels as no kind, whatever the tuning", () => {
    for (const kind of [
      "constructor",
      "toString",
      "__proto__",
      "hasOwnProperty",
    ]) {
      const t = travelLeg({
        exit: { minutes: 100, kind },
        weather: null,
        explores: true,
        tuning: { kinds: { road: { pace: 50, weather: 0 } } },
        routes: structureOf(DEFAULT_PACK).routes,
      });
      expect(t.minutes, kind).toBe(100);
    }
  });
});

describe("a feast shows only where its faith is practised (review m17 P2-3)", () => {
  const seed = "0a1b2c3d";
  const cal = calendarOf(seed);
  const g = world(seed, 12);
  const w = {
    seed,
    pack: DEFAULT_PACK,
    calendar: cal,
    geography: { places: g.places, routes: g.routes },
    markets: g.markets,
    history: g.history,
    atlas: g.atlas,
    minutesPerStage: 60,
  };
  const feasts = new Set(
    g.atlas.faiths.flatMap((f) => (f.festival ? [f.festival.name] : [])),
  );
  const named = (faiths: ReadonlySet<string> | null) => {
    const seen = new Set<string>();
    for (let day = 0; day < 400; day++) {
      const d = dateFacts(w, day * 1440, faiths);
      for (const n of [d.festival, d.nextFestival?.name])
        if (n && feasts.has(n)) seen.add(n);
    }
    return seen;
  };

  it("a place outside the atlas reads no feast all year; the GM reads every one", () => {
    expect(named(faithsAt(w, ["lantern-inn"]))).toEqual(new Set());
    expect(named(null)).toEqual(feasts);
  });

  it("a holy place reads its faith's feast, and only the faiths practised there", () => {
    const f = g.atlas.faiths[0];
    const holy = f?.holy[0];
    if (!f || !holy || !f.festival) throw new Error("no faith");
    const here = faithsAt(w, [holy]);
    expect(here.has(f.id)).toBe(true);
    const allowed = new Set(
      g.atlas.faiths
        .filter((x) => here.has(x.id))
        .flatMap((x) => (x.festival ? [x.festival.name] : [])),
    );
    const seen = named(here);
    expect(seen.has(f.festival.name)).toBe(true);
    for (const n of seen) expect(allowed.has(n)).toBe(true);
    // a holy place the party has been to counts, wherever it stands now
    expect(faithsAt(w, ["lantern-inn"], [holy]).has(f.id)).toBe(true);
  });
});

describe("route kinds never read as exit marks (review m17 fixes-1 P3-3)", () => {
  it("refuses a route kind named none, hidden or a crossing", () => {
    for (const k of ["none", "hidden", "ford", "bridge", "ferry", "pass"]) {
      const v = validatePack({
        ...DEFAULT_PACK,
        routes: {
          ...structureOf(DEFAULT_PACK).routes,
          [k]: { roles: ["sea"], pace: 60, weather: 0 },
        },
      });
      expect(v.ok ? [] : v.issues.map((i) => i.at), k).toContain(`routes.${k}`);
    }
  });
});
