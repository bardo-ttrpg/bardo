import type { EngineState } from "../state.ts";
import { type WeatherNow, type WorldData, weatherAt } from "../world/view.ts";

/** The weather at a place at a minute, in the engine's state (world/view.ts weatherAt, the one reader). */
export const skyAt = (
  world: WorldData,
  engine: Pick<EngineState, "weather">,
  place: string,
  minute: number,
): WeatherNow | null => weatherAt(world, engine.weather, place, minute);
