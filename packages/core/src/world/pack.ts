import { isValidId } from "../campaign/path.ts";
import {
  type Currency,
  DEFAULT_CURRENCY,
  validateCurrencies,
} from "../economy/currency.ts";
import { MAX_ENCOUNTER_CHANCE } from "../encounters/conditions.ts";
import { isMember, isRecord } from "../guards.ts";
import { type PackSimulation, simulationIssues } from "../sim/tuning.ts";
import { hasControl, utf8Length } from "../text.ts";
import { NAME_PLACEHOLDERS, type People } from "./naming.ts";
import {
  BANDS,
  type ClimateDef,
  FANTASY_STRUCTURE,
  type FaithsDef,
  HEIGHTS,
  HISTORY_ROLES,
  type HistoryRole,
  type LandsDef,
  type MoonsDef,
  PLACE_ROLES,
  type PlaceKindDef,
  type PolitiesDef,
  ROUTE_ROLES,
  type RouteKindDef,
  structureOf,
  type TerrainZone,
} from "./structure.ts";

/** A climate's name: mild, hot or cold unless the pack names its own (`climates`). */
export type Climate = string;
const DEFAULT_CLIMATES: readonly string[] = ["mild", "hot", "cold"];

/** How a border into this terrain is crossed: water by ferry, mountains by a pass, marsh by a ford. */
export type TerrainCrossing = "ferry" | "pass" | "ford";
const TERRAIN_CROSSINGS: readonly TerrainCrossing[] = ["ferry", "pass", "ford"];

export interface TerrainDef {
  readonly climate: Climate;
  readonly goods: readonly string[];
  readonly crossing?: TerrainCrossing;
  readonly settleAs?: string;
  /** Where it lies in the biome model (world/atlas.ts); none: anywhere. */
  readonly zone?: TerrainZone;
}

export interface WeatherKind {
  readonly speed: number;
  readonly text: string;
  readonly climate?: Climate;
}

export interface WorldPack {
  readonly bardo: 1;
  readonly name: string;
  readonly names: {
    readonly onsets: readonly string[];
    readonly vowels: readonly string[];
    readonly codas: readonly string[];
    readonly endings: readonly string[];
    readonly stems: readonly string[];
    readonly suffixes: {
      readonly region: string;
      readonly subregion: string;
      readonly settlement: string;
      readonly landmark: string;
    };
  };
  /** The peoples `bardo name` names from (ADR 0001); a pack without them uses `names`. */
  readonly peoples?: Readonly<Record<string, People>>;
  /** The name of a tongue every people speaks besides its own, such as "Common" (languages module). */
  readonly common?: string;
  readonly terrains: Readonly<Record<string, TerrainDef>>;
  readonly regionTerrains: readonly string[];
  readonly subregionTerrains: readonly string[];
  readonly goods: readonly { readonly name: string; readonly price: number }[];
  readonly madeGoods: readonly string[];
  readonly festivalGoods: readonly string[];
  readonly weather: {
    readonly kinds: Readonly<Record<string, WeatherKind>>;
    readonly tables: Readonly<
      Record<Climate, readonly (readonly [string, number])[]>
    >;
    readonly chillSeasons: readonly string[];
  };
  readonly festivals: readonly string[];
  readonly eras: readonly {
    readonly name: string;
    readonly until: number | null;
  }[];
  readonly moon: readonly string[];
  readonly signs: {
    readonly shortage: string;
    readonly glut: string;
    readonly caravan: string;
    readonly other: string;
  };
  readonly calendar: {
    readonly months: readonly string[];
    readonly weekdays: readonly string[];
    readonly seasons: readonly (readonly string[])[];
  };
  /** The world's structure (world/structure.ts); each left out reads as the fantasy pack's. */
  readonly places?: Readonly<Record<string, PlaceKindDef>>;
  readonly routes?: Readonly<Record<string, RouteKindDef>>;
  readonly climates?: Readonly<Record<string, ClimateDef>>;
  readonly history?: Readonly<Record<string, HistoryRole>>;
  readonly moons?: MoonsDef;
  readonly lands?: LandsDef;
  readonly polities?: PolitiesDef;
  readonly faiths?: FaithsDef;
  /**
   * The world's money (the economy module), the base first. A pack without it (an older one) has
   * one currency, DEFAULT_CURRENCY.
   */
  readonly currencies?: readonly Currency[];
  /** The currency each region of the seeded world uses, by region id; the base where none is named. */
  readonly regionCurrencies?: Readonly<Record<string, string>>;
  /** How the kind of way and the weather change a leg's time (travel/leg.ts); defaults when absent. */
  readonly travel?: TravelTuning;
  /**
   * The encounter checks (module encounters): the chance at each check, hours between checks as
   * time passes, and a chance per region. A pack without it uses Bardo's defaults.
   */
  readonly encounters?: PackEncounters;
  /** The simulation's weights and caps (module simulation, sim/tuning.ts); defaults when absent. */
  readonly simulation?: PackSimulation;
}

export interface PackEncounters {
  readonly chance?: number;
  readonly hours?: number;
  readonly regions?: Readonly<Record<string, number>>;
}

/** The exploration module's travel factors: each part optional, the rest from TRAVEL_DEFAULTS. */
export interface TravelTuning {
  /** Per kind of way (and `none`, an exit that names none): its pace and how much weather slows it, in percent. */
  readonly kinds?: Readonly<
    Partial<Record<string, { readonly pace: number; readonly weather: number }>>
  >;
  /** The minutes each crossing adds to a leg. */
  readonly crossings?: Readonly<
    Partial<Record<"ford" | "bridge" | "ferry" | "pass", number>>
  >;
  /** No leg takes less than this percent of its minutes, or more than `slowest`. */
  readonly fastest?: number;
  readonly slowest?: number;
}

