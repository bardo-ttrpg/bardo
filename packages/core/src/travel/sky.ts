import type { EngineState } from "../state.ts";
import { type WeatherNow, type WorldData, weatherAt } from "../world/view.ts";
import { weatherText } from "../world/weather.ts";
import { setWeatherAt } from "./skies.ts";

/**
 * The weather at a place at a minute: what the GM set there (`bardo weather set`), else the
 * generated world's (world/weather.ts), else none known (fair). The one source route, travel,
 * move and the weather views read.
 */
export function skyAt(
  world: WorldData,
  engine: Pick<EngineState, "weather">,
  place: string,
  minute: number,
): WeatherNow | null {
  const set = setWeatherAt(engine.weather, place, minute);
  if (set !== null) {
    const def = Object.hasOwn(world.pack.weather.kinds, set)
      ? world.pack.weather.kinds[set]
      : undefined;
    return {
      name: set,
      text: def?.text ?? weatherText(set, world.pack),
      travelPercent: def?.speed ?? 100,
    };
  }
  return weatherAt(world, place, minute);
}
