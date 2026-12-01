import { ATTITUDES, type Attitude } from "../playerView/bonds.ts";
import { utf8Length } from "../text.ts";
import {
  entityId,
  rngFrom,
  type SeedRng,
  subSeed,
  type WorldDna,
} from "./dna.ts";
import type { WorldPack } from "./pack.ts";
import { type Height, type LatitudeBand, structureOf } from "./structure.ts";

/**
 * A deep world's layout (world version 2): lands, seas, where each region lies, and who holds
 * and lives in it. It is worked out region by region, in order, and region `o` depends only on
 * the seed and regions before it, so a world grown from 3 regions to 6 keeps its first 3 as
 * they were.
 *
 * The model, per region `o` (each draw from the region's own seed):
 * - Land: region 0 starts a continent. Each later region starts a new land with chance 22%
 *   (half of those islands, which hold at most 2 regions); otherwise it joins the land of an
 *   earlier region on a land with room, picked evenly among those regions.
 * - Place: a new land's centre is drawn in the square -1..1 (y is latitude: 0 the equator, ±1
 *   the poles); a joining region lies 0.18 from the region it joined, in one of 16 directions.
 *   Only + and * on doubles are used (no sin, cos or hypot), so any engine gives the same world.
 * - Neighbours: a joining region borders the nearest earlier region of its land, and with
 *   chance 35% the second nearest too, so a land is a connected graph with cycles, not a chain.
 *   A new land's first region is linked by sea to the nearest earlier region of another land
 *   (a coastal one if any), so the whole world stays connected; any other region gets a second
 *   sea link the same way with chance 12%. A link is always to an earlier region.
 * - Biome: the band is tropic below |y| 0.33, temperate below 0.7, polar above. A region is
 *   coastal when it is on an island, has a sea link, or with chance 30%. Height is a draw h:
 *   coast when coastal and h < 0.5, else low below 0.45, mid below 0.8, high above. The
 *   terrain is drawn from the pack's region terrains whose zone fits band and height (all of
 *   them when none fits).
 * - Peoples: region 0 is the homeland of a drawn people. A region on a new land, or with
 *   chance 30%, becomes the homeland of a people that has none yet, while there is one;
 *   otherwise its people is that of the region it borders first (or reached by sea), and with
 *   chance 15% a people from elsewhere migrated there instead.
 * - Polities: region 0 founds one. A region on a new land founds one; otherwise it joins the
 *   polity of the region it borders first while that holds fewer than 4 regions, with chance
 *   65%, and founds one if not. A new polity founds a faith (always the first, else with chance
 *   40%) or keeps the faith of the polity it split from.
 * - Relations: each two polities whose regions border or share a sea link have an attitude,
 *   drawn from the pair's own seed.
 */

export const ATLAS_PATH = "rules/world/atlas.md";

export type LandKind = "continent" | "island";

export interface Site {
  readonly ordinal: number;
  readonly land: number;
  readonly x: number;
  readonly y: number;
  readonly coastal: boolean;
  readonly band: LatitudeBand;
  readonly height: Height;
  /** Earlier regions it borders, nearest first. */
  readonly borders: readonly number[];
  /** Earlier regions it is linked to by sea. */
  readonly seas: readonly number[];
  readonly people: string | null;
  /** The people came from elsewhere (a migration). */
  readonly migrated: boolean;
  readonly polity: number;
}

export interface Layout {
  readonly sites: readonly Site[];
  readonly lands: readonly {
    readonly kind: LandKind;
    readonly first: number;
  }[];
  /** Each polity: the region it was founded in, and its faith's index. */
  readonly polities: readonly {
    readonly seat: number;
    readonly faith: number;
  }[];
  /** Each faith: the polity that founded it. */
  readonly faiths: readonly { readonly founder: number }[];
}

const ISLAND_ROOM = 2;
const POLITY_ROOM = 4;
const STEP = 0.18;

const bandOf = (y: number): LatitudeBand =>
  Math.abs(y) < 0.33 ? "tropic" : Math.abs(y) < 0.7 ? "temperate" : "polar";

/** The squared distance: only + and * on doubles, so every engine gives the same bits (no libm). */
const dist = (a: Site, b: { x: number; y: number }) =>
  (a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y);

/**
 * 16 directions as exact rational steps of about STEP: no sin or cos, whose results ECMAScript
 * leaves to each engine.
 */