export const PACK_PATH = "rules/world/pack.json";
export const PACK_VERSION = 1;
export const MAX_PACK_FILE_BYTES = 32 * 1024;

/** One schema error: where it is in the pack, and what is wrong (never the value itself). */
export interface PackIssue {
  readonly at: string;
  readonly message: string;
}

export type PackParse =
  | { readonly ok: true; readonly pack: WorldPack }
  | { readonly ok: false; readonly issues: readonly PackIssue[] };

const isObj = isRecord;
const KEY = /^[a-z][a-z0-9-]{0,23}$/;
const word = (x: unknown, min: number, max: number): x is string =>
  typeof x === "string" &&
  x.length >= min &&
  x.length <= max &&
  x === x.trim() &&
  x === x.normalize("NFC") &&
  !hasControl(x) &&
  !/[|,]|<!--|-->/.test(x);
const sentence = (x: unknown, min: number, max: number): x is string =>
  typeof x === "string" &&
  x.length >= min &&
  x.length <= max &&
  x === x.trim() &&
  x === x.normalize("NFC") &&
  !hasControl(x) &&
  !/[|]|<!--|-->/.test(x);
const syllable = (x: unknown, min: number): x is string =>
  typeof x === "string" &&
  x.length >= min &&
  x.length <= 8 &&
  /^[\p{L}'-]*$/u.test(x) &&
  x === x.normalize("NFC");
const int = (x: unknown, lo: number, hi: number): x is number =>
  typeof x === "number" && Number.isSafeInteger(x) && x >= lo && x <= hi;

/** Validates a parsed pack.json; every issue is reported, in order. */
export function validatePack(raw: unknown): PackParse {
  const issues: PackIssue[] = [];
  const bad = (at: string, message: string) => issues.push({ at, message });
  if (!isObj(raw))
    return {
      ok: false,
      issues: [{ at: "", message: "must be one JSON object" }],
    };
  const KNOWN = [
    "bardo",
    "name",
    "names",
    "peoples",
    "common",
    "terrains",
    "regionTerrains",
    "subregionTerrains",
    "goods",
    "madeGoods",
    "festivalGoods",
    "weather",
    "festivals",
    "eras",
    "moon",
    "signs",
    "calendar",
    "places",
    "routes",
    "climates",
    "history",
    "moons",
    "lands",
    "polities",
    "faiths",
    "currencies",
    "regionCurrencies",
    "travel",
    "encounters",
    "simulation",
  ];
  for (const k of Object.keys(raw))
    if (!KNOWN.includes(k)) bad(k, "is not a pack field");
  if (raw.bardo !== PACK_VERSION) bad("bardo", `must be ${PACK_VERSION}`);
  if (!word(raw.name, 1, 40)) bad("name", "must be one short line");

  const list = (
    at: string,
    x: unknown,
    min: number,
    max: number,
    each: (v: unknown) => boolean,
    what: string,
    repeats = false,
  ): readonly string[] => {
    if (!Array.isArray(x) || x.length < min || x.length > max) {
      bad(at, `must be a list of ${min} to ${max} ${what}`);
      return [];
    }
    x.forEach((v, i) => {
      if (!each(v)) bad(`${at}[${i}]`, `must be ${what.replace(/s$/, "")}`);
    });
    if (!repeats && new Set(x).size !== x.length)
      bad(at, "holds the same entry twice");
    return x.filter(each).filter((v) => typeof v === "string");
  };

  const names = isObj(raw.names) ? raw.names : null;
  if (!names) bad("names", "must be an object");
  else {
    list(
      "names.onsets",
      names.onsets,
      1,
      64,
      (v) => syllable(v, 0),
      "letter groups of up to 8 letters (one may be empty)",
      true,
    );
    list(
      "names.vowels",
      names.vowels,
      1,
      64,
      (v) => syllable(v, 1),
      "letter groups of 1 to 8 letters",
      true,
    );
    list(
      "names.codas",
      names.codas,
      1,
      64,
      (v) => syllable(v, 0),
      "letter groups of up to 8 letters (one may be empty)",
      true,
    );
    list(
      "names.endings",
      names.endings,
      1,
      64,
      (v) => syllable(v, 1),
      "letter groups of 1 to 8 letters",
      true,
    );
    list(
      "names.stems",
      names.stems,
      1,
      64,
      (v) => word(v, 1, 20),
      "words of up to 20 characters",
    );
    const s = names.suffixes;
    if (!isObj(s)) bad("names.suffixes", "must be an object");
    else
      for (const k of ["region", "subregion", "settlement", "landmark"])
        if (
          !(typeof s[k] === "string" && (s[k] === "" || /^ ?\S/.test(s[k]))) ||
          !(s[k] === "" || word(s[k].trim(), 1, 20))
        )
          bad(
            `names.suffixes.${k}`,
            "must be a short word (it may start with a space)",
          );
  }

  const currencyIds =
    raw.currencies === undefined
      ? [DEFAULT_CURRENCY.id]
      : validateCurrencies(raw.currencies, bad);
  if (raw.regionCurrencies !== undefined) {
    const rc = raw.regionCurrencies;
    if (!isObj(rc) || Object.keys(rc).length > 400)
      bad("regionCurrencies", "must map up to 400 region ids to currency ids");
    else
      for (const [k, v] of Object.entries(rc))
        if (
          !/^[a-z][a-z0-9_-]{0,63}$/.test(k) ||
          typeof v !== "string" ||
          !currencyIds.includes(v)
        )
          bad(
            `regionCurrencies.${k}`,
            "must map a region id to a currency named in currencies",
          );
  }
  if (raw.peoples !== undefined) validatePeoples(raw.peoples, bad, list);
  if (isObj(raw.peoples))
    for (const [id, p] of Object.entries(raw.peoples))
      if (
        isObj(p) &&
        p.currency !== undefined &&
        (typeof p.currency !== "string" || !currencyIds.includes(p.currency))
      )
        bad(`peoples.${id}.currency`, "must be a currency named in currencies");
  if (raw.common !== undefined) {
    if (!word(raw.common, 1, 40)) bad("common", "must be one short line");
    if (isObj(raw.peoples) && Object.hasOwn(raw.peoples, "common"))
      bad(
        "peoples.common",
        "is the common tongue's id: name the people otherwise",
      );
  }

  const goodNames: string[] = [];
  if (
    !Array.isArray(raw.goods) ||
    raw.goods.length < 1 ||
    raw.goods.length > 32
  )
    bad("goods", "must be a list of 1 to 32 goods");
  else
    raw.goods.forEach((g, i) => {
      if (
        !isObj(g) ||
        Object.keys(g).some((k) => k !== "name" && k !== "price")
      ) {
        bad(
          `goods[${i}]`,
          'must be {"name": "<word>", "price": <whole number from 1>}',
        );
        return;
      }
      if (!int(g.price, 1, 1_000_000))
        bad(`goods[${i}].price`, "must be a whole number from 1 to 1000000");
      if (g.name === "-")
        bad(
          `goods[${i}].name`,
          'is reserved: "-" stands for no goods in rules/world/markets.md',
        );
      else if (!word(g.name, 1, 30))
        bad(
          `goods[${i}].name`,
          "must be 1 to 30 characters, trimmed, with no comma, |, comment marker or invisible character",
        );
      else if (goodNames.includes(g.name))
        bad(`goods[${i}].name`, "names a good twice");
      else goodNames.push(g.name);
    });
  const goodList = (at: string, x: unknown, min: number) =>
    list(
      at,
      x,
      min,
      32,
      (v) => typeof v === "string" && goodNames.includes(v),
      "goods named in goods",
    );

  const climates = climatesOf(raw.climates, bad);
  const climateText = climates.join(", ");
  const terrainNames: string[] = [];
  if (
    !isObj(raw.terrains) ||
    Object.keys(raw.terrains).length < 1 ||
    Object.keys(raw.terrains).length > 32
  )
    bad("terrains", "must map 1 to 32 terrain names to their definitions");
  else {
    const t = raw.terrains;
    for (const k of Object.keys(t)) if (KEY.test(k)) terrainNames.push(k);
    for (const [k, v] of Object.entries(t)) {
      const at = `terrains.${k}`;
      if (!KEY.test(k))
        bad(at, "the terrain name must be lowercase letters, digits or -");
      if (!isObj(v)) {
        bad(at, "must be an object");
        continue;
      }
      for (const f of Object.keys(v))
        if (!["climate", "goods", "crossing", "settleAs", "zone"].includes(f))
          bad(`${at}.${f}`, "is not a terrain field");
      if (!isMember(climates, v.climate))
        bad(`${at}.climate`, `must be one of ${climateText}`);
      if (v.zone !== undefined) zoneIssues(`${at}.zone`, v.zone, bad);
      goodList(`${at}.goods`, v.goods, 1);
      if (v.crossing !== undefined && !isMember(TERRAIN_CROSSINGS, v.crossing))
        bad(`${at}.crossing`, "must be ferry, pass or ford");
      if (v.settleAs !== undefined) {
        const to = typeof v.settleAs === "string" ? t[v.settleAs] : undefined;
        if (
          typeof v.settleAs !== "string" ||
          !isObj(to) ||
          to.settleAs !== undefined ||
          v.settleAs === k
        )
          bad(
            `${at}.settleAs`,
            "must name another terrain settlements may stand on",
          );
      }
    }
  }
  const weighted = (at: string, x: unknown) => {
    if (!Array.isArray(x) || x.length < 1 || x.length > 32)
      return void bad(at, "must be a list of 1 to 32 terrains");
    x.forEach((v, i) => {
      if (!(typeof v === "string" && terrainNames.includes(v)))
        bad(`${at}[${i}]`, "must be a terrain named in terrains");
    });
  };
  weighted("regionTerrains", raw.regionTerrains);
  weighted("subregionTerrains", raw.subregionTerrains);
  goodList("madeGoods", raw.madeGoods, 0);
  goodList("festivalGoods", raw.festivalGoods, 0);

  const w = isObj(raw.weather) ? raw.weather : null;
  if (!w) bad("weather", "must be an object");
  else {
    const kinds = isObj(w.kinds) ? w.kinds : null;
    const kindNames: string[] = [];
    if (
      !kinds ||
      Object.keys(kinds).length < 1 ||
      Object.keys(kinds).length > 16
    )
      bad(
        "weather.kinds",
        "must map 1 to 16 kinds of weather to their definitions",
      );
    else
      for (const [k, v] of Object.entries(kinds)) {
        const at = `weather.kinds.${k}`;
        if (!KEY.test(k))
          bad(at, "the kind must be lowercase letters, digits or -");
        else kindNames.push(k);
        if (
          !isObj(v) ||
          Object.keys(v).some(
            (f) => !["speed", "text", "climate"].includes(f),
          ) ||
          !int(v.speed, 1, 100) ||
          !sentence(v.text, 1, 80) ||
          (v.climate !== undefined && !isMember(climates, v.climate))
        )
          bad(
            at,
            `must be {"speed": 1 to 100, "text": "<line>", "climate"?: one of ${climateText}}`,
          );
      }
    const tables = isObj(w.tables) ? w.tables : null;
    if (!tables)
      bad("weather.tables", `must give a table for each of ${climateText}`);
    else
      for (const c of climates) {
        const at = `weather.tables.${c}`;
        const rows = tables[c];
        if (!Array.isArray(rows) || rows.length < 1 || rows.length > 16) {
          bad(at, "must be a list of 1 to 16 [kind, percent] pairs");
          continue;
        }
        let sum = 0;
        rows.forEach((r, i) => {
          if (
            !Array.isArray(r) ||
            r.length !== 2 ||
            !kindNames.includes(r[0]) ||
            !int(r[1], 1, 100)
          )
            bad(
              `${at}[${i}]`,
              "must be [a kind from weather.kinds, a percent from 1]",
            );
          else sum += r[1];
        });
        if (sum !== 100) bad(at, "the percents must add up to 100");
      }
    list(
      "weather.chillSeasons",
      w.chillSeasons,
      0,
      8,
      (v) => word(v, 1, 40),
      "season names",
    );
    for (const k of Object.keys(w))
      if (!["kinds", "tables", "chillSeasons"].includes(k))
        bad(`weather.${k}`, "is not a weather field");
  }

  list(
    "festivals",
    raw.festivals,
    1,
    64,
    (v) => sentence(v, 1, 60),
    "festival names of up to 60 characters",
  );

  const eras = raw.eras;
  if (!Array.isArray(eras) || eras.length < 1 || eras.length > 12)
    bad("eras", "must be a list of 1 to 12 eras");
  else {
    let last = 0;
    eras.forEach((e, i) => {
      const final = i === eras.length - 1;
      if (
        !isObj(e) ||
        !sentence(e.name, 1, 40) ||
        (final ? e.until !== null : !int(e.until, last + 1, 1_000_000))
      )
        bad(
          `eras[${i}]`,
          final
            ? 'must be {"name": "<word>", "until": null} (the last era never ends)'
            : 'must be {"name": "<word>", "until": <a year later than the era before>}',
        );
      else if (!final && typeof e.until === "number") last = e.until;
    });
  }

  list(
    "moon",
    raw.moon,
    8,
    8,
    (v) => sentence(v, 1, 40),
    "phase names (exactly 8, from the new moon)",
  );

  const signs = isObj(raw.signs) ? raw.signs : null;
  if (!signs) bad("signs", "must be an object");
  else
    for (const k of ["shortage", "glut", "caravan", "other"])
      if (!sentence(signs[k], 1, 80) || signs[k].split("{good}").length !== 2)
        bad(`signs.${k}`, "must be one line holding {good} once");

  const cal = isObj(raw.calendar) ? raw.calendar : null;
  if (!cal) bad("calendar", "must be an object");
  else {
    list(
      "calendar.months",
      cal.months,
      12,
      40,
      (v) => word(v, 1, 40),
      "month names",
    );
    list(
      "calendar.weekdays",
      cal.weekdays,
      8,
      20,
      (v) => word(v, 1, 40),
      "weekday names",
    );
    if (
      !Array.isArray(cal.seasons) ||
      cal.seasons.length < 1 ||
      cal.seasons.length > 8
    )
      bad("calendar.seasons", "must be a list of 1 to 8 season lists");
    else
      cal.seasons.forEach((s, i) => {
        list(
          `calendar.seasons[${i}]`,
          s,
          1,
          8,
          (v) => word(v, 1, 40),
          "season names",
        );
      });
  }
  structureIssues(raw, terrainNames, bad, list);
  if (raw.travel !== undefined)
    travelIssues(
      raw.travel,
      bad,
      isObj(raw.routes)
        ? Object.keys(raw.routes)
        : Object.keys(FANTASY_STRUCTURE.routes),
    );
  if (raw.simulation !== undefined) simulationIssues(raw.simulation, bad);
  if (raw.encounters !== undefined) {
    const enc = isObj(raw.encounters) ? raw.encounters : null;
    const chance = (v: unknown) =>
      Number.isInteger(v) &&
      (v as number) >= 0 &&
      (v as number) <= MAX_ENCOUNTER_CHANCE;
    if (!enc) bad("encounters", "must be an object");
    else {
      for (const k of Object.keys(enc))
        if (!["chance", "hours", "regions"].includes(k))
          bad(`encounters.${k}`, "is not an encounters field");
      if (enc.chance !== undefined && !chance(enc.chance))
        bad(
          "encounters.chance",
          `must be a whole percent from 0 to ${MAX_ENCOUNTER_CHANCE}`,
        );
      if (
        enc.hours !== undefined &&
        !(
          Number.isInteger(enc.hours) &&
          (enc.hours as number) >= 1 &&
          (enc.hours as number) <= 24
        )
      )
        bad("encounters.hours", "must be a whole number of hours from 1 to 24");
      if (enc.regions !== undefined) {
        const regions = isObj(enc.regions) ? enc.regions : null;
        if (!regions || Object.keys(regions).length > 200)
          bad(
            "encounters.regions",
            "must be an object of up to 200 region ids",
          );
        else
          for (const [id, v] of Object.entries(regions))
            if (!isValidId(id) || !chance(v))
              bad(
                `encounters.regions.${id}`,
                `must be a region id with a whole percent from 0 to ${MAX_ENCOUNTER_CHANCE}`,
              );
      }
    }
  }
  if (issues.length) return { ok: false, issues };
  return { ok: true, pack: raw as unknown as WorldPack };
}

/** The pack's travel factors, each within its caps (travel/leg.ts). */
function travelIssues(
  t: unknown,
  bad: (at: string, message: string) => void,
  kinds: readonly string[],
): void {
  if (!isObj(t)) {
    bad("travel", "must be an object");
    return;
  }
  for (const k of Object.keys(t))
    if (!["kinds", "crossings", "fastest", "slowest"].includes(k))
      bad(`travel.${k}`, "is not a travel field");
  if (t.kinds !== undefined) {
    if (!isObj(t.kinds)) bad("travel.kinds", "must be an object");
    else
      for (const [k, v] of Object.entries(t.kinds))
        if (
          !(k === "none" || kinds.includes(k)) ||
          !isObj(v) ||
          Object.keys(v).some((f) => f !== "pace" && f !== "weather") ||
          !int(v.pace, 25, 400) ||
          !int(v.weather, 0, 300)
        )
          bad(
            `travel.kinds.${k}`,
            `must be a kind of the pack's routes (${kinds.join(", ")}) or none: {"pace": 25 to 400, "weather": 0 to 300}`,
          );
  }
  if (t.crossings !== undefined) {
    if (!isObj(t.crossings)) bad("travel.crossings", "must be an object");
    else
      for (const [k, v] of Object.entries(t.crossings))
        if (
          !["ford", "bridge", "ferry", "pass"].includes(k) ||
          !int(v, 0, 1440)
        )
          bad(
            `travel.crossings.${k}`,
            "must be ford, bridge, ferry or pass: 0 to 1440 minutes",
          );
  }
  if (t.fastest !== undefined && !int(t.fastest, 1, 100))
    bad("travel.fastest", "must be a percent from 1 to 100");
  if (t.slowest !== undefined && !int(t.slowest, 100, 1000))
    bad("travel.slowest", "must be a percent from 100 to 1000");
}

export function parsePack(text: string): PackParse {
  if (utf8Length(text) > MAX_PACK_FILE_BYTES)
    return { ok: false, issues: [{ at: "", message: "is larger than 32 KB" }] };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, issues: [{ at: "", message: "is not valid JSON" }] };
  }
  return validatePack(raw);
}

