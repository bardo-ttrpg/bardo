import { slugify } from "../campaign/path.ts";
import { isRefusal } from "../errors.ts";
import { elementAt } from "../guards.ts";
import { languageOf } from "../languages/lexicon.ts";
import type { CalendarDef } from "../time/calendar.ts";
import {
  type AtlasDoc,
  type AtlasFaith,
  type AtlasPolity,
  type AtlasRelation,
  atlasId,
  atlasRng,
  biomeTerrain,
  fillForm,
  layout,
  relationOf,
} from "./atlas.ts";
import { makeName, personName, regionCulture } from "./culture.ts";
import { entityId, materialize, type SeedRng, type WorldDna } from "./dna.ts";
import { type EconomyProfile, settlementEconomy } from "./economy.ts";
import {
  type Canon,
  EMPTY_CANON,
  expandRegion,
  type Link,
  type Place,
  wayFor,
} from "./geography.ts";
import {
  foundingId,
  type HistoryEvent,
  MAX_YEAR,
  regionHistory,
} from "./history.ts";
import { suggestNames } from "./naming.ts";
import type { WorldPack } from "./pack.ts";
import { type HistoryRole, historyKind, structureOf } from "./structure.ts";
import type { WorldPlace, WorldRoute } from "./worldFiles.ts";

/** The generators of a deep world (bardo.json `world.version` 2): the old ones and the atlas. */
export const DEEP_GENERATORS = {
  place: 2,
  route: 1,
  economy: 1,
  history: 1,
  culture: 1,
  atlas: 1,
} as const;

export const deepDna = (seed: string): WorldDna => ({
  seed,
  generators: { ...DEEP_GENERATORS },
  constraints: {},
});

/** A campaign id for a generated name: its slug and a piece of its generated id. */
export const campaignIdOf = (
  name: string,
  internal: string,
  taken: Set<string>,
  fallback: string,
) => {
  const stem = (slugify(name) ?? fallback).slice(0, 48).replace(/-+$/, "");
  const hex = internal.slice(internal.indexOf("_") + 1);
  for (const n of [6, 10, 20]) {
    const id = `${stem}-${hex.slice(0, n)}`;
    if (!taken.has(id)) {
      taken.add(id);
      return id;
    }
  }
  throw new Error("generated ids collide");
};

export const worldPlaceOf = (
  x: Place,
  id: (x: string) => string,
): WorldPlace => ({
  id: id(x.id),
  kind: x.kind,
  ...(x.type === undefined ? {} : { type: x.type }),
  parent: x.parent === null ? null : id(x.parent),
  terrain: x.terrain,
  name: x.name,
});

export const routeOf = (l: Link, id: (x: string) => string): WorldRoute => {
  const x = id(l.a);
  const y = id(l.b);
  const [a, b]: [string, string] = x <= y ? [x, y] : [y, x];
  return { a, b, mode: l.mode, crossing: l.crossing, stages: l.stages };
};

export interface DeepWorld {
  readonly places: readonly WorldPlace[];
  readonly routes: readonly WorldRoute[];
  readonly history: readonly HistoryEvent[];
  readonly markets: readonly EconomyProfile[];
  readonly regions: readonly {
    readonly id: string;
    readonly first: string | null;
  }[];
  readonly atlas: AtlasDoc;
}

/**
 * A name a people gives one born in a region, from its own seed: the people's naming, else the
 * region's sounds. A ruler (`plain`) takes a name with no title, trade or nickname of its own,
 * since the polity gives the title.
 */
export function bornName(
  dna: WorldDna,
  pack: WorldPack,
  people: string | null,
  regionKey: string,
  key: string,
  plain: boolean,
): string {
  const def =
    people !== null && pack.peoples && Object.hasOwn(pack.peoples, people)
      ? pack.peoples[people]
      : undefined;
  if (people !== null && def) {
    const r = atlasRng(dna, ["born", regionKey, key]);
    const extra = [
      ...(def.titles ?? []),
      ...(def.trades ?? []),
      ...(def.nicknames ?? []),
    ].map((w) => w.toLowerCase());
    for (const status of Object.keys(def.forms)) {
      const s = suggestNames(
        pack,
        {
          people,
          status,
          family: null,
          parent: null,
          place: null,
          count: plain ? 4 : 1,
        },
        new Set(),
        { int: (n) => r.int(n) },
      );
      if (isRefusal(s)) continue;
      const name = s.names.find(
        (n) =>
          !plain ||
          (!/ (the|of) /i.test(n) &&
            !n
              .toLowerCase()
              .split(/[\s-]+/)
              .some((w) => extra.includes(w))),
      );
      if (name) return name;
      if (!plain) break;
    }
  }
  return personName(dna, regionKey, key, pack);
}

