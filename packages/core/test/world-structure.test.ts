// M17 part 1: the world's structure comes from the pack. Place kinds, route kinds, climates and
// history kinds are the pack's, with the words Bardo used before as the fantasy pack's; a pack
// that names none of them reads exactly as before, and a world made the old way is byte for
// byte what main made.
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { describe, expect, it } from "vitest";
import {
  BUILT_IN_PACKS,
  climateIn,
  DEFAULT_PACK,
  FANTASY_STRUCTURE,
  generateWorld,
  historyRole,
  parseGeography,
  parseHistory,
  placeRole,
  serializeGeography,
  serializeHistory,
  serializeMarkets,
  structureOf,
  validateHistory,
  validatePack,
  type WorldPack,
} from "../src/index.ts";

const {
  places: _p,
  routes: _r,
  climates: _c,
  history: _h,
  ...OLD_PACK
} = DEFAULT_PACK;
const oldPack = OLD_PACK as WorldPack;

const issues = (x: unknown) => {
  const v = validatePack(x);
  return v.ok ? [] : v.issues.map((i) => i.at);
};

describe("the pack's structure", () => {
  it("every built-in pack validates, and a pack without the fields reads as the fantasy pack's", () => {
    for (const p of Object.values(BUILT_IN_PACKS))
      expect(issues(p)).toEqual([]);
    expect(issues(oldPack)).toEqual([]);
    expect(structureOf(oldPack)).toEqual(FANTASY_STRUCTURE);
  });

  it("refuses a level with no kind, a route role with no kind and a kind named border", () => {
    expect(
      issues({ ...oldPack, places: { system: { role: "region" } } }),
    ).toContain("places");
    expect(
      issues({
        ...oldPack,
        routes: { lane: { roles: ["road"], pace: 100, weather: 50 } },
      }),
    ).toContain("routes");
    expect(
      issues({
        ...oldPack,
        routes: {
          ...FANTASY_STRUCTURE.routes,
          border: { roles: ["sea"], pace: 100, weather: 50 },
        },
      }),
    ).toContain("routes.border");
    expect(
      issues({
        ...oldPack,
        places: {
          ...FANTASY_STRUCTURE.places,
          settlement: { role: "landmark" },
        },
      }),
    ).toContain("places.settlement");
    expect(
      issues({
        ...oldPack,
        routes: {
          ...FANTASY_STRUCTURE.routes,
          road: { roles: ["road", "join"], pace: 1000, weather: 50 },
        },
      }),
    ).toContain("routes.road");
  });

  it("names its own climates: terrains and weather tables must use them", () => {
    const climates = { temperate: { chillsTo: "frozen" }, frozen: {} };
    const terrains = {
      ...oldPack.terrains,
      plains: { climate: "temperate", goods: ["grain"] },
    };
    expect(issues({ ...oldPack, climates })).toContain(
      "terrains.forest.climate",
    );
    const all = Object.fromEntries(
      Object.entries(terrains).map(([k, t]) => [
        k,
        { ...t, climate: k === "mountain" ? "frozen" : "temperate" },
      ]),
    );
    const pack = {
      ...oldPack,
      climates,
      terrains: all,
      weather: {
        ...oldPack.weather,
        kinds: { clear: { speed: 100, text: "clear" } },
        tables: { temperate: [["clear", 100]], frozen: [["clear", 100]] },
      },
    } as unknown as WorldPack;
    expect(issues(pack)).toEqual([]);
    expect(climateIn("plains", "winter", pack)).toBe("frozen");
    expect(climateIn("plains", "summer", pack)).toBe("temperate");
    expect(climateIn("plains", "winter", oldPack)).toBe("cold");
  });

  it("checks zones, moons, lands, polities and faiths with caps", () => {
    const t = (zone: unknown) => ({
      ...oldPack,
      terrains: {
        ...oldPack.terrains,
        plains: { ...oldPack.terrains.plains, zone },
      },
    });
    expect(issues(t({ bands: ["tropic"], heights: ["low"] }))).toEqual([]);
    expect(issues(t({ bands: ["equator"] }))).toContain("terrains.plains.zone");
    expect(
      issues({ ...oldPack, moons: { count: [0, 4], names: ["a"] } }),
    ).toContain("moons");
    expect(
      issues({ ...oldPack, moons: { count: [2, 3], names: ["a", "b"] } }),
    ).toContain("moons.names");
    expect(
      issues({
        ...oldPack,
        polities: { ...FANTASY_STRUCTURE.polities, forms: ["Kingdom"] },
      }),
    ).toContain("polities.forms[0]");
    expect(
      issues({
        ...oldPack,
        faiths: { ...FANTASY_STRUCTURE.faiths, festivals: ["Feast of {name}"] },
      }),
    ).toContain("faiths.festivals[0]");
    expect(issues({ ...oldPack, lands: { continent: "x" } })).toContain(
      "lands.island",
    );
  });
});