export const serializePack = (p: WorldPack) =>
  `${JSON.stringify(p, null, 2)}\n`;

/** The pack as check and the commands describe a schema error: field paths, never values. */
export const packIssueText = (issues: readonly PackIssue[]) =>
  issues
    .slice(0, 5)
    .map((i) => (i.at ? `${i.at} ${i.message}` : i.message))
    .join("; ") + (issues.length > 5 ? `; and ${issues.length - 5} more` : "");

export const goodNames = (p: WorldPack) => p.goods.map((g) => g.name);
/** The pack's currencies, the base first: DEFAULT_CURRENCY alone for a pack without them. */
export const currenciesOf = (p: WorldPack): readonly Currency[] =>
  p.currencies?.length ? p.currencies : [DEFAULT_CURRENCY];
/** The campaign's base currency: the pack's first. */
export const baseCurrencyOf = (p: WorldPack): Currency =>
  currenciesOf(p)[0] ?? DEFAULT_CURRENCY;
export const basePrice = (p: WorldPack, good: string) =>
  p.goods.find((g) => g.name === good)?.price ?? 1;
/** The terrain a settlement generated on `t` stands on. */
export const settleOn = (p: WorldPack, t: string) =>
  p.terrains[t]?.settleAs ?? t;

/** The goods the market profiles name that the pack lacks, sorted. */
export const goodsLacking = (
  p: WorldPack,
  profiles: readonly {
    readonly produces: readonly string[];
    readonly needs: readonly string[];
  }[],
) => {
  const have = new Set(goodNames(p));
  return [...new Set(profiles.flatMap((x) => [...x.produces, ...x.needs]))]
    .filter((g) => !have.has(g))
    .sort();
};