const sample = (rng: SeedRng, items: readonly string[], n: number) => {
  const pool = [...new Set(items)];
  const out: string[] = [];
  while (out.length < n && pool.length)
    out.push(elementAt(pool.splice(rng.int(pool.length), 1), 0));
  return out;
};

/**
 * A deep world of `n` regions (world/atlas.ts has the model): each region as the old generator
 * makes it (same ids and names), its terrain from the biome model, linked to its neighbours by
 * land (a border and a road between their first settlements) and by sea; with its lands, seas,
 * polities, faiths and peoples, and a history dated on `calendar`.
 */
export function generateDeepWorld(
  seed: string,
  n: number,
  pack: WorldPack,
  calendar: CalendarDef | null,
): DeepWorld {
  const dna = deepDna(seed);
  const s = structureOf(pack);
  const lay = layout(dna, n, pack);
  const taken = new Set<string>();
  const ids = new Map<string, string>();
  const id = (internal: string) => ids.get(internal) ?? internal;
  const places: WorldPlace[] = [];
  const routes: WorldRoute[] = [];
  const history: HistoryEvent[] = [];
  const markets: EconomyProfile[] = [];
  const regions: {
    id: string;
    internal: string;
    first: string | null;
    firstInternal: string | null;
    landmark: string | null;
    terrain: string;
  }[] = [];
  const founding = new Map<string, number>();
  for (const site of lay.sites) {
    const p = expandRegion(
      dna,
      EMPTY_CANON,
      site.ordinal,
      pack,
      biomeTerrain(dna, site, pack),
    );
    for (const x of p.places)
      ids.set(x.id, campaignIdOf(x.name, x.id, taken, x.kind));
    for (const x of p.places) places.push(worldPlaceOf(x, id));
    for (const l of p.links) routes.push(routeOf(l, id));
    const regionCanon: Canon = {
      places: Object.fromEntries(p.places.map((x) => [x.id, x])),
      links: {},
      noLink: [],
    };
    for (const e of regionHistory(dna, regionCanon)) {
      const role = e.kind as HistoryRole;
      if (role === "founded") founding.set(e.settlementId, e.year);
      history.push({
        ...e,
        kind: historyKind(pack, role),
        ...dated(dna, calendar, e.id),
        settlementId: id(e.settlementId),
        otherId: e.otherId === null ? null : id(e.otherId),
      });
    }
    for (const x of p.places)
      if (x.kind === "settlement") {
        const m = settlementEconomy(dna, regionCanon, x.id, pack);
        if (m) markets.push({ ...m.record, settlementId: id(x.id) });
      }
    const region = p.places.find((x) => x.kind === "region") as Place;
    const firstOf = (kind: Place["kind"]) =>
      p.places
        .filter((x) => x.kind === kind)
        .map((x) => x.id)
        .sort()[0] ?? null;
    const first = firstOf("settlement");
    const lm = firstOf("landmark");
    regions.push({
      id: id(region.id),
      internal: region.id,
      first: first === null ? null : id(first),
      firstInternal: first,
      landmark: lm === null ? null : id(lm),
      terrain: region.terrain,
    });
  }

  const regionLink = (o: number, t: number, sea: boolean) => {
    const a = regions[o];
    const b = regions[t];
    if (!a || !b) return;
    if (!sea) {
      const [lo, hi] = a.id < b.id ? [a.id, b.id] : [b.id, a.id];
      routes.push({
        a: lo,
        b: hi,
        mode: "border",
        crossing: "free",
        stages: 1,
      });
    }
    if (!a.first || !b.first) return;
    const [lo, hi] =
      a.first < b.first ? [a.first, b.first] : [b.first, a.first];
    const m = materialize<Link>(
      dna,
      {},
      "route",
      [lo, hi, sea ? "sea" : "land"],
      (rng) => ({
        id: "",
        a: lo,
        b: hi,
        mode: wayFor(pack, sea ? "sea" : "join"),
        crossing: sea ? "free" : landCrossing(pack, a.terrain, b.terrain, rng),
        stages: sea ? 8 + rng.int(17) : 4 + rng.int(5),
      }),
    );
    routes.push({
      a: lo,
      b: hi,
      mode: m.record.mode,
      crossing: m.record.crossing,
      stages: m.record.stages,
    });
  };
  for (const site of lay.sites) {
    for (const t of site.borders) regionLink(site.ordinal, t, false);
    for (const t of site.seas) regionLink(site.ordinal, t, true);
  }

  const cultureName = (o: number, path: readonly string[]) => {
    const r = regions[o];
    return makeName(
      regionCulture(dna, r?.internal ?? String(o), pack).record,
      atlasRng(dna, path),
    );
  };
  const atlasTaken = new Set<string>(taken);
  const lands = lay.lands.map((l, i) => {
    const name = cultureName(l.first, ["land", String(i)]);
    return {
      id: campaignIdOf(
        "",
        atlasId(dna, ["land", String(i)]),
        atlasTaken,
        "land",
      ),
      kind: l.kind,
      name,
    };
  });
  const seas = new Map<
    string,
    { id: string; a: string; b: string; name: string }
  >();
  for (const site of lay.sites)
    for (const t of site.seas) {
      const other = lay.sites[t];
      const la = lands[site.land];
      const lb = other ? lands[other.land] : undefined;
      if (!la || !lb) continue;
      const [a, b] = la.id < lb.id ? [la, lb] : [lb, la];
      const key = `${a.id}|${b.id}`;
      if (seas.has(key)) continue;
      const rng = atlasRng(dna, ["sea", a.id, b.id]);
      const name = fillForm(
        rng.pick(s.lands.seaForms),
        "name",
        cultureName(site.ordinal, ["sea-name", a.id, b.id]),
      );
      seas.set(key, {
        id: campaignIdOf(
          "",
          atlasId(dna, ["sea", a.id, b.id]),
          atlasTaken,
          "sea",
        ),
        a: a.id,
        b: b.id,
        name,
      });
    }

  const peopleOf = (o: number) => lay.sites[o]?.people ?? null;
  const faithIds: string[] = [];
  const polities: AtlasPolity[] = lay.polities.map((pol, i) => {
    const rng = atlasRng(dna, ["polity", String(i)]);
    // a form and its ruler's title go together (the pack lists them side by side)
    const form = rng.int(s.polities.forms.length);
    const name = fillForm(
      s.polities.forms[form] ?? "{name}",
      "name",
      cultureName(pol.seat, ["polity-name", String(i)]),
    );
    const seatRegion = regions[pol.seat];
    return {
      id: campaignIdOf(
        "",
        atlasId(dna, ["polity", String(i)]),
        atlasTaken,
        "polity",
      ),
      seat: seatRegion?.first ?? seatRegion?.id ?? "",
      title: s.polities.titles[form] ?? s.polities.titles[0] ?? "",
      ruler: bornName(
        dna,
        pack,
        peopleOf(pol.seat),
        seatRegion?.internal ?? "",
        `ruler-${i}`,
        true,
      ),
      faith: null,
      name,
    };
  });
  const gods = new Set<string>();
  const faiths: AtlasFaith[] = lay.faiths.map((f, j) => {
    const rng = atlasRng(dna, ["faith", String(j)]);
    const seatOrdinal = lay.polities[f.founder]?.seat ?? 0;
    const seat = regions[seatOrdinal];
    const principle = rng.next() < 0.3 ? rng.pick(s.faiths.principles) : null;
    const god =
      principle !== null && !gods.has(principle)
        ? principle
        : `${cultureName(seatOrdinal, ["god", String(j)])} ${rng.pick(s.faiths.deities)}`;
    gods.add(god);
    const name = fillForm(rng.pick(s.faiths.forms), "god", god);
    const month = calendar?.months.length ? rng.int(calendar.months.length) : 0;
    const monthDays = calendar?.months[month]?.days ?? 0;
    const day = monthDays ? 1 + rng.int(monthDays) : 1;
    const festivalName = fillForm(rng.pick(s.faiths.festivals), "god", god);
    const fid = campaignIdOf(
      "",
      atlasId(dna, ["faith", String(j)]),
      atlasTaken,
      "faith",
    );
    faithIds.push(fid);
    return {
      id: fid,
      god,
      tenets: sample(rng, s.faiths.tenets, 3),
      holy: [seat?.first, seat?.landmark].filter(
        (x): x is string => typeof x === "string",
      ),
      festival: monthDays
        ? {
            name: festivalName.slice(0, 100).trim(),
            month,
            day,
            days: Math.min(1 + rng.int(3), monthDays - day + 1),
          }
        : null,
      name,
    };
  });
  const politiesWithFaith = polities.map((p, i) => ({
    ...p,
    faith: faithIds[lay.polities[i]?.faith ?? -1] ?? null,
  }));

  const relations = new Map<string, AtlasRelation>();
  for (const site of lay.sites)
    for (const t of [...site.borders, ...site.seas]) {
      const a = politiesWithFaith[site.polity];
      const b = politiesWithFaith[lay.sites[t]?.polity ?? -1];
      if (!a || !b || a.id === b.id) continue;
      const [lo, hi] = a.id < b.id ? [a.id, b.id] : [b.id, a.id];
      if (!relations.has(`${lo}|${hi}`))
        relations.set(`${lo}|${hi}`, {
          a: lo,
          b: hi,
          attitude: relationOf(dna, lo, hi),
        });
    }

  const peoples = new Map<
    string,
    { id: string; homeland: string; spread: string[]; tongue: string }
  >();
  for (const site of lay.sites) {
    const r = regions[site.ordinal];
    if (!site.people || !r) continue;
    const p = peoples.get(site.people);
    if (!p)
      peoples.set(site.people, {
        id: site.people,
        homeland: r.id,
        spread: [],
        tongue: languageOf(pack, site.people)?.name ?? site.people,
      });
    else p.spread.push(r.id);
  }

  const internalOf = new Map([...ids].map(([k, v]) => [v, k]));
  const foundedIn = (campaign: string) =>
    founding.get(internalOf.get(campaign) ?? "") ?? null;
  const add = (
    role: HistoryRole,
    path: readonly string[],
    where: string | null,
    other: string,
    span: number,
  ) => {
    if (where === null) return;
    const internal = internalOf.get(where);
    const year0 = foundedIn(where);
    if (internal === undefined || year0 === null) return;
    const hid = entityId(dna, "history", path);
    const year = year0 + 1 + atlasRng(dna, ["year", ...path]).int(span);
    if (year > MAX_YEAR) return;
    history.push({
      id: hid,
      kind: historyKind(pack, role),
      year,
      ...dated(dna, calendar, hid),
      settlementId: where,
      otherId: other,
      causes: [foundingId(dna, internal)],
    });
  };
  for (const r of relations.values())
    if (r.attitude === "hostile" || r.attitude === "unfriendly") {
      const a = politiesWithFaith.find((p) => p.id === r.a);
      if (a) add("war", ["war", r.a, r.b], a.seat, r.b, 300);
    }
  for (const f of faiths)
    add("faith", ["faith", f.id], f.holy[0] ?? null, f.id, 300);
  for (const site of lay.sites)
    if (site.migrated && site.people)
      add(
        "migration",
        ["migration", String(site.ordinal)],
        regions[site.ordinal]?.first ?? null,
        site.people,
        200,
      );

  const atlas: AtlasDoc = {
    lands,
    seas: [...seas.values()],
    regions: lay.sites.map((site) => ({
      id: regions[site.ordinal]?.id ?? "",
      land: lands[site.land]?.id ?? "",
      lat: Math.round(site.y * 90),
      band: site.band,
      height: site.height,
      polity: politiesWithFaith[site.polity]?.id ?? "",
      people: site.people,
    })),
    polities: politiesWithFaith,
    relations: [...relations.values()],
    faiths,
    peoples: [...peoples.values()],
  };
  return {
    places,
    routes,
    history: beforeNow(history, calendar).sort(
      (a, b) => a.year - b.year || (a.id < b.id ? -1 : 1),
    ),
    markets,
    regions: regions.map((r) => ({ id: r.id, first: r.first })),
    atlas,
  };
}