const DIRECTIONS: readonly (readonly [number, number])[] = [
  [1, 0],
  [0.92, 0.38],
  [0.71, 0.71],
  [0.38, 0.92],
  [0, 1],
  [-0.38, 0.92],
  [-0.71, 0.71],
  [-0.92, 0.38],
  [-1, 0],
  [-0.92, -0.38],
  [-0.71, -0.71],
  [-0.38, -0.92],
  [0, -1],
  [0.38, -0.92],
  [0.71, -0.71],
  [0.92, -0.38],
];

const nearest = (from: { x: number; y: number }, among: readonly Site[]) =>
  [...among].sort(
    (a, b) => dist(a, from) - dist(b, from) || a.ordinal - b.ordinal,
  );

/** The layout of regions 0..n-1. */
export function layout(dna: WorldDna, n: number, pack: WorldPack): Layout {
  const sites: Site[] = [];
  const lands: { kind: LandKind; first: number; count: number }[] = [];
  const polities: { seat: number; faith: number; count: number }[] = [];
  const faiths: { founder: number }[] = [];
  const peoples = Object.keys(pack.peoples ?? {});
  const homed = new Set<string>();
  for (let o = 0; o < n; o++) {
    const rng = rngFrom(subSeed(dna, "atlas", ["region", String(o)]));
    const open = sites.filter((s) => {
      const l = lands[s.land];
      return (
        l !== undefined && (l.kind === "continent" || l.count < ISLAND_ROOM)
      );
    });
    const fresh = o === 0 || open.length === 0 || rng.next() < 0.22;
    let land: number;
    let x: number;
    let y: number;
    if (fresh) {
      land = lands.length;
      lands.push({
        kind: o > 0 && rng.next() < 0.5 ? "island" : "continent",
        first: o,
        count: 0,
      });
      x = rng.next() * 2 - 1;
      y = rng.next() * 2 - 1;
    } else {
      const parent = rng.pick(open);
      land = parent.land;
      const [dx, dy] = DIRECTIONS[rng.int(DIRECTIONS.length)] ?? [1, 0];
      x = parent.x + dx * STEP;
      y = Math.max(-1, Math.min(1, parent.y + dy * STEP));
    }
    const at = { x, y };
    const landRecord = lands[land];
    if (landRecord) landRecord.count++;
    const kin = nearest(
      at,
      sites.filter((s) => s.land === land),
    );
    const borders: number[] = [];
    if (kin[0]) borders.push(kin[0].ordinal);
    if (kin[1] && rng.next() < 0.35) borders.push(kin[1].ordinal);
    const seas: number[] = [];
    const abroad = sites.filter((s) => s.land !== land);
    const wantsSea = fresh ? o > 0 : rng.next() < 0.12;
    if (wantsSea && abroad.length) {
      const coastal = abroad.filter((s) => s.coastal);
      const to = nearest(at, coastal.length ? coastal : abroad)[0];
      if (to) seas.push(to.ordinal);
    }
    const coastal =
      landRecord?.kind === "island" || seas.length > 0 || rng.next() < 0.3;
    const h = rng.next();
    const height: Height =
      coastal && h < 0.5
        ? "coast"
        : h < 0.45
          ? "low"
          : h < 0.8
            ? "mid"
            : "high";
    const near = borders[0] ?? seas[0];
    const nearSite = near === undefined ? undefined : sites[near];

    let people: string | null = null;
    let migrated = false;
    if (peoples.length) {
      const unhomed = peoples.filter((p) => !homed.has(p));
      const roll = rng.next();
      if (o === 0 || ((fresh || roll < 0.3) && unhomed.length)) {
        people = rng.pick(unhomed.length ? unhomed : peoples);
        homed.add(people);
      } else {
        people = nearSite?.people ?? rng.pick(peoples);
        const others = [...homed].filter((p) => p !== people).sort();
        if (rng.next() < 0.15 && others.length) {
          people = rng.pick(others);
          migrated = true;
        }
      }
    }

    let polity: number;
    const holder =
      nearSite === undefined ? undefined : polities[nearSite.polity];
    if (
      !fresh &&
      nearSite !== undefined &&
      holder !== undefined &&
      holder.count < POLITY_ROOM &&
      rng.next() < 0.65
    ) {
      polity = nearSite.polity;
      holder.count++;
    } else {
      polity = polities.length;
      let faith: number;
      if (faiths.length === 0 || rng.next() < 0.4 || holder === undefined) {
        faith = faiths.length;
        faiths.push({ founder: polity });
      } else faith = holder.faith;
      polities.push({ seat: o, faith, count: 1 });
    }
    sites.push({
      ordinal: o,
      land,
      x,
      y,
      coastal,
      band: bandOf(y),
      height,
      borders,
      seas,
      people,
      migrated,
      polity,
    });
  }
  return {
    sites,
    lands: lands.map(({ kind, first }) => ({ kind, first })),
    polities: polities.map(({ seat, faith }) => ({ seat, faith })),
    faiths,
  };
}