export type KeepWords =
  | {
      readonly ok: true;
      readonly pack: WorldPack;
      readonly kept: {
        readonly goods: readonly string[];
        readonly terrains: readonly string[];
        /** The place, route and history kinds kept (M17). */
        readonly kinds?: readonly string[];
      };
    }
  | { readonly ok: false; readonly missing: readonly string[] }
  | { readonly ok: false; readonly issues: readonly PackIssue[] };

/**
 * `next`, plus the goods and terrains a seeded world already uses that it lacks, taken from
 * `current` (the pack the world was made with): the world files keep the words they were
 * made with, so the pack must still hold them. A used good that `current` lacks too is
 * `missing`; a used terrain that neither holds is left out (check warns, as before). Fails with
 * `issues` when the result is no valid pack (for example more than 32 goods).
 */
export function keepWorldWords(
  next: WorldPack,
  current: WorldPack | null,
  used: {
    readonly goods: Iterable<string>;
    readonly terrains: Iterable<string>;
    readonly places?: Iterable<string>;
    readonly routes?: Iterable<string>;
    readonly history?: Iterable<string>;
  },
): KeepWords {
  const goods = [...next.goods];
  const terrains: Record<string, TerrainDef> = { ...next.terrains };
  const keptGoods: string[] = [];
  const keptTerrains: string[] = [];
  const missing: string[] = [];
  const addGood = (name: string) => {
    if (goods.some((g) => g.name === name)) return true;
    const g = current?.goods.find((x) => x.name === name);
    if (!g) return false;
    goods.push(g);
    keptGoods.push(name);
    return true;
  };
  const addTerrain = (t: string) => {
    if (Object.hasOwn(terrains, t)) return;
    const def =
      current && Object.hasOwn(current.terrains, t)
        ? current.terrains[t]
        : undefined;
    if (!def) return;
    // a climate the next pack lacks becomes its first: the terrain reads, its weather is the pack's
    const climates = Object.keys(structureOf(next).climates);
    terrains[t] = climates.includes(def.climate)
      ? def
      : { ...def, climate: climates[0] ?? def.climate };
    keptTerrains.push(t);
    for (const g of def.goods) addGood(g);
    if (def.settleAs !== undefined) addTerrain(def.settleAs);
  };
  for (const t of [...new Set(used.terrains)].sort()) addTerrain(t);
  for (const g of [...new Set(used.goods)].sort())
    if (!addGood(g)) missing.push(g);
  if (missing.length) return { ok: false, missing };
  const keptKinds: string[] = [];
  const keepKinds = <D>(
    field: "places" | "routes" | "history",
    words: Iterable<string> | undefined,
    legacy: (w: string) => boolean,
    adapt: (d: D) => D = (d) => d,
  ): Record<string, D> | undefined => {
    const have = { ...structureOf(next)[field] } as Record<string, D>;
    const from = current
      ? (structureOf(current)[field] as Readonly<Record<string, D>>)
      : {};
    let changed = false;
    for (const w of [...new Set(words ?? [])].sort()) {
      if (Object.hasOwn(have, w) || legacy(w) || !Object.hasOwn(from, w))
        continue;
      const d = from[w];
      if (d === undefined) continue;
      have[w] = adapt(d);
      keptKinds.push(w);
      changed = true;
    }
    return changed ? have : undefined;
  };
  const places = keepKinds<PlaceKindDef>(
    "places",
    used.places,
    (w) => isMember(PLACE_ROLES, w),
    (d) =>
      d.terrains?.every((t) => Object.hasOwn(terrains, t)) === false
        ? { role: d.role }
        : d,
  );
  const routes = keepKinds<RouteKindDef>("routes", used.routes, (w) =>
    ["border", "road", "trail", "river"].includes(w),
  );
  const history = keepKinds<HistoryRole>("history", used.history, (w) =>
    ["founded", "disaster", "rebuilt", "conflict"].includes(w),
  );
  const v = validatePack({
    ...next,
    goods,
    terrains,
    ...(places ? { places } : {}),
    ...(routes ? { routes } : {}),
    ...(history ? { history } : {}),
  });
  if (!v.ok) return { ok: false, issues: v.issues };
  return {
    ok: true,
    pack: v.pack,
    kept: {
      goods: keptGoods.sort(),
      terrains: keptTerrains.sort(),
      ...(keptKinds.length ? { kinds: keptKinds.sort() } : {}),
    },
  };
}

