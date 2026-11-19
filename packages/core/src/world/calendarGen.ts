// A starter calendar derived from the campaign seed, for a campaign that has no
// rules/world/calendar.md. Ported from the old world/calendarGen.ts; names come from the pack
// and ticks became hours. Pure and deterministic; `world seed` writes it once, as a blank it
// fills. It always passes validateCalendar and never invents a leap rule: `leap` is null.
import type { CalendarDef } from "../time/calendar.ts";
import { rngFrom, subSeed, type WorldDna } from "./dna.ts";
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
  const count = 8 + rng.int(5); // 8..12 months
  const pool = [...names.months];
  const months = Array.from({ length: count }, () => ({
    name: pool.splice(rng.int(pool.length), 1)[0] as string,
    days: 20 + rng.int(13), // 20..32
  }));
  const seasonNames = rng.pick(names.seasons);
  // Seasons start on month boundaries, evenly spread, the first at day 0.
  const seasons = seasonNames.map((name, i) => ({
    name,
    startDay: months
      .slice(0, Math.floor((i * count) / seasonNames.length))
      .reduce((n, m) => n + m.days, 0),
  }));
  const weekdays = names.weekdays.slice(0, 5 + rng.int(4)); // 5..8
  return {
    ok: true,
    calendar: {
      months,
      weekdays,
      leap: null,
      hoursPerDay,
      start: { year: 1 + rng.int(900), month: 0, day: 1 },
      seasons,
      moonPeriodDays: 24 + rng.int(9), // 24..32
    },
  };
}