/** The region terrain the biome model gives a site. */
export function biomeTerrain(
  dna: WorldDna,
  site: Site,
  pack: WorldPack,
): string {
  const fits = pack.regionTerrains.filter((t) => {
    const z = pack.terrains[t]?.zone;
    return (
      (z?.bands === undefined || z.bands.includes(site.band)) &&
      (z?.heights === undefined || z.heights.includes(site.height))
    );
  });
  const rng = rngFrom(subSeed(dna, "atlas", ["terrain", String(site.ordinal)]));
  return rng.pick(fits.length ? fits : pack.regionTerrains);
}

/** An attitude between two polities, from the pair's own seed. */
export function relationOf(dna: WorldDna, a: string, b: string): Attitude {
  const [lo, hi] = a < b ? [a, b] : [b, a];
  const rng = rngFrom(subSeed(dna, "atlas", ["relation", lo, hi]));
  const weights: readonly (readonly [Attitude, number])[] = [
    ["hostile", 2],
    ["unfriendly", 2],
    ["wary", 3],
    ["neutral", 3],
    ["friendly", 2],
    ["loyal", 1],
  ];
  let roll = rng.int(13);
  for (const [att, w] of weights) {
    if (roll < w) return att;
    roll -= w;
  }
  return "neutral";
}

/** Fills a form's one slot. */
export const fillForm = (form: string, slot: "name" | "god", value: string) =>
  form.replace(`{${slot}}`, value);

export const atlasRng = (dna: WorldDna, path: readonly string[]): SeedRng =>
  rngFrom(subSeed(dna, "atlas", path));

export const atlasId = (dna: WorldDna, path: readonly string[]) =>
  entityId(dna, "atlas", path);

// ---- the atlas file ----

export interface AtlasLand {
  readonly id: string;
  readonly kind: LandKind;
  readonly name: string;
}
export interface AtlasSea {
  readonly id: string;
  readonly a: string;
  readonly b: string;
  readonly name: string;
}
export interface AtlasRegion {
  readonly id: string;
  readonly land: string;
  /** Latitude in degrees, -90 to 90. */
  readonly lat: number;
  readonly band: LatitudeBand;
  readonly height: Height;
  readonly polity: string;
  readonly people: string | null;
}
export interface AtlasPolity {
  readonly id: string;
  readonly seat: string;
  readonly title: string;
  readonly ruler: string;
  readonly faith: string | null;
  readonly name: string;
}
export interface AtlasRelation {
  readonly a: string;
  readonly b: string;
  readonly attitude: Attitude;
}
export interface AtlasFestival {
  readonly name: string;
  /** From 0. */
  readonly month: number;
  /** From 1. */
  readonly day: number;
  readonly days: number;
}
export interface AtlasFaith {
  readonly id: string;
  /** Its deity or principle. */
  readonly god: string;
  readonly tenets: readonly string[];
  readonly holy: readonly string[];
  readonly festival: AtlasFestival | null;
  readonly name: string;
}
/**
 * Where a people lives: its homeland and the regions it spread to, and its tongue. What the
 * people is (its name, naming and lexicon) is the pack's `peoples.<id>`; its language has the
 * people's id (languages/lexicon.ts), and `tongue` is that language's name. This is the one
 * record of a people in the world.
 */
export interface AtlasPeople {
  readonly id: string;
  readonly homeland: string;
  readonly spread: readonly string[];
  readonly tongue: string;
}
export interface AtlasDoc {
  readonly lands: readonly AtlasLand[];
  readonly seas: readonly AtlasSea[];
  readonly regions: readonly AtlasRegion[];
  readonly polities: readonly AtlasPolity[];
  readonly relations: readonly AtlasRelation[];
  readonly faiths: readonly AtlasFaith[];
  readonly peoples: readonly AtlasPeople[];
}

