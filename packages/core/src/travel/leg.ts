import type { Exit } from "../entity/entityFile.ts";
import type { TravelTuning } from "../world/pack.ts";

/**
 * One leg of a journey (`move` along an exit, or each leg of `travel`): how long it takes. This is
 * the one place a leg's time is worked out, so whatever hooks into travel (encounters on the road)
 * calls `travelLeg` for each leg it passes.
 *
 * Without the exploration module a leg takes its exit's minutes, as it always has. With it:
 *
 *   slowed  = 1 + (100 / weather% - 1) × bite / 100
 *   factor  = pace / 100 × slowed, kept within fastest% and slowest%
 *   minutes = exit minutes × factor + crossing minutes × slowed
 *
 * where `pace` and `bite` are the kind of way's (an exit that names none: `none`), `weather%` is
 * the day's weather where the leg starts (100 in fair weather, or when none is known), and the
 * crossing's minutes are the pack's for it. The travel mode (`--by`) multiplies the result, as
 * before. The minutes stay unrounded: a journey rounds its running total, so legs never drift.
 */
export const TRAVEL_DEFAULTS = {
  kinds: {
    road: { pace: 100, weather: 50 },
    trail: { pace: 125, weather: 100 },
    river: { pace: 80, weather: 150 },
    none: { pace: 100, weather: 100 },
  },
  crossings: { ford: 15, bridge: 0, ferry: 30, pass: 60 },
  fastest: 25,
  slowest: 400,
} as const;

/** The weather a leg is travelled in: its name and how fast it lets them go (percent). */
export interface LegWeather {
  readonly name: string;
  readonly travelPercent: number;
}

export interface LegInput {
  readonly exit: Pick<Exit, "minutes" | "kind" | "crossing">;
  /** The weather where the leg starts, on the day it starts; null when none is known (fair). */
  readonly weather: LegWeather | null;
  /** Whether the exploration module is on: off, the exit's minutes as they are. */
  readonly explores: boolean;
  readonly tuning?: TravelTuning;
  /** The pack's kinds of way (world/structure.ts), read after `tuning.kinds` and before the defaults. */
  readonly routes?: Readonly<
    Record<string, { readonly pace: number; readonly weather: number }>
  >;
}

export interface LegTime {
  /** The leg's time before the travel mode, unrounded. */
  readonly minutes: number;
  /** What the kind of way and the weather made of the exit's minutes (1: as they are). */
  readonly factor: number;
  /** The minutes its crossing added (0 for none). */
  readonly crossing: number;
  /** The weather it was travelled in, when the exploration module counted one. */
  readonly weather: LegWeather | null;
}

const within = (x: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, x));

export function travelLeg(input: LegInput): LegTime {
  const base = input.exit.minutes ?? 0;
  if (!input.explores)
    return { minutes: base, factor: 1, crossing: 0, weather: null };
  const t = input.tuning;
  const kind = input.exit.kind ?? "none";
  const tuned = (
    t?.kinds as
      | Readonly<Record<string, { pace: number; weather: number }>>
      | undefined
  )?.[kind];
  const k =
    tuned ??
    (input.routes && Object.hasOwn(input.routes, kind)
      ? input.routes[kind]
      : undefined) ??
    (Object.hasOwn(TRAVEL_DEFAULTS.kinds, kind)
      ? TRAVEL_DEFAULTS.kinds[kind as keyof typeof TRAVEL_DEFAULTS.kinds]
      : TRAVEL_DEFAULTS.kinds.none);
  const speed = within(input.weather?.travelPercent ?? 100, 1, 100);
  const slowed = 1 + ((100 / speed - 1) * k.weather) / 100;
  const factor = within(
    (k.pace / 100) * slowed,
    (t?.fastest ?? TRAVEL_DEFAULTS.fastest) / 100,
    (t?.slowest ?? TRAVEL_DEFAULTS.slowest) / 100,
  );
  const crossing = input.exit.crossing
    ? (t?.crossings?.[input.exit.crossing] ??
        TRAVEL_DEFAULTS.crossings[input.exit.crossing]) * slowed
    : 0;
  return {
    minutes: base * factor + crossing,
    factor,
    crossing,
    weather: input.weather,
  };
}
