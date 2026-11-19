// A campaign calendar: how the engine clock (minutes since the campaign started) reads as a
// date. Ported from the old time/calendar.ts, with ticks replaced by minutes (a day lasts
// hoursPerDay hours). A calendar interprets the clock; it never advances it.
export interface Month {
  readonly name: string;
  readonly days: number;
}
export interface CalendarDef {
  readonly months: readonly Month[];
  readonly weekdays: readonly string[];
  // Years that are a positive multiple of `every` get one extra day in month `month`.
  readonly leap: { readonly every: number; readonly month: number } | null;
  readonly hoursPerDay: number;
  // Minute 0 is the start of this date. Years start at 1; months are 0-based here.
  readonly start: {
    readonly year: number;
    readonly month: number;
    readonly day: number;
  };
  // Season starts as 0-based day of the year, ascending, the first at 0. May be empty.
  readonly seasons: readonly {
    readonly name: string;
    readonly startDay: number;
  }[];
  readonly moonPeriodDays: number | null;
}

export type CalendarIssue =
  | "MONTHS_INVALID"
  | "WEEKDAYS_INVALID"
  | "LEAP_INVALID"
  | "HOURS_PER_DAY_INVALID"
  | "START_INVALID"
  | "SEASONS_INVALID"
  | "MOON_INVALID";

const int = (n: unknown, min: number, max: number): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= min && n <= max;

export function validateCalendar(c: CalendarDef): CalendarIssue[] {
  const issues: CalendarIssue[] = [];
  if (
    c.months.length < 1 ||
    c.months.length > 24 ||
    c.months.some((m) => !m.name || !int(m.days, 1, 100))
  )
    issues.push("MONTHS_INVALID");
  if (
    c.weekdays.length < 1 ||
    c.weekdays.length > 20 ||
    c.weekdays.some((w) => !w)
  )
    issues.push("WEEKDAYS_INVALID");
  if (
    c.leap &&
    (!int(c.leap.every, 2, 10_000) ||
      !int(c.leap.month, 0, c.months.length - 1))
  )
    issues.push("LEAP_INVALID");
  if (!int(c.hoursPerDay, 1, 100)) issues.push("HOURS_PER_DAY_INVALID");
  const len = c.months.reduce(
    (n, m) => n + (int(m.days, 1, 100) ? m.days : 0),
    0,
  );
  const s = c.start;
  if (
    !int(s.year, 1, 1e6) ||
    !int(s.month, 0, c.months.length - 1) ||
    !int(s.day, 1, c.months[s.month]?.days ?? 0)
  )
    issues.push("START_INVALID");
  if (
    c.seasons.length > 0 &&
    (c.seasons[0]?.startDay !== 0 ||
      c.seasons.some(
        (x, i) =>
          !x.name ||
          !int(x.startDay, 0, len - 1) ||
          (i > 0 && x.startDay <= (c.seasons[i - 1]?.startDay ?? 0)),
      ))
  )
    issues.push("SEASONS_INVALID");
  if (c.moonPeriodDays !== null && !int(c.moonPeriodDays, 2, 1000))
    issues.push("MOON_INVALID");
  return issues;
}

export const minutesPerDay = (c: CalendarDef | null) =>
  c ? c.hoursPerDay * 60 : 1440;

const yearLength = (c: CalendarDef) => c.months.reduce((n, m) => n + m.days, 0);
const isLeap = (c: CalendarDef, year: number) =>
  c.leap !== null && year % c.leap.every === 0;
export const monthDays = (c: CalendarDef, year: number, m: number) =>
  (c.months[m]?.days ?? 0) +
  (c.leap && c.leap.month === m && isLeap(c, year) ? 1 : 0);
// Days from the first day of year 1 to the first day of `year`.
const daysBeforeYear = (c: CalendarDef, year: number) =>
  (year - 1) * yearLength(c) +
  (c.leap ? Math.floor((year - 1) / c.leap.every) : 0);

export interface CalendarDate {
  readonly year: number;
  readonly month: number; // 0-based
  readonly day: number; // 1-based
  readonly dayOfYear: number; // 0-based
  readonly weekday: number; // 0-based
  readonly absoluteDay: number; // 0-based days since year 1 day 1
}

function dateOfAbsoluteDay(c: CalendarDef, d: number): CalendarDate {
  // Every year has at least one day, so day d falls in year d + 1 at the latest: the search is
  // bounded by the day asked for, never by a fixed year (review m2 F9).
  let lo = 1;
  let hi = Math.max(1, d + 1);
  while (lo < hi) {
    const mid = Math.floor((lo + hi + 1) / 2);
    if (daysBeforeYear(c, mid) <= d) lo = mid;
    else hi = mid - 1;
  }
  const year = lo;
  const dayOfYear = d - daysBeforeYear(c, year);
  let left = dayOfYear;
  let month = 0;
  // Bounded by the number of months, whatever the arithmetic above gives.
  while (month < c.months.length - 1 && left >= monthDays(c, year, month))
    left -= monthDays(c, year, month++);
  return {
    year,
    month,
    day: left + 1,
    dayOfYear,
    weekday: d % c.weekdays.length,
    absoluteDay: d,
  };
}

const startDay = (c: CalendarDef) => {
  let n = daysBeforeYear(c, c.start.year);
  for (let m = 0; m < c.start.month; m++) n += monthDays(c, c.start.year, m);
  return n + c.start.day - 1;
};

/** The date at a clock minute. Null for an invalid calendar or out-of-range input. */
export function toDate(c: CalendarDef, minute: number): CalendarDate | null {
  if (
    validateCalendar(c).length > 0 ||
    !int(minute, 0, Number.MAX_SAFE_INTEGER)
  )
    return null;
  const d = startDay(c) + Math.floor(minute / minutesPerDay(c));
  return d > 700_000_000 ? null : dateOfAbsoluteDay(c, d);
}

export function seasonAt(c: CalendarDef, date: CalendarDate): string | null {
  let name: string | null = c.seasons.at(-1)?.name ?? null;
  for (const s of c.seasons) if (s.startDay <= date.dayOfYear) name = s.name;
  return name;
}

// 0..7 (new, waxing crescent, first quarter, ... waning crescent) from integer arithmetic.
export const moonPhase = (c: CalendarDef, date: CalendarDate) =>
  c.moonPeriodDays === null
    ? null
    : Math.floor(
        ((date.absoluteDay % c.moonPeriodDays) * 8) / c.moonPeriodDays,
      );