export const EMPTY_ATLAS: AtlasDoc = {
  lands: [],
  seas: [],
  regions: [],
  polities: [],
  relations: [],
  faiths: [],
  peoples: [],
};

const cmp = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
const list = (xs: readonly string[]) => (xs.length ? xs.join(",") : "-");
const fest = (f: AtlasFestival | null) =>
  f === null ? "- | -" : `${f.month + 1}-${f.day}-${f.days} | ${f.name}`;

export function serializeAtlas(d: AtlasDoc): string {
  const by = <T extends { id: string }>(xs: readonly T[]) =>
    [...xs].sort((a, b) => cmp(a.id, b.id));
  return [
    "# World atlas",
    "<!-- bardo:atlas v1 -->",
    "",
    "## Lands",
    ...by(d.lands).map((l) => `- ${l.id} | ${l.kind} | ${l.name}`),
    "",
    "## Seas",
    ...by(d.seas).map((s) => `- ${s.id} | ${s.a} | ${s.b} | ${s.name}`),
    "",
    "## Regions",
    ...by(d.regions).map(
      (r) =>
        `- ${r.id} | ${r.land} | ${r.lat} | ${r.band} | ${r.height} | ${r.polity} | ${r.people ?? "-"}`,
    ),
    "",
    "## Polities",
    ...by(d.polities).map(
      (p) =>
        `- ${p.id} | ${p.seat} | ${p.title} | ${p.ruler} | ${p.faith ?? "-"} | ${p.name}`,
    ),
    "",
    "## Relations",
    ...[...d.relations]
      .sort((x, y) => cmp(`${x.a}|${x.b}`, `${y.a}|${y.b}`))
      .map((r) => `- ${r.a} | ${r.b} | ${r.attitude}`),
    "",
    "## Faiths",
    ...by(d.faiths).map(
      (f) =>
        `- ${f.id} | ${f.god} | ${list(f.tenets)} | ${list(f.holy)} | ${fest(f.festival)} | ${f.name}`,
    ),
    "",
    "## Peoples",
    ...by(d.peoples).map(
      (p) => `- ${p.id} | ${p.homeland} | ${list(p.spread)} | ${p.tongue}`,
    ),
    "",
  ].join("\n");
}

export type AtlasIssue =
  | "TOO_LARGE"
  | "BAD_HEADER"
  | "UNSUPPORTED_VERSION"
  | "UNKNOWN_LINE"
  | "BAD_RECORD"
  | "DUPLICATE_ID"
  | "UNKNOWN_REFERENCE"
  | "TOO_MANY_RECORDS";

export const MAX_ATLAS_BYTES = 512 * 1024;
const MAX_RECORDS = 4000;
const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const BANDS = ["polar", "temperate", "tropic"];
const HEIGHTS = ["coast", "low", "mid", "high"];
const text = (s: string, max = 120) =>
  s.length > 0 &&
  s.length <= max &&
  s === s.trim() &&
  s === s.normalize("NFC") &&
  !/[|\p{Cc}]|<!--|-->/u.test(s);
const ids = (s: string) =>
  s === "-" ? [] : s.split(",").every((x) => ID.test(x)) ? s.split(",") : null;

export type AtlasParse =
  | { readonly ok: true; readonly doc: AtlasDoc }
  | { readonly ok: false; readonly issues: readonly AtlasIssue[] };

