import {
  CALENDAR_PATH,
  type Entity,
  GEOGRAPHY_PATH,
  HISTORY_PATH,
  type Lens,
  MARKETS_PATH,
  PACK_PATH,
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
    const calendar = yield* readFile(CALENDAR_PATH);
    const pack = yield* readFile(PACK_PATH);
    const geography = yield* readFile(GEOGRAPHY_PATH);
    const markets = yield* readFile(MARKETS_PATH);
    const history = opts.history ? yield* readFile(HISTORY_PATH) : null;
    return readWorld(
      { pack, calendar, geography, markets, history },
      config.world,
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
      const at = standing.get(id)?.header.at;
      return at && standing.get(at)?.header.kind === "place" ? [at] : [];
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