const PEOPLE_ID = /^[a-z][a-z0-9-]{0,31}$/;
const SLOTS = /\{([^{}]*)\}/g;

/** The `peoples` of a pack (ADR 0001): ids, sounds, word lists and name forms that can be filled. */
function validatePeoples(
  raw: unknown,
  bad: (at: string, message: string) => void,
  list: (
    at: string,
    x: unknown,
    min: number,
    max: number,
    each: (v: unknown) => boolean,
    what: string,
    repeats?: boolean,
  ) => readonly unknown[],
) {
  if (
    !isObj(raw) ||
    Object.keys(raw).length < 1 ||
    Object.keys(raw).length > 16
  )
    return bad("peoples", "must map 1 to 16 people ids to peoples");
  for (const [id, p] of Object.entries(raw)) {
    const at = `peoples.${id}`;
    if (!PEOPLE_ID.test(id)) {
      bad(at, "must be an id: lowercase letters, digits and dashes");
      continue;
    }
    if (!isObj(p)) {
      bad(at, "must be an object");
      continue;
    }
    for (const k of Object.keys(p))
      if (
        ![
          "name",
          "sound",
          "given",
          "family",
          "titles",
          "trades",
          "nicknames",
          "parent",
          "forms",
          "currency",
          "tongue",
        ].includes(k)
      )
        bad(`${at}.${k}`, "is not a people field");
    if (!word(p.name, 1, 40)) bad(`${at}.name`, "must be one short line");
    if (p.tongue !== undefined && !word(p.tongue, 1, 40))
      bad(`${at}.tongue`, "must be one short line");
    const sound = p.sound;
    if (sound !== undefined) {
      if (!isObj(sound)) bad(`${at}.sound`, "must be an object");
      else {
        for (const [k, min] of [
          ["onsets", 0],
          ["vowels", 1],
          ["codas", 0],
          ["endings", 0],
        ] as const)
          list(
            `${at}.sound.${k}`,
            sound[k],
            1,
            64,
            (v) => syllable(v, min),
            "letter groups of up to 8 letters",
            true,
          );
        const y = sound.syllables;
        if (
          !Array.isArray(y) ||
          y.length !== 2 ||
          !int(y[0], 1, 4) ||
          !int(y[1], 1, 4) ||
          y[0] > y[1]
        )
          bad(`${at}.sound.syllables`, "must be [fewest, most], each 1 to 4");
      }
    }
    for (const k of ["given", "family", "titles", "trades", "nicknames"])
      if (p[k] !== undefined)
        list(
          `${at}.${k}`,
          p[k],
          1,
          64,
          (v) => word(v, 1, 30),
          "words of up to 30 characters",
        );
    if (
      p.parent !== undefined &&
      !(
        word(p.parent, 1, 40) &&
        p.parent.includes("{parent}") &&
        p.parent.replace("{parent}", "x").match(SLOTS) === null
      )
    )
      bad(`${at}.parent`, "must be a short form holding {parent}");
    const forms = p.forms;
    const statuses = isObj(forms) ? Object.keys(forms) : [];
    if (!isObj(forms) || statuses.length < 1 || statuses.length > 8) {
      bad(`${at}.forms`, "must map 1 to 8 statuses to their name forms");
      continue;
    }
    const can: Record<string, boolean> = {
      given: p.sound !== undefined || p.given !== undefined,
      family: p.sound !== undefined || p.family !== undefined,
      title: p.titles !== undefined,
      trade: p.trades !== undefined,
      nickname: p.nicknames !== undefined,
      place: true,
    };
    for (const status of statuses) {
      const fs = forms[status];
      const sat = `${at}.forms.${status}`;
      if (!PEOPLE_ID.test(status)) bad(sat, "must be a status id");
      if (!Array.isArray(fs) || fs.length < 1 || fs.length > 8) {
        bad(sat, "must be a list of 1 to 8 name forms");
        continue;
      }
      fs.forEach((f, i) => {
        const slots =
          typeof f === "string" ? [...f.matchAll(SLOTS)].map((m) => m[1]) : [];
        if (
          !word(f, 1, 80) ||
          slots.length === 0 ||
          !slots.every(
            (x) =>
              x !== undefined &&
              (NAME_PLACEHOLDERS as readonly string[]).includes(x) &&
              can[x],
          ) ||
          /[{}]/.test(typeof f === "string" ? f.replace(SLOTS, "") : "")
        )
          bad(
            `${sat}[${i}]`,
            `must use only ${NAME_PLACEHOLDERS.map((x) => `{${x}}`).join(", ")}, each with words to fill it`,
          );
      });
    }
  }
}

