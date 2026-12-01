import { isRecord, isStringArray } from "../guards.ts";

/**
 * The weather the GM set (`bardo weather set`), kept in the engine state so undo restores it: a
 * kind of the pack's weather at some places (or everywhere) from one minute until another. The
 * latest that holds wins over the world's own weather.
 */
export interface SetWeather {
  readonly kind: string;
  /** The places it holds at; null: everywhere. */
  readonly at: readonly string[] | null;
  readonly from: number;
  readonly until: number;
}

export const MAX_SET_WEATHER = 50;
const KIND = /^[a-z][a-z0-9-]{0,23}$/;
const ID = /^[a-z][a-z0-9_-]{0,63}$/;
const minute = (x: unknown): x is number =>
  typeof x === "number" && Number.isSafeInteger(x) && x >= 0;

export function parseSetWeather(x: unknown): SetWeather | null {
  if (!isRecord(x) || typeof x.kind !== "string" || !KIND.test(x.kind))
    return null;
  if (
    x.at !== null &&
    (!isStringArray(x.at) ||
      x.at.length < 1 ||
      x.at.length > 32 ||
      !x.at.every((p) => ID.test(p)))
  )
    return null;
  if (!minute(x.from) || !minute(x.until) || x.until <= x.from) return null;
  return {
    kind: x.kind,
    at: x.at === null ? null : [...x.at],
    from: x.from,
    until: x.until,
  };
}

/** The kind the GM set at `place` at `minute`, if any holds: the latest set. */
export const setWeatherAt = (
  set: readonly SetWeather[] | undefined,
  place: string,
  minute: number,
): string | null => {
  for (let i = (set?.length ?? 0) - 1; i >= 0; i--) {
    const w = set?.[i];
    if (
      w &&
      w.from <= minute &&
      minute < w.until &&
      (w.at === null || w.at.includes(place))
    )
      return w.kind;
  }
  return null;
};