/** A history event's month and day on the calendar, from its own seed. */
function dated(dna: WorldDna, calendar: CalendarDef | null, eventId: string) {
  if (!calendar || calendar.months.length === 0) return {};
  const rng = atlasRng(dna, ["date", eventId]);
  const month = rng.int(calendar.months.length);
  const days = calendar.months[month]?.days ?? 1;
  return { month, day: 1 + rng.int(days) };
}

/**
 * How the way between two neighbouring regions crosses their border: the pack's crossing of
 * either terrain (ferry, then pass, then ford), else a bridge one time in four, else free.
 */
function landCrossing(
  pack: WorldPack,
  a: string,
  b: string,
  rng: SeedRng,
): "free" | "ford" | "bridge" | "ferry" | "pass" {
  const has = (c: string) =>
    [a, b].some((t) => pack.terrains[t]?.crossing === c);
  if (has("ferry")) return "ferry";
  if (has("pass")) return "pass";
  if (has("ford")) return "ford";
  return rng.int(4) === 0 ? "bridge" : "free";
}

/**
 * The history before the calendar's first year: an event in or after it, and every event caused by
 * one left out, are left out (a campaign's own calendar may start before year 1000).
 */
function beforeNow(
  events: readonly HistoryEvent[],
  calendar: CalendarDef | null,
): HistoryEvent[] {
  if (!calendar) return [...events];
  let kept = events.filter((e) => e.year < calendar.start.year);
  for (let changed = true; changed; ) {
    const ids = new Set(kept.map((e) => e.id));
    const next = kept.filter((e) => e.causes.every((c) => ids.has(c)));
    changed = next.length !== kept.length;
    kept = next;
  }
  return kept;
}
