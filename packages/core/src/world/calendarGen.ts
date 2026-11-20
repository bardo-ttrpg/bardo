import type { CalendarDef } from "../time/calendar.ts";
import { elementAt } from "../guards.ts";
import { intBetween, rngFrom, subSeed, type WorldDna } from "./dna.ts";
import type { WorldPack } from "./pack.ts";

export type GeneratedCalendar =
  | { ok: true; calendar: CalendarDef }
  | { ok: false; code: "BAD_SEED" | "BAD_HOURS" | "BAD_PACK" };

export function generateCalendar(
  seed: string,
  hoursPerDay: number,
  pack: WorldPack,
): GeneratedCalendar {
  if (typeof seed !== "string" || seed.length === 0 || seed.length > 64)
    return { ok: false, code: "BAD_SEED" };
  if (
    !Number.isSafeInteger(hoursPerDay) ||
    hoursPerDay < 1 ||
    hoursPerDay > 100
  )
    return { ok: false, code: "BAD_HOURS" };
  const names = pack.calendar;
  if (
    names.months.length < 12 ||
    names.weekdays.length < 8 ||
    !names.seasons.length
  )
    return { ok: false, code: "BAD_PACK" };
  const dna: WorldDna = { seed, generators: { calendar: 1 }, constraints: {} };
  const rng = rngFrom(subSeed(dna, "calendar", []));
  const count = intBetween(rng, 8, 12);
  const pool = [...names.months];
  const months = Array.from({ length: count }, () => ({
    name: elementAt(pool.splice(rng.int(pool.length), 1), 0),
    days: intBetween(rng, 20, 32),
  }));
  const seasonNames = rng.pick(names.seasons);
  const seasons = seasonNames.map((name, i) => ({
    name,
    startDay: months
      .slice(0, Math.floor((i * count) / seasonNames.length))
      .reduce((n, m) => n + m.days, 0),
  }));
  const weekdays = names.weekdays.slice(0, intBetween(rng, 5, 8));
  return {
    ok: true,
    calendar: {
      months,
      weekdays,
      leap: null,
      hoursPerDay,
      start: { year: intBetween(rng, 1, 900), month: 0, day: 1 },
      seasons,
      moonPeriodDays: intBetween(rng, 24, 32),
    },
  };
}
