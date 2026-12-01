import type { CampaignConfig } from "../campaign/config.ts";
import { type Refusal, refuse } from "../errors.ts";
import { isModuleOn, moduleOffRefusal } from "../modules/enabled.ts";
import { type CalendarDef, minutesPerDay } from "../time/calendar.ts";
import { MAX_SET_WEATHER } from "../travel/skies.ts";
import type { WorldPack } from "../world/pack.ts";
import { peopleAt } from "../world/perception.ts";
import { MAX_FORECAST_DAYS } from "../world/weather.ts";
import { standingAt } from "../world/whereabouts.ts";
import type { CommitContext, Entity } from "../world.ts";
import { engineOf, type Plan, plan } from "./plan.ts";

export interface WeatherSetOutput {
  readonly kind: string;
  readonly text: string;
  readonly travelPercent: number;
  /** The places it holds at; null: everywhere. */
  readonly at: readonly string[] | null;
  readonly from: number;
  readonly until: number;
  /** Who saw it turn: everyone standing under that sky. */
  readonly witnesses: readonly string[];
}

/**
 * `bardo weather set`: the weather turns to one of the pack's kinds, at some places or everywhere,
 * for a span (a day when none is given). It holds over the world's own weather (travel/sky.ts)
 * until the span ends, and undo takes it back with the engine state. Whoever stands under that
 * sky sees it turn; a change where no party character stands is the GM's alone (it takes no
 * --gm: the sky is no secret to those under it).
 */
export function decideWeatherSet(
  input: {
    readonly kind: string;
    readonly at: readonly string[];
    /** The span in minutes; null: one day. */
    readonly span: number | null;
  },
  world: {
    readonly config: CampaignConfig;
    readonly entities: ReadonlyMap<string, Entity>;
    readonly calendar: CalendarDef | null;
    readonly pack: WorldPack;
  },
  ctx: CommitContext,
): Plan<WeatherSetOutput> | Refusal {
  if (!isModuleOn(world.config, "exploration"))
    return moduleOffRefusal("exploration");
  const def = Object.hasOwn(world.pack.weather.kinds, input.kind)
    ? world.pack.weather.kinds[input.kind]
    : undefined;
  if (!def)
    return refuse(
      "UNKNOWN_WEATHER",
      `“${input.kind}” is not a kind of weather in the world pack.`,
      `Kinds: ${Object.keys(world.pack.weather.kinds).join(", ")}.`,
    );
  const at = [...new Set(input.at)];
  if (at.length > 32) return refuse("USAGE", "At most 32 places at once.");
  for (const id of at) {
    const e = world.entities.get(id);
    if (!e) return refuse("UNKNOWN_ENTITY", `No place has the id “${id}”.`);
    if (e.header.kind !== "place")
      return refuse("NOT_A_PLACE", `“${id}” is not a place.`);
  }
  const day = minutesPerDay(world.calendar);
  const span = input.span ?? day;
  if (!Number.isSafeInteger(span) || span < 1 || span > MAX_FORECAST_DAYS * day)
    return refuse(
      "BAD_DURATION",
      `--for is a span of up to ${MAX_FORECAST_DAYS} days.`,
    );
  const engine = engineOf(ctx);
  const from = engine.clock;
  const until = from + span;
  const kept = (engine.weather ?? []).filter((w) => w.until > from);
  const weather = [
    ...kept,
    { kind: input.kind, at: at.length ? at : null, from, until },
  ].slice(-MAX_SET_WEATHER);
  const standing = standingAt(world.entities, world.calendar, from);
  const under = at.length
    ? at
    : [...world.entities.values()]
        .filter((e) => e.header.kind === "place")
        .map((e) => e.header.id);
  const witnesses = [
    ...new Set(under.flatMap((p) => peopleAt(p, standing))),
  ].sort();
  const where = at.length
    ? ` at ${at.map((id) => world.entities.get(id)?.header.name ?? id).join(", ")}`
    : "";
  return plan({
    command: "weather",
    summary: `The weather turns${where}: ${def.text} (travel ${def.speed}%)`,
    data: {
      action: "set",
      kind: input.kind,
      at: at.length ? at : null,
      from,
      until,
      text: def.text,
      travelPercent: def.speed,
      witnesses,
    },
    state: { ...engine, weather },
    output: {
      kind: input.kind,
      text: def.text,
      travelPercent: def.speed,
      at: at.length ? at : null,
      from,
      until,
      witnesses,
    },
  });
}
