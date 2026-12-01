import type { WorldPack } from "./pack.ts";

/**
 * The world's structure as the pack names it (M17): place kinds, route kinds, climates, history
 * kinds, moons, lands, polities and faiths. Every field is optional in a pack; one that is left
 * out reads as the built-in fantasy pack's, which are the words Bardo used before M17, so an
 * older pack reads exactly as it did.
 */

/** The four levels of the world map; a place kind fills one of them. */
export type PlaceRole = "region" | "subregion" | "settlement" | "landmark";
export const PLACE_ROLES: readonly PlaceRole[] = [
  "region",
  "subregion",
  "settlement",
  "landmark",
];
export interface PlaceKindDef {
  readonly role: PlaceRole;
  /** The terrains it stands on; none means any. */
  readonly terrains?: readonly string[];
}

/** What a route kind is used for when the world is generated. */
export type RouteRole = "local" | "road" | "river" | "pass" | "join" | "sea";
export const ROUTE_ROLES: readonly RouteRole[] = [
  "local",
  "road",
  "river",
  "pass",
  "join",
  "sea",
];
/** A kind of way: its roles, its pace (percent of the exit's minutes) and how much weather slows it (percent). */
export interface RouteKindDef {
  readonly roles: readonly RouteRole[];
  readonly pace: number;
  readonly weather: number;
}

export interface ClimateDef {
  /** The climate it turns to in a chill season. */
  readonly chillsTo?: string;
}

export type HistoryRole =
  | "founded"
  | "disaster"
  | "rebuilt"
  | "conflict"
  | "war"
  | "faith"
  | "migration";
export const HISTORY_ROLES: readonly HistoryRole[] = [
  "founded",
  "disaster",
  "rebuilt",
  "conflict",
  "war",
  "faith",
  "migration",
];

export type LatitudeBand = "polar" | "temperate" | "tropic";
export const BANDS: readonly LatitudeBand[] = ["polar", "temperate", "tropic"];
export type Height = "coast" | "low" | "mid" | "high";
export const HEIGHTS: readonly Height[] = ["coast", "low", "mid", "high"];
/** Where a terrain lies in the biome model: the bands and heights it fits (none: any). */
export interface TerrainZone {
  readonly bands?: readonly LatitudeBand[];
  readonly heights?: readonly Height[];
}

export interface MoonsDef {
  /** The fewest and most moons a world has, 0 to 3. */
  readonly count: readonly [number, number];
  readonly names: readonly string[];
}

export interface LandsDef {
  readonly continent: string;
  readonly island: string;
  readonly sea: string;
  /** How a sea is named: each holds {name}. */
  readonly seaForms: readonly string[];
}

export interface PolitiesDef {
  readonly word: string;
  /** A ruler's title for each form, in the same order ("King" for "Kingdom of {name}"). */
  readonly titles: readonly string[];
  /** How a polity is named: each holds {name}. */
  readonly forms: readonly string[];
}

export interface FaithsDef {
  readonly word: string;
  /** What its clergy are called. */
  readonly clergy: string;
  /** How a faith is named: each holds {god}. */
  readonly forms: readonly string[];
  /** A deity's epithets ("the Lantern-Bearer"): a deity is a generated name with one. */
  readonly deities: readonly string[];
  /** Principles a faith may follow instead of a deity. */
  readonly principles: readonly string[];
  readonly tenets: readonly string[];
  /** How its festival is named: each holds {god}. */
  readonly festivals: readonly string[];
}

export interface Structure {
  readonly places: Readonly<Record<string, PlaceKindDef>>;
  readonly routes: Readonly<Record<string, RouteKindDef>>;
  readonly climates: Readonly<Record<string, ClimateDef>>;
  readonly history: Readonly<Record<string, HistoryRole>>;
  readonly moons: MoonsDef;
  readonly lands: LandsDef;
  readonly polities: PolitiesDef;
  readonly faiths: FaithsDef;
}

