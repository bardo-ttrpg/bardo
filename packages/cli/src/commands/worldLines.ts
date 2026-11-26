import {
  CALENDAR_PATH,
  DEFAULT_PACK,
  type Entity,
  GEOGRAPHY_PATH,
  HISTORY_PATH,
  isModuleOn,
  type Lens,
  MARKETS_PATH,
  PACK_PATH,
  parsePack,
  placeOf,
  readWorld,
  type WorldData,
  type WorldLineView,
  worldLine,
  worldLineView,
} from "@bardo/core";
import { Effect } from "effect";
import type { Store } from "../store.ts";

export const loadWorld = (
  store: Store,
  readFile: Store["read"] | Store["readRaw"],
  opts: { readonly history: boolean },
) =>
  Effect.gen(function* () {
    const config = yield* store.config;
    // A module that is off keeps its files, but nothing shows them: without the world module
    // Bardo names from its built-in pack and adds no world line, without the calendar the
    // clock reads Day N, HH:MM.
    const world = isModuleOn(config, "world");
    const calendar = isModuleOn(config, "calendar")
      ? yield* readFile(CALENDAR_PATH)
      : null;
    const pack = world ? yield* readFile(PACK_PATH) : null;
    const geography = world ? yield* readFile(GEOGRAPHY_PATH) : null;
    const markets = world ? yield* readFile(MARKETS_PATH) : null;
    const history =
      world && opts.history ? yield* readFile(HISTORY_PATH) : null;
    return readWorld(
      { pack, calendar, geography, markets, history },
      world ? config.world : undefined,
    );
  });

export const worldLineText = (l: WorldLineView) =>
  `World at ${l.place.name}: ${[
    ...(l.weather
      ? [`${l.weather.text} (travel ${l.weather.travelPercent}%)`]
      : []),
    ...(l.festival ? [`${l.festival} today`] : []),
    ...(l.prices?.length
      ? [`prices ${l.prices.map((p) => `${p.good} ${p.price}`).join(", ")}`]
      : []),
    ...(l.present.length
      ? [`here by routine: ${l.present.map((p) => p.name).join(", ")}`]
      : []),
  ].join("; ")}.`;

export const placesOf = (
  ids: readonly string[],
  standing: ReadonlyMap<string, Entity>,
) => [
  ...new Set(
    ids.flatMap((id) => {
      const e = standing.get(id);
      const at = e ? placeOf(e, standing) : null;
      return at ? [at] : [];
    }),
  ),
];

export const worldLinesAt = (
  w: { world: WorldData; broken: boolean },
  standing: ReadonlyMap<string, Entity>,
  places: readonly string[],
  minute: number,
  lens: Lens,
) =>
  w.broken || w.world.seed === null
    ? []
    : places.flatMap((p) => {
        const l = worldLine(w.world, standing, p, minute);
        return l ? [worldLineView(lens, l)] : [];
      });

/**
 * The world pack the campaign's money and goods come from: its pack file when it reads, whether
 * the world module is on or not (a pack keeps its currencies with it off), else the built-in one.
 */
export const packOf = (store: Store) =>
  Effect.gen(function* () {
    const text = yield* store.readRaw(PACK_PATH);
    const parsed = text === null ? null : parsePack(text);
    return parsed?.ok ? parsed.pack : DEFAULT_PACK;
  });
