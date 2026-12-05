import { isRecord } from "../guards.ts";
import { type EventLine, undoneSeqs } from "../log/events.ts";
import { eventSpecOf } from "../log/registry.ts";
import { stockPercent } from "../sim/stock.ts";
import { simTuning } from "../sim/tuning.ts";
import {
  type CalendarDef,
  minutesPerDay,
  moonPhases,
  seasonAt,
  toDate,
} from "../time/calendar.ts";
import { type SetWeather, setWeatherAt } from "../travel/skies.ts";
import type { Lens } from "../views/lens.ts";
import type { Entity } from "../world.ts";
import type { AtlasDoc } from "./atlas.ts";
import {
  type EconomyProfile,
  festivalPercent,
  priceAt,
  priceAtSeason,
  pricesOf,
} from "./economy.ts";
import { type Festival, festivalOn, nextFestival } from "./festivals.ts";
import type { HistoryEvent } from "./history.ts";
import type { WorldPack } from "./pack.ts";
import { eraIn, historyDate, historyText, realmReport } from "./realmView.ts";
import {
  EVENT_WINDOWS,
  eventPercent,
  recentEvents,
  type SimEvent,
} from "./simulation.ts";
import { climateIn, weatherOn, weatherText } from "./weather.ts";
import { effectivePlace, followsRoutine } from "./whereabouts.ts";
import { moonName, signText } from "./words.ts";
import type { GeographyDoc, WorldPlace } from "./worldFiles.ts";

/** The world data of a campaign, as the CLI loaded it. A file that is missing is null. */
export interface WorldData {
  readonly seed: string | null;
  readonly pack: WorldPack;
  readonly calendar: CalendarDef | null;
  readonly geography: GeographyDoc | null;
  readonly markets: readonly EconomyProfile[] | null;
  readonly history: readonly HistoryEvent[] | null;
  /** A deep world's atlas (absent or null for an older world). */
  readonly atlas?: AtlasDoc | null;
  readonly minutesPerStage: number;
  /**
   * Each market's stock off its usual, by good (module simulation, the engine state's): with it,
   * prices follow stock and the window events are no more (the world's ticks make them). Absent
   * while the simulation is off: prices as before.
   */
  readonly stock?: Readonly<Record<string, Readonly<Record<string, number>>>>;
}

/** Whether the campaign has world data at all (a seed): without it, no world line. */
export const hasWorld = (w: WorldData) => w.seed !== null;

/** Days since the campaign started (the clock's day, 0-based): weather and markets count by it. */
export const dayOf = (w: Pick<WorldData, "calendar">, minute: number) =>
  Math.floor(minute / minutesPerDay(w.calendar));

interface WorldIndex {
  readonly geo: ReadonlyMap<string, WorldPlace>;
  readonly region: Map<string, string | null>;
  readonly markets: ReadonlyMap<string, EconomyProfile>;
  readonly byRegion: Map<string, EconomyProfile[]>;
}
const indexes = new WeakMap<WorldData, WorldIndex>();
function indexOf(w: WorldData): WorldIndex {
  let ix = indexes.get(w);
  if (!ix) {
    ix = {
      geo: new Map((w.geography?.places ?? []).map((p) => [p.id, p])),
      region: new Map(),
      markets: new Map((w.markets ?? []).map((m) => [m.settlementId, m])),
      byRegion: new Map(),
    };
    indexes.set(w, ix);
    for (const m of w.markets ?? []) {
      const r = regionOfPlace(w, m.settlementId);
      if (r === null) continue;
      ix.byRegion.set(r, [...(ix.byRegion.get(r) ?? []), m]);
    }
  }
  return ix;
}

/** The region a place of the world map is in, or null (a hand-made place). */
export function regionOfPlace(w: WorldData, id: string): string | null {
  const ix = indexOf(w);
  const known = ix.region.get(id);
  if (known !== undefined) return known;
  let found: string | null = null;
  const seen = new Set<string>();
  for (
    let c = ix.geo.get(id);
    c && !seen.has(c.id);
    c = c.parent ? ix.geo.get(c.parent) : undefined
  ) {
    if (c.kind === "region") {
      found = c.id;
      break;
    }
    seen.add(c.id);
  }
  ix.region.set(id, found);
  return found;
}

