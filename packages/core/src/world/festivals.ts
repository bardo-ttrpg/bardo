import type { CalendarDate, CalendarDef } from "../time/calendar.ts";
import { rngFrom, subSeed, type WorldDna } from "./dna.ts";
import type { WorldPack } from "./pack.ts";

export const MAX_LENGTH_DAYS = 3;

export interface Festival {
  readonly id: string;
  readonly name: string;
  readonly year: number;
  readonly season: string;
  readonly firstDayOfYear: number;
  readonly lengthDays: number;
}

const dna = (seed: string): WorldDna => ({
  seed,
  generators: { festival: 1 },
  constraints: {},
});

const baseYear = (c: CalendarDef) => c.months.reduce((n, m) => n + m.days, 0);

/** A faith's feast on a fixed date (world/atlas.ts): month from 0, day from 1. */
export interface HolyDay {
  readonly name: string;
  readonly month: number;
  readonly day: number;
  readonly days: number;
}

/**
 * The festivals of a year: one drawn in each season, and each faith's feast on its own date
 * (a date the calendar does not have is left out), in the order of their first day.
 */
export function festivalsOfYear(
  c: CalendarDef,
  seed: string,
  year: number,
  pack: WorldPack,
  holy: readonly HolyDay[] = [],
): Festival[] {
  if (!Number.isSafeInteger(year) || year < 1) return [];
  const out: Festival[] = [];
  for (const [i, season] of c.seasons.entries()) {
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
  holy.forEach((h, i) => {
    const m = c.months[h.month];
    if (!m || h.day > m.days) return;
    const first =
      c.months.slice(0, h.month).reduce((n, x) => n + x.days, 0) + h.day - 1;
    const season =
      c.seasons.filter((x) => x.startDay <= first).at(-1)?.name ??
      c.seasons.at(-1)?.name ??
      "";
    out.push({
      id: `${year}-holy-${i}`,
      name: h.name,
      year,
      season,
      firstDayOfYear: first,
      lengthDays: Math.max(1, Math.min(h.days, m.days - h.day + 1)),
    });
  });
  return out.sort((a, b) => a.firstDayOfYear - b.firstDayOfYear);
}

export function festivalOn(
  c: CalendarDef,
  seed: string,
  date: CalendarDate,
  pack: WorldPack,
  holy: readonly HolyDay[] = [],
): Festival | null {
  return (
    festivalsOfYear(c, seed, date.year, pack, holy).find(
      (f) =>
        date.dayOfYear >= f.firstDayOfYear &&
        date.dayOfYear < f.firstDayOfYear + f.lengthDays,
    ) ?? null
  );
}

export function nextFestival(
  c: CalendarDef,
  seed: string,
  date: CalendarDate,
  pack: WorldPack,
  holy: readonly HolyDay[] = [],
): { festival: Festival; daysUntil: number } | null {
  const yearLen =
    baseYear(c) + (c.leap !== null && date.year % c.leap.every === 0 ? 1 : 0);
  const thisStart = date.absoluteDay - date.dayOfYear;
  for (const [year, start] of [
    [date.year, thisStart],
    [date.year + 1, thisStart + yearLen],
  ] as const)
    for (const f of festivalsOfYear(c, seed, year, pack, holy)) {
      const first = start + f.firstDayOfYear;
      if (first > date.absoluteDay)
        return { festival: f, daysUntil: first - date.absoluteDay };
    }
  return null;
}