export const FANTASY_STRUCTURE: Structure = {
  places: {
    region: { role: "region" },
    subregion: { role: "subregion" },
    settlement: { role: "settlement" },
    landmark: { role: "landmark" },
  },
  routes: {
    road: { roles: ["road", "join"], pace: 100, weather: 50 },
    trail: { roles: ["local", "pass"], pace: 125, weather: 100 },
    river: { roles: ["river"], pace: 80, weather: 150 },
    sea: { roles: ["sea"], pace: 60, weather: 200 },
  },
  climates: { mild: { chillsTo: "cold" }, hot: {}, cold: {} },
  history: {
    founded: "founded",
    disaster: "disaster",
    rebuilt: "rebuilt",
    conflict: "conflict",
    war: "war",
    faith: "faith",
    migration: "migration",
  },
  moons: {
    count: [1, 3],
    names: ["the Silver Moon", "the Red Moon", "the Wanderer"],
  },
  lands: {
    continent: "continent",
    island: "island",
    sea: "sea",
    seaForms: ["the {name} Sea", "the Sea of {name}", "the {name} Strait"],
  },
  polities: {
    word: "kingdom",
    titles: ["King", "Duke", "Margrave", "Prince"],
    forms: [
      "Kingdom of {name}",
      "Duchy of {name}",
      "the {name} March",
      "Principality of {name}",
    ],
  },
  faiths: {
    word: "faith",
    clergy: "priest",
    forms: ["the Church of {god}", "the Way of {god}", "the Covenant of {god}"],
    deities: [
      "the Lantern-Bearer",
      "the Sower",
      "the Grey Judge",
      "the Weaver",
      "the Tide Mother",
      "the Hearth Keeper",
    ],
    principles: [
      "the Open Hand",
      "the Long Patience",
      "the Quiet Flame",
      "the Turning Year",
    ],
    tenets: [
      "mercy",
      "honest weight",
      "the hearth",
      "silence at dusk",
      "the stranger's due",
      "a debt repaid",
      "the first furrow",
      "clean water",
      "kept oaths",
      "the dead remembered",
    ],
    festivals: ["Feast of {god}", "{god}'s Day", "the Vigil of {god}"],
  },
};

/** The pack's structure, each part the fantasy default where the pack leaves it out. */
export const structureOf = (p: WorldPack): Structure => ({
  places: p.places ?? FANTASY_STRUCTURE.places,
  routes: p.routes ?? FANTASY_STRUCTURE.routes,
  climates: p.climates ?? FANTASY_STRUCTURE.climates,
  history: p.history ?? FANTASY_STRUCTURE.history,
  moons: p.moons ?? FANTASY_STRUCTURE.moons,
  lands: p.lands ?? FANTASY_STRUCTURE.lands,
  polities: p.polities ?? FANTASY_STRUCTURE.polities,
  faiths: p.faiths ?? FANTASY_STRUCTURE.faiths,
});

const LEGACY_ROUTE_KINDS = ["road", "trail", "river"];

/** The role a place kind word fills: the pack's, else the word itself when it names a level (an older file). */
export function placeRole(p: WorldPack, word: string): PlaceRole | null {
  const def = Object.hasOwn(structureOf(p).places, word)
    ? structureOf(p).places[word]
    : undefined;
  if (def) return def.role;
  return (PLACE_ROLES as readonly string[]).includes(word)
    ? (word as PlaceRole)
    : null;
}

/** Whether a route's mode is one the pack knows (or a kind every older world used). */
export const isRouteKind = (p: WorldPack, mode: string) =>
  mode === "border" ||
  Object.hasOwn(structureOf(p).routes, mode) ||
  LEGACY_ROUTE_KINDS.includes(mode);

/** The role a history kind word fills; the four kinds of every older world read as themselves. */
export function historyRole(p: WorldPack, word: string): HistoryRole | null {
  const h = structureOf(p).history;
  if (Object.hasOwn(h, word)) return h[word] ?? null;
  return ["founded", "disaster", "rebuilt", "conflict"].includes(word)
    ? (word as HistoryRole)
    : null;
}

/** The first kind (in the pack's order) that fills a history role. */
export const historyKind = (p: WorldPack, role: HistoryRole): string =>
  Object.entries(structureOf(p).history).find(([, r]) => r === role)?.[0] ??
  role;

/** The kinds that fill a route role, in the pack's order. */
export const routeKinds = (p: WorldPack, role: RouteRole): string[] =>
  Object.entries(structureOf(p).routes)
    .filter(([, d]) => d.roles.includes(role))
    .map(([k]) => k);

/** The place kinds of a level that may stand on a terrain, in the pack's order. */
export const placeKinds = (
  p: WorldPack,
  role: PlaceRole,
  terrain: string,
): string[] =>
  Object.entries(structureOf(p).places)
    .filter(
      ([, d]) =>
        d.role === role &&
        (d.terrains === undefined || d.terrains.includes(terrain)),
    )
    .map(([k]) => k);

export const climateNames = (p: WorldPack) =>
  Object.keys(structureOf(p).climates);