export interface WeatherNow {
  readonly name: string;
  readonly text: string;
  readonly travelPercent: number;
}

/**
 * The weather at a place at a minute: the one reader (scene's world line, world, the GM's report
 * and forecast, route, move and travel; review m14 P2-4). What the GM set there (`bardo weather
 * set`, the engine's `weather`) holds over the world's own; without either, none is known (fair).
 */
export function weatherAt(
  w: WorldData,
  set: readonly SetWeather[] | undefined,
  placeId: string,
  minute: number,
): WeatherNow | null {
  const kind = setWeatherAt(set, placeId, minute);
  if (kind !== null) {
    const def = Object.hasOwn(w.pack.weather.kinds, kind)
      ? w.pack.weather.kinds[kind]
      : undefined;
    return {
      name: kind,
      text: def?.text ?? weatherText(kind, w.pack),
      travelPercent: def?.speed ?? 100,
    };
  }
  return generatedWeather(w, placeId, minute);
}

/** The generated world's weather at a place. A place off the world map is mild, in the world's own seed. */
function generatedWeather(
  w: WorldData,
  placeId: string,
  minute: number,
): WeatherNow | null {
  if (w.seed === null) return null;
  const geo = indexOf(w).geo.get(placeId);
  const date = w.calendar ? toDate(w.calendar, minute) : null;
  const season = w.calendar && date ? (seasonAt(w.calendar, date) ?? "") : "";
  const climate = climateIn(geo?.terrain ?? "", season, w.pack);
  const region = regionOfPlace(w, placeId) ?? w.seed;
  const r = weatherOn(region, placeId, dayOf(w, minute), climate, w.pack);
  if (!r.ok) return null;
  return {
    name: r.weather.kind,
    text: weatherText(r.weather.kind, w.pack),
    travelPercent: r.weather.travelPercent,
  };
}

/**
 * The faiths practised at places (review m17 P2-3): the faith of each place's region's polity,
 * and each faith one of whose holy places is among them or among `holyKnown`.
 */
export function faithsAt(
  w: WorldData,
  places: Iterable<string>,
  holyKnown: Iterable<string> = [],
): ReadonlySet<string> {
  const atlas = w.atlas;
  if (!atlas) return new Set();
  const here = [...places];
  const known = new Set([...here, ...holyKnown]);
  const out = new Set<string>();
  for (const p of here) {
    const region = regionOfPlace(w, p);
    const polity = atlas.regions.find((r) => r.id === region)?.polity;
    const faith = atlas.polities.find((x) => x.id === polity)?.faith;
    if (faith) out.add(faith);
  }
  for (const f of atlas.faiths)
    if (f.holy.some((h) => known.has(h))) out.add(f.id);
  return out;
}

/** The feasts of a deep world's faiths: those in `faiths`, or every one (null, the GM's). */
export const holyDays = (w: WorldData, faiths: ReadonlySet<string> | null) =>
  (w.atlas?.faiths ?? []).flatMap((f) =>
    f.festival && (faiths === null || faiths.has(f.id)) ? [f.festival] : [],
  );

/**
 * The festival on the date of a minute (it needs a calendar with seasons): the seasons' festival,
 * or the feast of a faith in `faiths` (null: any, the GM's).
 */
export function festivalAt(
  w: WorldData,
  minute: number,
  faiths: ReadonlySet<string> | null,
): Festival | null {
  if (w.seed === null || !w.calendar) return null;
  const date = toDate(w.calendar, minute);
  return date
    ? festivalOn(w.calendar, w.seed, date, w.pack, holyDays(w, faiths))
    : null;
}