export function parseAtlas(source: string): AtlasParse {
  if (utf8Length(source) > MAX_ATLAS_BYTES)
    return { ok: false, issues: ["TOO_LARGE"] };
  const issues = new Set<AtlasIssue>();
  const doc = {
    lands: [] as AtlasLand[],
    seas: [] as AtlasSea[],
    regions: [] as AtlasRegion[],
    polities: [] as AtlasPolity[],
    relations: [] as AtlasRelation[],
    faiths: [] as AtlasFaith[],
    peoples: [] as AtlasPeople[],
  };
  let version: number | null = null;
  let section: string | null = null;
  let count = 0;
  for (const raw of source.replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("# ")) continue;
    const marker = /^<!-- bardo:atlas v(\d+) -->$/.exec(line);
    if (marker) {
      version = Number(marker[1]);
      continue;
    }
    if (line.startsWith("## ")) {
      section = line.slice(3).trim();
      continue;
    }
    if (!line.startsWith("- ") || section === null) {
      issues.add("UNKNOWN_LINE");
      continue;
    }
    count++;
    const f = line
      .slice(2)
      .split("|")
      .map((s) => s.trim());
    const bad = () => issues.add("BAD_RECORD");
    const [a = "", b = "", c = "", d = "", e = "", g = "", h = "", i = ""] = f;
    switch (section) {
      case "Lands":
        if (
          f.length !== 3 ||
          !ID.test(a) ||
          !["continent", "island"].includes(b) ||
          !text(c)
        )
          bad();
        else doc.lands.push({ id: a, kind: b as LandKind, name: c });
        break;
      case "Seas":
        if (
          f.length !== 4 ||
          !ID.test(a) ||
          !ID.test(b) ||
          !ID.test(c) ||
          !text(d)
        )
          bad();
        else doc.seas.push({ id: a, a: b, b: c, name: d });
        break;
      case "Regions": {
        const lat = Number(c);
        if (
          f.length !== 7 ||
          !ID.test(a) ||
          !ID.test(b) ||
          !/^-?\d{1,2}$/.test(c) ||
          Math.abs(lat) > 90 ||
          !BANDS.includes(d) ||
          !HEIGHTS.includes(e) ||
          !ID.test(g) ||
          !(h === "-" || ID.test(h))
        )
          bad();
        else
          doc.regions.push({
            id: a,
            land: b,
            lat,
            band: d as LatitudeBand,
            height: e as Height,
            polity: g,
            people: h === "-" ? null : h,
          });
        break;
      }
      case "Polities":
        if (
          f.length !== 6 ||
          !ID.test(a) ||
          !ID.test(b) ||
          !text(c, 30) ||
          !text(d) ||
          !(e === "-" || ID.test(e)) ||
          !text(g)
        )
          bad();
        else
          doc.polities.push({
            id: a,
            seat: b,
            title: c,
            ruler: d,
            faith: e === "-" ? null : e,
            name: g,
          });
        break;
      case "Relations":
        if (
          f.length !== 3 ||
          !ID.test(a) ||
          !ID.test(b) ||
          a >= b ||
          !(ATTITUDES as readonly string[]).includes(c)
        )
          bad();
        else doc.relations.push({ a, b, attitude: c as Attitude });
        break;
      case "Faiths": {
        const tenets = c.split(",").map((x) => x.trim());
        const holy = ids(d);
        const date = /^(\d{1,2})-(\d{1,3})-(\d)$/.exec(e);
        const none = e === "-" && g === "-";
        if (
          f.length !== 7 ||
          !ID.test(a) ||
          !text(b) ||
          tenets.length < 1 ||
          tenets.length > 8 ||
          !tenets.every((t) => text(t, 40)) ||
          holy === null ||
          !(
            none ||
            (date &&
              Number(date[1]) >= 1 &&
              Number(date[2]) >= 1 &&
              Number(date[3]) >= 1 &&
              text(g, 100))
          ) ||
          !text(h)
        )
          bad();
        else
          doc.faiths.push({
            id: a,
            god: b,
            tenets,
            holy,
            festival:
              none || !date
                ? null
                : {
                    name: g,
                    month: Number(date[1]) - 1,
                    day: Number(date[2]),
                    days: Number(date[3]),
                  },
            name: h,
          });
        void i;
        break;
      }
      case "Peoples": {
        const spread = ids(c);
        if (
          f.length !== 4 ||
          !ID.test(a) ||
          !ID.test(b) ||
          spread === null ||
          !text(d, 40)
        )
          bad();
        else doc.peoples.push({ id: a, homeland: b, spread, tongue: d });
        break;
      }
      default:
        issues.add("UNKNOWN_LINE");
    }
  }
  if (version === null) issues.add("BAD_HEADER");
  else if (version !== 1) issues.add("UNSUPPORTED_VERSION");
  if (count > MAX_RECORDS) issues.add("TOO_MANY_RECORDS");
  const all = [...doc.lands, ...doc.seas, ...doc.polities, ...doc.faiths].map(
    (x) => x.id,
  );
  if (
    new Set(all).size !== all.length ||
    new Set(doc.regions.map((r) => r.id)).size !== doc.regions.length ||
    new Set(doc.peoples.map((p) => p.id)).size !== doc.peoples.length
  )
    issues.add("DUPLICATE_ID");
  const lands = new Set(doc.lands.map((l) => l.id));
  const polities = new Set(doc.polities.map((p) => p.id));
  const faiths = new Set(doc.faiths.map((x) => x.id));
  const regions = new Set(doc.regions.map((r) => r.id));
  if (
    doc.seas.some((s) => !lands.has(s.a) || !lands.has(s.b)) ||
    doc.regions.some((r) => !lands.has(r.land) || !polities.has(r.polity)) ||
    doc.polities.some((p) => p.faith !== null && !faiths.has(p.faith)) ||
    doc.relations.some((r) => !polities.has(r.a) || !polities.has(r.b)) ||
    doc.peoples.some(
      (p) => !regions.has(p.homeland) || p.spread.some((r) => !regions.has(r)),
    )
  )
    issues.add("UNKNOWN_REFERENCE");
  if (issues.size) return { ok: false, issues: [...issues].sort() };
  return { ok: true, doc };
}

