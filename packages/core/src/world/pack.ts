// A world pack: every word the world engine uses, as campaign data (rules/world/pack.json).
// The old world modules had fixed fantasy vocabularies; each generator now takes a pack. Two
// packs ship as templates (packs.ts): `default`, which equals the old vocabularies exactly, and
// `neutral`, in plain genre-free words. The agent may rewrite a pack for any genre.
//
// The pack holds words and the few numbers that go with them (base prices, weather weights).
// What the engine does with them is fixed: a pack cannot change how a region is laid out.
import { hasControl, utf8Length } from "../text.ts";

export type Climate = "mild" | "hot" | "cold";
export const CLIMATES: readonly Climate[] = ["mild", "hot", "cold"];

/** How a border into this terrain is crossed: water by ferry, mountains by a pass, marsh by a ford. */
export type TerrainCrossing = "ferry" | "pass" | "ford";
const TERRAIN_CROSSINGS: readonly TerrainCrossing[] = ["ferry", "pass", "ford"];

export interface TerrainDef {
  readonly climate: Climate;
  // What the land lends itself to (goods names).
  readonly goods: readonly string[];
  readonly crossing?: TerrainCrossing;
  // Settlements never stand here: one generated here stands on this terrain instead.
  readonly settleAs?: string;
}

export interface WeatherKind {
  readonly speed: number; // share of normal travel speed, percent
  readonly text: string; // how a narrator may say it
  readonly climate?: Climate; // the climate it makes the day (a heatwave is hot)
}

export interface WorldPack {
  readonly bardo: 1;
  readonly name: string;
  readonly names: {
    // Syllables of the culture each region gets (culture.ts).
    readonly onsets: readonly string[];
    readonly vowels: readonly string[];
    readonly codas: readonly string[];
    readonly endings: readonly string[];
    // Place names of generator version 1: a stem and a fixed suffix per kind.
    readonly stems: readonly string[];
    readonly suffixes: {
      readonly region: string;
      readonly subregion: string;
      readonly settlement: string;
      readonly landmark: string;
    };
  };
  readonly terrains: Readonly<Record<string, TerrainDef>>;
  readonly regionTerrains: readonly string[];
  readonly subregionTerrains: readonly string[];
  // In order: a good's place in the list decides its glut season.
  readonly goods: readonly { readonly name: string; readonly price: number }[];
  // Made goods: any settlement of size 3 or more may make them.
  readonly madeGoods: readonly string[];
  // Dearer on festival days.
  readonly festivalGoods: readonly string[];
  readonly weather: {
    readonly kinds: Readonly<Record<string, WeatherKind>>;
    // Per climate, the chance of each kind, in percent (the weights add up to 100).
    readonly tables: Readonly<
      Record<Climate, readonly (readonly [string, number])[]>
    >;
    // Season names that chill a mild place (compared without case).
    readonly chillSeasons: readonly string[];
  };
  readonly festivals: readonly string[];
  // Eras of history: each lasts until the year before `until`; the last has `until: null`.
  readonly eras: readonly {
    readonly name: string;
    readonly until: number | null;
  }[];
  // The eight moon phases, from the new moon.
  readonly moon: readonly string[];
  // How an offscreen event reads; {good} is the good.
  readonly signs: {
    readonly shortage: string;
    readonly glut: string;
    readonly caravan: string;
    readonly other: string;
  };
  // Names a generated calendar draws from.
  readonly calendar: {
    readonly months: readonly string[];
    readonly weekdays: readonly string[];
    readonly seasons: readonly (readonly string[])[];
  };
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

const isObj = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);
const KEY = /^[a-z][a-z0-9-]{0,23}$/;
// A word the files hold: no control or invisible character (names are protected metadata, so
// the entity parser would refuse one), no | or comma (the world files' separators), no HTML
// comment marker, trimmed and NFC.
const word = (x: unknown, min: number, max: number): x is string =>
  typeof x === "string" &&
  x.length >= min &&
  x.length <= max &&
  x === x.trim() &&
  x === x.normalize("NFC") &&
  !hasControl(x) &&
  !/[|,]|<!--|-->/.test(x);
// A line of narration words (weather, signs, festivals, eras, the moon): commas are fine there.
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
    // Syllable lists may repeat an entry to make it likelier.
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
    return x.filter(each) as string[];
  };

  // names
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
          !(s[k] === "" || word((s[k] as string).trim(), 1, 20))
        )
          bad(
            `names.suffixes.${k}`,
            "must be a short word (it may start with a space)",
          );
  }

  // goods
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
      // The markets file lists goods split by commas, and writes "-" for no goods (M3 fix 4).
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
      else if (goodNames.includes(g.name as string))
        bad(`goods[${i}].name`, "names a good twice");
      else goodNames.push(g.name as string);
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

  // terrains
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
        if (!["climate", "goods", "crossing", "settleAs"].includes(f))
          bad(`${at}.${f}`, "is not a terrain field");
      if (!CLIMATES.includes(v.climate as Climate))
        bad(`${at}.climate`, "must be mild, hot or cold");
      goodList(`${at}.goods`, v.goods, 1);
      if (
        v.crossing !== undefined &&
        !TERRAIN_CROSSINGS.includes(v.crossing as TerrainCrossing)
      )
        bad(`${at}.crossing`, "must be ferry, pass or ford");
      if (v.settleAs !== undefined) {
        const to = t[v.settleAs as string];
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
  // a list may repeat a terrain to weight it, so duplicates are allowed here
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

  // weather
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
          (v.climate !== undefined && !CLIMATES.includes(v.climate as Climate))
        )
          bad(
            at,
            'must be {"speed": 1 to 100, "text": "<line>", "climate"?: mild, hot or cold}',
          );
      }
    const tables = isObj(w.tables) ? w.tables : null;
    if (!tables)
      bad("weather.tables", "must give a table for mild, hot and cold");
    else
      for (const c of CLIMATES) {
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
          else sum += r[1] as number;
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

  if (!Array.isArray(raw.eras) || raw.eras.length < 1 || raw.eras.length > 12)
    bad("eras", "must be a list of 1 to 12 eras");
  else {
    let last = 0;
    raw.eras.forEach((e, i) => {
      const final = i === (raw.eras as unknown[]).length - 1;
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
      else if (!final) last = e.until as number;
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
      if (
        !sentence(signs[k], 1, 80) ||
        (signs[k] as string).split("{good}").length !== 2
      )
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
  if (issues.length) return { ok: false, issues };
  return { ok: true, pack: raw as unknown as WorldPack };
}

/** Parses rules/world/pack.json. */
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

// ---- lookups the generators share -------------------------------------------------------
export const goodNames = (p: WorldPack) => p.goods.map((g) => g.name);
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
    terrains[t] = def;
    keptTerrains.push(t);
    // a valid current pack holds every good its terrains name, and the terrain it settles as
    for (const g of def.goods) addGood(g);
    if (def.settleAs !== undefined) addTerrain(def.settleAs);
  };
  for (const t of [...new Set(used.terrains)].sort()) addTerrain(t);
  for (const g of [...new Set(used.goods)].sort())
    if (!addGood(g)) missing.push(g);
  if (missing.length) return { ok: false, missing };
  const v = validatePack({ ...next, goods, terrains });
  if (!v.ok) return { ok: false, issues: v.issues };
  return {
    ok: true,
    pack: v.pack,
    kept: { goods: keptGoods.sort(), terrains: keptTerrains.sort() },
  };
}