export function nextFestivalAt(
  w: WorldData,
  minute: number,
  faiths: ReadonlySet<string> | null,
) {
  if (w.seed === null || !w.calendar) return null;
  const date = toDate(w.calendar, minute);
  return date
    ? nextFestival(w.calendar, w.seed, date, w.pack, holyDays(w, faiths))
    : null;
}

const marketsOf = (w: WorldData, region: string) =>
  indexOf(w).byRegion.get(region) ?? [];

/**
 * The offscreen events that still matter on the day of `minute`, region by region. None while the
 * world simulates: its ticks make shortages, gluts and caravans, which are the GM's until perceived.
 */
export function recentAt(w: WorldData, minute: number): SimEvent[] {
  if (w.seed === null || w.stock !== undefined) return [];
  const regions = (w.geography?.places ?? []).filter(
    (p) => p.kind === "region",
  );
  return regions.flatMap((r) =>
    recentEvents(r.id, marketsOf(w, r.id), dayOf(w, minute), w.pack),
  );
}

/** A market's prices today: season, recent offscreen events and a festival included. */
export function pricesAt(
  w: WorldData,
  placeId: string,
  minute: number,
): { good: string; price: number }[] | null {
  if (w.seed === null) return null;
  const profile = indexOf(w).markets.get(placeId);
  if (!profile) return null;
  const region = regionOfPlace(w, placeId);
  const day = dayOf(w, minute);
  const stock = w.stock;
  const events =
    region && stock === undefined
      ? recentEvents(region, marketsOf(w, region), day, w.pack)
      : [];
  const tuning = simTuning(w.pack.simulation);
  const date = w.calendar ? toDate(w.calendar, minute) : null;
  const seasons = w.calendar?.seasons ?? [];
  const season =
    w.calendar && date && seasons.length >= 2
      ? {
          index: seasons.findLastIndex((s) => s.startDay <= date.dayOfYear),
          count: seasons.length,
        }
      : undefined;
  return pricesOf(profile, w.pack, {
    ...(season && season.index >= 0 ? { season } : {}),
    eventPct: (good) =>
      stock === undefined
        ? eventPercent(events, placeId, good, day)
        : // the next unit's price: what a buy of one charges (sim/stock.ts tradeLot)
          stockPercent(
            profile,
            good,
            (stock[placeId]?.[good] ?? 0) - 1,
            tuning,
          ),
    festival: festivalAt(w, minute, faithsAt(w, [placeId])) !== null,
  });
}

/**
 * One good's price at a market as a function of the stock off its usual, while the world
 * simulates (the same reckoning as pricesAt, its stock left free): what trades are priced along.
 * Null without a market, or while the world does not simulate.
 */
export function priceCurve(
  w: WorldData,
  placeId: string,
  minute: number,
  good: string,
): ((off: number) => number) | null {
  if (w.seed === null || w.stock === undefined) return null;
  const profile = indexOf(w).markets.get(placeId);
  if (!profile) return null;
  const date = w.calendar ? toDate(w.calendar, minute) : null;
  const seasons = w.calendar?.seasons ?? [];
  const index =
    w.calendar && date && seasons.length >= 2
      ? seasons.findLastIndex((s) => s.startDay <= date.dayOfYear)
      : -1;
  const base =
    index >= 0
      ? priceAtSeason(profile, good, index, seasons.length, w.pack)
      : priceAt(profile, good, w.pack);
  const fest = festivalPercent(
    good,
    festivalAt(w, minute, faithsAt(w, [placeId])) !== null,
    w.pack,
  );
  const tuning = simTuning(w.pack.simulation);
  return (off) =>
    Math.max(
      1,
      Math.round(
        (base * stockPercent(profile, good, off, tuning) * fest) / 10000,
      ),
    );
}

/** NPCs that stand at a place now because their routine puts them there. */
export function presentByRoutine(
  entities: ReadonlyMap<string, Entity>,
  calendar: CalendarDef | null,
  placeId: string,
  minute: number,
): string[] {
  return [...entities.values()]
    .filter(
      (e) =>
        followsRoutine(e) &&
        effectivePlace(e, entities, calendar, minute) === placeId,
    )
    .map((e) => e.header.id)
    .sort();
}