type Bad = (at: string, message: string) => void;
type ListCheck = (
  at: string,
  x: unknown,
  min: number,
  max: number,
  each: (v: unknown) => boolean,
  what: string,
  repeats?: boolean,
) => readonly unknown[];

/** The pack's climates (`climates`), or mild, hot and cold when it names none. */
function climatesOf(raw: unknown, bad: Bad): readonly string[] {
  if (raw === undefined) return DEFAULT_CLIMATES;
  if (
    !isObj(raw) ||
    Object.keys(raw).length < 1 ||
    Object.keys(raw).length > 8
  ) {
    bad("climates", "must map 1 to 8 climate names to their definitions");
    return DEFAULT_CLIMATES;
  }
  const names = Object.keys(raw).filter((k) => KEY.test(k));
  for (const [k, v] of Object.entries(raw)) {
    const at = `climates.${k}`;
    if (!KEY.test(k))
      bad(at, "the climate must be lowercase letters, digits or -");
    if (
      !isObj(v) ||
      Object.keys(v).some((f) => f !== "chillsTo") ||
      (v.chillsTo !== undefined &&
        (typeof v.chillsTo !== "string" ||
          !names.includes(v.chillsTo) ||
          v.chillsTo === k))
    )
      bad(at, 'must be {} or {"chillsTo": "<another climate>"}');
  }
  return names;
}

