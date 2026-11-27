import { MAX_CLOCK_MINUTES } from "../state.ts";
import { rngFrom, subSeed, type WorldDna } from "./dna.ts";
import type { Climate, WorldPack } from "./pack.ts";
import { climateNames, structureOf } from "./structure.ts";

export const MAX_FORECAST_DAYS = 31;
const MIN_MINUTES_PER_DAY = 60;

export interface Weather {
  readonly kind: string;
  readonly travelPercent: number;
  readonly effectiveClimate: Climate;
}

export const MAX_DAY =
  Math.floor(MAX_CLOCK_MINUTES / MIN_MINUTES_PER_DAY) + MAX_FORECAST_DAYS;

const climateOfTerrain = (terrain: string, pack: WorldPack): Climate =>
  pack.terrains[terrain]?.climate ?? climateNames(pack)[0] ?? "mild";

export const chillInWinter = (
  climate: Climate,
  season: string,
  pack: WorldPack,
): Climate =>
  pack.weather.chillSeasons.some(
    (s) => s.trim().toLowerCase() === season.trim().toLowerCase(),
  )
    ? ((Object.hasOwn(structureOf(pack).climates, climate)
        ? structureOf(pack).climates[climate]?.chillsTo
        : undefined) ?? climate)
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