/** The ids a war, a faith's founding or a migration may be with. */
export const realmIds = (d: AtlasDoc) =>
  new Set([
    ...d.polities.map((p) => p.id),
    ...d.faiths.map((f) => f.id),
    ...d.peoples.map((p) => p.id),
  ]);

/** The structure words a report names things by. */
export const realmWords = (p: WorldPack) => {
  const s = structureOf(p);
  return {
    continent: s.lands.continent,
    island: s.lands.island,
    sea: s.lands.sea,
    polity: s.polities.word,
    faith: s.faiths.word,
    clergy: s.faiths.clergy,
  };
};

/**
 * The chokepoints of a region graph: each link whose loss would split the regions it joins
 * from each other (a bridge of the graph), as `[a, b]` with a < b, sorted.
 */
export function chokepoints(
  regions: readonly string[],
  links: readonly (readonly [string, string])[],
): [string, string][] {
  const adj = new Map<string, string[]>(regions.map((r) => [r, []]));
  const seen = new Set<string>();
  for (const [x, y] of links) {
    const [a, b] = x < y ? [x, y] : [y, x];
    if (a === b || seen.has(`${a}|${b}`) || !adj.has(a) || !adj.has(b))
      continue;
    seen.add(`${a}|${b}`);
    adj.get(a)?.push(b);
    adj.get(b)?.push(a);
  }
  const order = new Map<string, number>();
  const low = new Map<string, number>();
  const out: [string, string][] = [];
  let t = 0;
  for (const root of [...regions].sort()) {
    if (order.has(root)) continue;
    const stack: { v: string; parent: string | null; i: number }[] = [
      { v: root, parent: null, i: 0 },
    ];
    order.set(root, t);
    low.set(root, t++);
    while (stack.length) {
      const top = stack[stack.length - 1] as {
        v: string;
        parent: string | null;
        i: number;
      };
      const next = (adj.get(top.v) ?? [])[top.i++];
      if (next === undefined) {
        stack.pop();
        const up = stack[stack.length - 1];
        if (up) {
          low.set(up.v, Math.min(low.get(up.v) ?? 0, low.get(top.v) ?? 0));
          if ((low.get(top.v) ?? 0) > (order.get(up.v) ?? 0))
            out.push(up.v < top.v ? [up.v, top.v] : [top.v, up.v]);
        }
      } else if (next === top.parent) continue;
      else if (order.has(next))
        low.set(top.v, Math.min(low.get(top.v) ?? 0, order.get(next) ?? 0));
      else {
        order.set(next, t);
        low.set(next, t++);
        stack.push({ v: next, parent: top.v, i: 0 });
      }
    }
  }
  return out.sort((x, y) => cmp(x.join("|"), y.join("|")));
}

/** The names an atlas gives (polities, faiths, lands and seas), with their ids: the GM's words. */
export const realmNames = (d: AtlasDoc) => [
  ...d.polities.map((p) => ({ id: p.id, name: p.name })),
  ...d.faiths.map((f) => ({ id: f.id, name: f.name })),
  ...d.lands.map((l) => ({ id: l.id, name: l.name })),
  ...d.seas.map((x) => ({ id: x.id, name: x.name })),
];
