// Seasonal festivals: one short festival per season per year, placed by the campaign seed and
// named from the pack. Ported from the old world/festivals.ts. Pure and recomputed from a
// calendar date, never stored, so it cannot disagree with the calendar. A festival is a custom
// of the calendar, not an event that happened.
import type { CalendarDate, CalendarDef } from "../time/calendar.ts";
import { rngFrom, subSeed, type WorldDna } from "./dna.ts";
import type { WorldPack } from "./pack.ts";

export const MAX_LENGTH_DAYS = 3;

export interface Festival {
  readonly id: string; // stable per (year, season)
  readonly name: string;
  readonly year: number;
  readonly season: string;
  readonly firstDayOfYear: number; // 0-based, inclusive
  readonly lengthDays: number;
}

const dna = (seed: string): WorldDna => ({
  seed,
  generators: { festival: 1 },
  constraints: {},
});

// Length of the shortest possible year (leap days only ever add), used so a festival always
// fits inside its season in every year.
const baseYear = (c: CalendarDef) => c.months.reduce((n, m) => n + m.days, 0);

export function festivalsOfYear(
  c: CalendarDef,
  seed: string,
  year: number,
  pack: WorldPack,
): Festival[] {
  if (!Number.isSafeInteger(year) || year < 1) return [];
  const out: Festival[] = [];
  for (let i = 0; i < c.seasons.length; i++) {
    const season = c.seasons[i] as CalendarDef["seasons"][number];
    const start = season.startDay;
    const end = c.seasons[i + 1]?.startDay ?? baseYear(c);
    const room = end - start;
    if (room < 1) continue;
    const rng = rngFrom(
      subSeed(dna(seed), "festival", [String(year), String(i)]),
    );
    const lengthDays = Math.min(room, 1 + rng.int(MAX_LENGTH_DAYS));
    const offset = rng.int(room - lengthDays + 1);
    out.push({
      id: `${year}-${i}`,
      name: rng.pick(pack.festivals),
      year,
      season: season.name,
      firstDayOfYear: start + offset,
      lengthDays,
    });
  }
  return out;
}

export function festivalOn(
  c: CalendarDef,
  seed: string,
  date: CalendarDate,
  pack: WorldPack,
): Festival | null {
  return (
    festivalsOfYear(c, seed, date.year, pack).find(
      (f) =>
        date.dayOfYear >= f.firstDayOfYear &&
        date.dayOfYear < f.firstDayOfYear + f.lengthDays,
    ) ?? null
  );
}

// The next festival that STARTS after `date` (one already under way does not count), with the
// whole days until its first day. Looks at this year and the next.
export function nextFestival(
  c: CalendarDef,
  seed: string,
  date: CalendarDate,
  pack: WorldPack,
): { festival: Festival; daysUntil: number } | null {
  const yearLen =
    baseYear(c) + (c.leap !== null && date.year % c.leap.every === 0 ? 1 : 0);
  const thisStart = date.absoluteDay - date.dayOfYear;
  for (const [year, start] of [
    [date.year, thisStart],
    [date.year + 1, thisStart + yearLen],
  ] as const)
    for (const f of festivalsOfYear(c, seed, year, pack)) {
      const first = start + f.firstDayOfYear;
      if (first > date.absoluteDay)
        return { festival: f, daysUntil: first - date.absoluteDay };
    }
  return null;
}