/** One place's world line: weather, festival, prices and who is there by routine. */
export interface WorldLine {
  readonly place: string;
  readonly weather: WeatherNow | null;
  readonly festival: string | null;
  readonly prices: readonly { good: string; price: number }[] | null;
  readonly present: readonly string[];
}

/**
 * A place's world line as the view names things. Without the exploration module the weather does
 * not slow travel, so the line gives no travel percent (#77).
 */
export const worldLineView = (lens: Lens, l: WorldLine, travel = true) => ({
  place: lens.display(l.place),
  weather:
    l.weather === null
      ? null
      : travel
        ? l.weather
        : { name: l.weather.name, text: l.weather.text },
  festival: l.festival,
  prices: l.prices,
  present: l.present.map((id) => lens.display(id)),
});
export type WorldLineView = ReturnType<typeof worldLineView>;

export function worldLine(
  w: WorldData,
  entities: ReadonlyMap<string, Entity>,
  placeId: string,
  minute: number,
  set: readonly SetWeather[] | undefined,
): WorldLine | null {
  if (!hasWorld(w)) return null;
  return {
    place: placeId,
    weather: weatherAt(w, set, placeId, minute),
    festival: festivalAt(w, minute, faithsAt(w, [placeId]))?.name ?? null,
    prices: pricesAt(w, placeId, minute),
    present: presentByRoutine(entities, w.calendar, placeId, minute),
  };
}

/**
 * The places a party member has visited: where a move or travel event the member witnessed
 * started, passed through and ended.
 */
export function visitedPlaces(
  events: readonly EventLine[],
  party: readonly string[],
): Set<string> {
  const out = new Set<string>();
  const undone = undoneSeqs(events);
  for (const e of events) {
    if (undone.has(e.seq) || eventSpecOf(e)?.visits !== true) continue;
    const d = e.data;
    const witnesses = Array.isArray(d.witnesses) ? d.witnesses : [];
    if (!witnesses.some((x) => typeof x === "string" && party.includes(x)))
      continue;
    const add = (x: unknown) => {
      if (typeof x === "string") out.add(x);
    };
    add(d.to);
    if (typeof d.from === "string") add(d.from);
    else if (typeof d.from === "object" && d.from !== null)
      for (const [who, p] of Object.entries(d.from))
        if (party.includes(who)) add(p);
    if (Array.isArray(d.legs))
      for (const l of d.legs)
        if (isRecord(l)) {
          add(l.from);
          add(l.to);
        }
  }
  return out;
}

export interface OffscreenShown {
  readonly place: string;
  readonly kind: string;
  readonly good: string;
  readonly text: string;
  readonly window: number;
}

const shownEvent = (w: WorldData, e: SimEvent): OffscreenShown => ({
  place: e.settlementId,
  kind: e.kind,
  good: e.good,
  text: signText(e.kind, e.good, w.pack),
  window: e.window,
});

/** Recent offscreen events at the given places only. */
export const offscreenAt = (
  w: WorldData,
  minute: number,
  places: ReadonlySet<string>,
) =>
  recentAt(w, minute)
    .filter((e) => places.has(e.settlementId))
    .map((e) => shownEvent(w, e));

/**
 * The date as bardo world reports it: moon, season and the next festival, of the seasons' and
 * of the feasts of `faiths` (null: every faith's, the GM's).
 */
