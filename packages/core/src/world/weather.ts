// Weather of one place on one day, decided from a seed and never stored, ported from the old
// world/weather.ts; kinds, chances and words come from the pack. The same (region, place, day,
// climate) always gives the same weather, so past days replay. It is narration material:
// nothing enforces it, and travel speed is a percentage the agent may apply.
import { MAX_CLOCK } from "../state.ts";
import { rngFrom, subSeed, type WorldDna } from "./dna.ts";
import type { Climate, WorldPack } from "./pack.ts";

export const MAX_FORECAST_DAYS = 31;
const MIN_MINUTES_PER_DAY = 60; // a calendar day is 1 to 100 hours

export interface Weather {
  readonly kind: string;
  readonly travelPercent: number; // share of normal travel speed
  readonly effectiveClimate: Climate; // the climate the day has
}

// The clock reaches MAX_CLOCK minutes, and the shortest day a calendar allows is one hour, so
// the last day is MAX_CLOCK / 60; a forecast looks up to MAX_FORECAST_DAYS past it (M3 fix 5).
export const MAX_DAY =
  Math.floor(MAX_CLOCK / MIN_MINUTES_PER_DAY) + MAX_FORECAST_DAYS;

// Climate from terrain alone: the pack's terrain climate; an unknown terrain is mild.
const climateOfTerrain = (terrain: string, pack: WorldPack): Climate =>
  pack.terrains[terrain]?.climate ?? "mild";

// With the season: a chilling season (the pack's chillSeasons, any case) makes a mild place
// cold; other climates stay.
export const chillInWinter = (
  climate: Climate,
  season: string,
  pack: WorldPack,
): Climate =>
  climate === "mild" &&
  pack.weather.chillSeasons.some(
    (s) => s.trim().toLowerCase() === season.trim().toLowerCase(),
  )
    ? "cold"
    : climate;
export const climateIn = (
  terrain: string,
  season: string,
  pack: WorldPack,
): Climate => chillInWinter(climateOfTerrain(terrain, pack), season, pack);

const dna = (regionId: string): WorldDna => ({
  seed: regionId,
  generators: { weather: 1 },
  constraints: {},
});

export type WeatherResult =
  | { ok: true; weather: Weather }
  | { ok: false; code: "BAD_DAY" | "BAD_CLIMATE" | "BAD_ID" };

export function weatherOn(
  regionId: string,
  placeId: string,
  day: number,
  climate: Climate,
  pack: WorldPack,
): WeatherResult {
  if (!Number.isSafeInteger(day) || day < 0 || day > MAX_DAY)
    return { ok: false, code: "BAD_DAY" };
  const table = Object.hasOwn(pack.weather.tables, climate)
    ? pack.weather.tables[climate]
    : undefined;
  if (!table) return { ok: false, code: "BAD_CLIMATE" };
  if (
    typeof regionId !== "string" ||
    typeof placeId !== "string" ||
    !regionId ||
    !placeId ||
    regionId.length > 128 ||
    placeId.length > 128
  )
    return { ok: false, code: "BAD_ID" };
  const rng = rngFrom(
    subSeed(dna(regionId), "weather", [placeId, String(day)]),
  );
  let roll = rng.int(100);
  let kind = table[0]?.[0] ?? "";
  for (const [k, w] of table) {
    kind = k;
    if (roll < w) break;
    roll -= w;
  }
  const def = pack.weather.kinds[kind];
  const effectiveClimate: Climate = def?.climate ?? climate;
  return {
    ok: true,
    weather: { kind, travelPercent: def?.speed ?? 100, effectiveClimate },
  };
}

// The next `days` days starting at `fromDay`, capped so a caller cannot ask for a huge range.
export function forecast(
  regionId: string,
  placeId: string,
  fromDay: number,
  days: number,
  climate: Climate,
  pack: WorldPack,
):
  | { ok: true; days: Weather[] }
  | {
      ok: false;
      code: "BAD_DAY" | "BAD_CLIMATE" | "BAD_ID" | "TOO_MANY_DAYS";
    } {
  if (!Number.isInteger(days) || days < 1 || days > MAX_FORECAST_DAYS)
    return { ok: false, code: "TOO_MANY_DAYS" };
  const out: Weather[] = [];
  for (let i = 0; i < days; i++) {
    const r = weatherOn(regionId, placeId, fromDay + i, climate, pack);
    if (!r.ok) return r;
    out.push(r.weather);
  }
  return { ok: true, days: out };
}

/** Plain words for a day's weather (the pack's text; an unknown kind reads as the first kind's). */
export const weatherText = (kind: string, pack: WorldPack): string =>
  (Object.hasOwn(pack.weather.kinds, kind)
    ? pack.weather.kinds[kind]?.text
    : undefined) ??
  Object.values(pack.weather.kinds)[0]?.text ??
  "";