function zoneIssues(at: string, z: unknown, bad: Bad) {
  if (
    !isObj(z) ||
    Object.keys(z).some((f) => f !== "bands" && f !== "heights") ||
    (z.bands !== undefined &&
      (!Array.isArray(z.bands) ||
        z.bands.length < 1 ||
        z.bands.some((b) => !isMember(BANDS, b)))) ||
    (z.heights !== undefined &&
      (!Array.isArray(z.heights) ||
        z.heights.length < 1 ||
        z.heights.some((h) => !isMember(HEIGHTS, h))))
  )
    bad(
      at,
      `must be {"bands"?: [${BANDS.join(", ")}], "heights"?: [${HEIGHTS.join(", ")}]}`,
    );
}

const FORM = /\{(name|god)\}/;
/** Words an exit line reads as no kind (none) or as one of its marks: no route kind may be one (review m17 fixes-1 P3-3). */
const ROUTE_RESERVED = ["none", "hidden", "ford", "bridge", "ferry", "pass"];
const form = (slot: "name" | "god") => (v: unknown) =>
  sentence(v, 1, 60) &&
  v.split(`{${slot}}`).length === 2 &&
  v.replace(`{${slot}}`, "").match(/[{}]/) === null &&
  FORM.test(v);

/** The structure fields (world/structure.ts): each optional, each within its caps. */
function structureIssues(
  raw: Record<string, unknown>,
  terrains: readonly string[],
  bad: Bad,
  list: ListCheck,
) {
  const kindMap = (
    at: string,
    x: unknown,
    max: number,
    each: (k: string, v: Record<string, unknown>) => void,
  ) => {
    if (!isObj(x) || Object.keys(x).length < 1 || Object.keys(x).length > max) {
      bad(at, `must map 1 to ${max} kinds to their definitions`);
      return;
    }
    for (const [k, v] of Object.entries(x)) {
      if (
        !KEY.test(k) ||
        k === "border" ||
        (at === "routes" && ROUTE_RESERVED.includes(k))
      )
        bad(
          `${at}.${k}`,
          "the kind must be lowercase letters, digits or -, and not border, none, hidden, ford, bridge, ferry or pass",
        );
      else if (!isObj(v)) bad(`${at}.${k}`, "must be an object");
      else each(k, v);
    }
  };
  if (raw.places !== undefined) {
    const free = new Set<string>();
    kindMap("places", raw.places, 16, (k, v) => {
      const at = `places.${k}`;
      if (
        Object.keys(v).some((f) => f !== "role" && f !== "terrains") ||
        !isMember(PLACE_ROLES, v.role) ||
        (v.terrains !== undefined &&
          (!Array.isArray(v.terrains) ||
            v.terrains.length < 1 ||
            v.terrains.some(
              (t) => typeof t !== "string" || !terrains.includes(t),
            )))
      )
        bad(
          at,
          `must be {"role": ${PLACE_ROLES.join(", ")}, "terrains"?: [terrains named in terrains]}`,
        );
      else if (isMember(PLACE_ROLES, k) && v.role !== k)
        bad(at, `a kind named ${k} must be the ${k} level`);
      else if (v.terrains === undefined) free.add(String(v.role));
    });
    if (isObj(raw.places))
      for (const r of PLACE_ROLES)
        if (!free.has(r))
          bad("places", `must give the ${r} level a kind with no terrains`);
  }
  if (raw.routes !== undefined) {
    const covered = new Set<string>();
    kindMap("routes", raw.routes, 12, (k, v) => {
      const roles = v.roles;
      if (
        Object.keys(v).some((f) => !["roles", "pace", "weather"].includes(f)) ||
        !Array.isArray(roles) ||
        roles.length < 1 ||
        roles.some((r) => !isMember(ROUTE_ROLES, r)) ||
        !int(v.pace, 25, 400) ||
        !int(v.weather, 0, 300)
      )
        bad(
          `routes.${k}`,
          `must be {"roles": [${ROUTE_ROLES.join(", ")}], "pace": 25 to 400, "weather": 0 to 300}`,
        );
      else for (const r of roles) covered.add(String(r));
    });
    if (isObj(raw.routes))
      for (const r of ROUTE_ROLES)
        if (!covered.has(r)) bad("routes", `must give a kind the ${r} role`);
  }
  if (raw.history !== undefined) {
    const covered = new Set<string>();
    if (
      !isObj(raw.history) ||
      Object.keys(raw.history).length < 1 ||
      Object.keys(raw.history).length > 16 ||
      Object.keys(raw.history).some((k) => !KEY.test(k))
    )
      bad(
        "history",
        "must map 1 to 16 kinds (lowercase letters, digits or -) to their roles",
      );
    else {
      for (const [k, r] of Object.entries(raw.history))
        if (!isMember(HISTORY_ROLES, r))
          bad(`history.${k}`, `must be one of ${HISTORY_ROLES.join(", ")}`);
        else if (isMember(HISTORY_ROLES, k) && r !== k)
          bad(`history.${k}`, `a kind named ${k} must be ${k}`);
        else covered.add(r);
      for (const r of HISTORY_ROLES)
        if (!covered.has(r)) bad("history", `must name a kind for ${r}`);
    }
  }
  const m = raw.moons;
  if (m !== undefined) {
    const c = isObj(m) ? m.count : undefined;
    if (
      !isObj(m) ||
      Object.keys(m).some((f) => f !== "count" && f !== "names") ||
      !Array.isArray(c) ||
      c.length !== 2 ||
      !int(c[0], 0, 3) ||
      !int(c[1], 0, 3) ||
      c[0] > c[1]
    )
      bad(
        "moons",
        'must be {"count": [fewest, most], each 0 to 3, "names": [...]}',
      );
    else
      list(
        "moons.names",
        m.names,
        Math.max(1, c[1]),
        8,
        (v) => sentence(v, 1, 40),
        "moon names",
      );
  }
  const obj = (at: string, x: unknown, fields: readonly string[]) => {
    if (!isObj(x)) {
      bad(at, "must be an object");
      return null;
    }
    for (const f of Object.keys(x))
      if (!fields.includes(f)) bad(`${at}.${f}`, "is not a field here");
    for (const f of fields)
      if (x[f] === undefined) bad(`${at}.${f}`, "is missing");
    return x;
  };
  const one = (at: string, x: unknown) => {
    if (!word(x, 1, 30)) bad(at, "must be one short word or two");
  };
  const lands =
    raw.lands === undefined
      ? null
      : obj("lands", raw.lands, ["continent", "island", "sea", "seaForms"]);
  if (lands) {
    for (const f of ["continent", "island", "sea"]) one(`lands.${f}`, lands[f]);
    list(
      "lands.seaForms",
      lands.seaForms,
      1,
      16,
      form("name"),
      "forms holding {name} once",
    );
  }
  const pol =
    raw.polities === undefined
      ? null
      : obj("polities", raw.polities, ["word", "titles", "forms"]);
  if (pol) {
    one("polities.word", pol.word);
    list("polities.titles", pol.titles, 1, 16, (v) => word(v, 1, 30), "titles");
    list(
      "polities.forms",
      pol.forms,
      1,
      16,
      form("name"),
      "forms holding {name} once",
    );
    if (
      Array.isArray(pol.titles) &&
      Array.isArray(pol.forms) &&
      pol.titles.length !== pol.forms.length
    )
      bad(
        "polities.titles",
        "must give one title for each form, in the same order",
      );
  }
  const f =
    raw.faiths === undefined
      ? null
      : obj("faiths", raw.faiths, [
          "word",
          "clergy",
          "forms",
          "deities",
          "principles",
          "tenets",
          "festivals",
        ]);
  if (f) {
    one("faiths.word", f.word);
    one("faiths.clergy", f.clergy);
    list(
      "faiths.forms",
      f.forms,
      1,
      16,
      form("god"),
      "forms holding {god} once",
    );
    list("faiths.deities", f.deities, 1, 32, (v) => word(v, 1, 40), "epithets");
    list(
      "faiths.principles",
      f.principles,
      1,
      32,
      (v) => word(v, 1, 40),
      "principles",
    );
    list("faiths.tenets", f.tenets, 3, 64, (v) => word(v, 1, 40), "tenets");
    list(
      "faiths.festivals",
      f.festivals,
      1,
      16,
      form("god"),
      "forms holding {god} once",
    );
  }
}