export function dateFacts(
  w: WorldData,
  minute: number,
  faiths: ReadonlySet<string> | null,
) {
  const date = w.calendar ? toDate(w.calendar, minute) : null;
  const moons =
    w.calendar && date
      ? moonPhases(w.calendar, date).map((m) => ({
          name: m.name,
          phase: moonName(m.phase, w.pack),
        }))
      : [];
  const next = nextFestivalAt(w, minute, faiths);
  return {
    day: dayOf(w, minute) + 1,
    season: w.calendar && date ? seasonAt(w.calendar, date) : null,
    /** The moon's phase, or each moon's ("the Silver Moon: full moon; ..."), or null for none. */
    moon: moons.length
      ? moons
          .map((m) => (m.name === null ? m.phase : `${m.name}: ${m.phase}`))
          .join("; ")
      : null,
    moons,
    festival: festivalAt(w, minute, faiths)?.name ?? null,
    nextFestival: next
      ? { name: next.festival.name, daysUntil: next.daysUntil }
      : null,
  };
}

/** The GM's full report: the world map, history by era, every market and a forecast. */
export function gmReport(
  w: WorldData,
  entities: ReadonlyMap<string, Entity>,
  partyPlaces: readonly string[],
  minute: number,
  set: readonly SetWeather[] | undefined,
) {
  const geo = w.geography?.places ?? [];
  const nameOf = (id: string) =>
    entities.get(id)?.header.name ??
    geo.find((p) => p.id === id)?.name ??
    w.atlas?.polities.find((p) => p.id === id)?.name ??
    w.atlas?.faiths.find((f) => f.id === id)?.name ??
    w.pack.peoples?.[id]?.name ??
    id;
  const regions = geo
    .filter((p) => p.kind === "region")
    .map((r) => ({
      id: r.id,
      name: r.name,
      terrain: r.terrain,
      places: geo
        .filter(
          (p) =>
            (p.kind === "settlement" || p.kind === "landmark") &&
            regionOfPlace(w, p.id) === r.id,
        )
        .map((p: WorldPlace) => ({
          id: p.id,
          name: nameOf(p.id),
          kind: p.kind,
          terrain: p.terrain,
          subregion: p.parent === null ? null : nameOf(p.parent),
        })),
    }));
  const routes = (w.geography?.routes ?? [])
    .filter((r) => r.mode !== "border")
    .map((r) => ({
      a: r.a,
      b: r.b,
      mode: r.mode,
      crossing: r.crossing,
      minutes: r.stages * w.minutesPerStage,
    }));
  const eras: {
    era: string;
    events: {
      year: number;
      date: string;
      kind: string;
      text: string;
      settlement: string;
      other: string | null;
    }[];
  }[] = [];
  for (const e of w.history ?? []) {
    const era = eraIn(e.year, w.calendar, w.pack);
    let bucket = eras.at(-1);
    if (bucket?.era !== era) {
      bucket = { era, events: [] };
      eras.push(bucket);
    }
    bucket.events.push({
      year: e.year,
      date: historyDate(e, w.calendar),
      kind: e.kind,
      text: historyText(e, w.pack, nameOf),
      settlement: e.settlementId,
      other: e.otherId,
    });
  }
  const markets = (w.markets ?? []).map((m) => ({
    settlement: m.settlementId,
    size: m.size,
    produces: m.produces,
    needs: m.needs,
    prices: pricesAt(w, m.settlementId, minute) ?? [],
  }));
  const here = partyPlaces[0] ?? null;
  const day = dayOf(w, minute);
  const forecast =
    here === null
      ? []
      : Array.from({ length: 7 }, (_, i) => ({
          day: day + i + 1,
          weather: weatherAt(
            w,
            set,
            here,
            (day + i) * minutesPerDay(w.calendar),
          ),
        }));
  const npcs = [...entities.values()]
    .filter((e) => e.header.kind === "npc")
    .map((e) => ({
      id: e.header.id,
      at: e.header.at,
      now: effectivePlace(e, entities, w.calendar, minute),
      routine: e.header.routine !== undefined,
      pinned: e.header.pinned === true,
    }));
  return {
    regions,
    routes,
    history: eras,
    markets,
    forecast,
    npcs,
    events: recentAt(w, minute).map((e) => shownEvent(w, e)),
    windows: EVENT_WINDOWS,
    realm: w.atlas
      ? realmReport(w.atlas, w.geography, w.pack, w.calendar, entities, nameOf)
      : null,
  };
}