describe("files read by the pack's kinds", () => {
  const sci = {
    ...DEFAULT_PACK,
    places: {
      system: { role: "region" },
      world: { role: "subregion" },
      station: { role: "settlement" },
      wreck: { role: "landmark" },
    },
    routes: {
      lane: {
        roles: ["local", "road", "river", "pass"],
        pace: 100,
        weather: 0,
      },
      jump: { roles: ["join", "sea"], pace: 50, weather: 0 },
    },
  } as unknown as WorldPack;

  it("a kind word reads as its level, and keeps its word", () => {
    expect(placeRole(sci, "station")).toBe("settlement");
    expect(placeRole(sci, "settlement")).toBe("settlement");
    expect(placeRole(sci, "village")).toBeNull();
    const text = [
      "<!-- bardo:geography v1 -->",
      "## Places",
      "- vega | system | - | plains | Vega",
      "- vega-prime | world | vega | plains | Vega Prime",
      "- port | station | vega-prime | plains | Port",
      "## Routes",
      "- port | vega | jump | free | 4",
    ].join("\n");
    const g = parseGeography(text, sci);
    expect(g.ok).toBe(true);
    if (!g.ok) return;
    expect(g.doc.places.map((p) => [p.kind, p.type])).toEqual([
      ["region", "system"],
      ["subregion", "world"],
      ["settlement", "station"],
    ]);
    expect(serializeGeography(g.doc)).toContain(
      "- port | station | vega-prime",
    );
    expect(parseGeography(text).ok).toBe(false);
  });

  it("an older file's words read under any pack", () => {
    const text = [
      "<!-- bardo:geography v1 -->",
      "## Places",
      "- a | region | - | plains | A",
      "- b | subregion | a | plains | B",
      "- c | settlement | b | plains | C",
      "- d | settlement | b | plains | D",
      "## Routes",
      "- c | d | trail | free | 2",
    ].join("\n");
    const g = parseGeography(text, sci);
    expect(g.ok && g.doc.places.every((p) => p.type === undefined)).toBe(true);
  });

  it("history kinds are the pack's; a dated line keeps its month and day", () => {
    const text = [
      "<!-- bardo:history v1 -->",
      "## Events",
      `- history_${"a".repeat(20)} | founded | 12 | c | - | -`,
      `- history_${"b".repeat(20)} | schism | 40-3-7 | c | faith-x | history_${"a".repeat(20)}`,
    ].join("\n");
    const pack = {
      ...DEFAULT_PACK,
      history: { ...FANTASY_STRUCTURE.history, schism: "faith" },
    } as WorldPack;
    expect(parseHistory(text).ok).toBe(false);
    const h = parseHistory(text, pack);
    expect(h.ok).toBe(true);
    if (!h.ok) return;
    expect(h.doc[1]).toMatchObject({
      kind: "schism",
      year: 40,
      month: 2,
      day: 7,
    });
    expect(historyRole(pack, "schism")).toBe("faith");
    expect(serializeHistory(h.doc)).toContain("| schism | 40-3-7 |");
    expect(validateHistory(new Set(["c"]), h.doc, pack)).toEqual([]);
    expect(
      validateHistory(new Set(["c"]), h.doc, pack, new Set(["faith-y"])).map(
        (i) => i.code,
      ),
    ).toEqual(["BAD_CONFLICT"]);
  });
});

// sha-256 (first 16 hex) of geography, history and markets for 6 regions, as main (dd66dc9) made them
const MAIN_PINS = {
  "default 7f3e9c21": "c32ed68e48a28685",
  "default 0123abcd": "9e7497653c976df4",
  "neutral 7f3e9c21": "618cd719dbc99d4d",
  "neutral 0123abcd": "a06665512977e7d7",
};

describe("a world made the old way", () => {
  it("is byte for byte what main made, for both built-in packs", () => {
    for (const [key, want] of Object.entries(MAIN_PINS)) {
      const [name, seed] = key.split(" ") as [string, string];
      const pack = BUILT_IN_PACKS[name] as WorldPack;
      const g = generateWorld(seed, 6, pack);
      const text =
        serializeGeography({ places: g.places, routes: g.routes }) +
        serializeHistory(g.history) +
        serializeMarkets(g.markets);
      expect(bytesToHex(sha256(utf8ToBytes(text))).slice(0, 16), key).toBe(
        want,
      );
    }
  });
});
