import { elementAt } from "../guards.ts";
import type { CalendarDef } from "../time/calendar.ts";
import { intBetween, rngFrom, subSeed, type WorldDna } from "./dna.ts";
import type { WorldPack } from "./pack.ts";
import { structureOf } from "./structure.ts";

export type GeneratedCalendar =
  | { ok: true; calendar: CalendarDef }
  | { ok: false; code: "BAD_SEED" | "BAD_HOURS" | "BAD_PACK" };

/**
 * The calendar a seed makes. A deep world's (version 2) is the same calendar with its start a
 * thousand years later (so its history comes before it), its moons (the pack's count, each its
 * own cycle of 10 to 60 days) and the pack's eras.
 */
export function generateCalendar(
  seed: string,
  hoursPerDay: number,
  pack: WorldPack,
  version: 1 | 2 = 1,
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
  const calendar: CalendarDef = {
    months,
    weekdays,
    leap: null,
    hoursPerDay,
    start: { year: intBetween(rng, 1, 900), month: 0, day: 1 },
    seasons,
    moonPeriodDays: intBetween(rng, 24, 32),
  };
  if (version === 1) return { ok: true, calendar };
  const deep: WorldDna = { seed, generators: { calendar: 2 }, constraints: {} };
  const m = rngFrom(subSeed(deep, "calendar", ["moons"]));
  const { count: moonCount, names: moonNames } = structureOf(pack).moons;
  const pool2 = [...moonNames];
  const moons = Array.from(
    { length: intBetween(m, moonCount[0], moonCount[1]) },
    () => ({
      name: elementAt(pool2.splice(m.int(pool2.length), 1), 0),
      periodDays: intBetween(m, 10, 60),
    }),
  );
  return {
    ok: true,
    calendar: {
      ...calendar,
      start: { ...calendar.start, year: 1000 + calendar.start.year },
      moonPeriodDays: null,
      moons,
      eras: pack.eras.map((e) => ({ name: e.name, until: e.until })),
    },
  };
}
