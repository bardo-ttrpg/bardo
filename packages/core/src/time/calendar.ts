export interface Month {
  readonly name: string;
  readonly days: number;
}
export interface CalendarDef {
  readonly months: readonly Month[];
  readonly weekdays: readonly string[];
  readonly leap: { readonly every: number; readonly month: number } | null;
  readonly hoursPerDay: number;
  readonly start: {
    readonly year: number;
    readonly month: number;
    readonly day: number;
  };
  readonly seasons: readonly {
    readonly name: string;
    readonly startDay: number;
  }[];
  readonly moonPeriodDays: number | null;
  /** A deep world's moons (0 to 3), each with its own cycle; beside `moonPeriodDays`, which is the one moon of older calendars. */
  readonly moons?: readonly {
    readonly name: string;
    readonly periodDays: number;
  }[];
  /** The eras the calendar names, the last one open (`until` null). */
  readonly eras?: readonly {
    readonly name: string;
    readonly until: number | null;
  }[];
}

export type CalendarIssue =
  | "MONTHS_INVALID"
  | "WEEKDAYS_INVALID"
  | "LEAP_INVALID"
  | "HOURS_PER_DAY_INVALID"
  | "START_INVALID"
  | "SEASONS_INVALID"
  | "MOON_INVALID"
  | "ERAS_INVALID";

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
  if (
    c.moons !== undefined &&
    (c.moons.length > 3 ||
      c.moons.some((m) => !m.name || !int(m.periodDays, 2, 1000)))
  )
    issues.push("MOON_INVALID");
  if (
    c.eras !== undefined &&
    (c.eras.length < 1 ||
      c.eras.length > 12 ||
      c.eras.some(
        (e, i, all) =>
          !e.name ||
          (i === all.length - 1
            ? e.until !== null
            : !int(e.until, (all[i - 1]?.until ?? 0) + 1, 1e6)),
      ))
  )
    issues.push("ERAS_INVALID");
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
const daysBeforeYear = (c: CalendarDef, year: number) =>
  (year - 1) * yearLength(c) +
  (c.leap ? Math.floor((year - 1) / c.leap.every) : 0);

/** A date in a campaign calendar. The numbering differs by field; the bases are as noted. */
export interface CalendarDate {
  /** Counted from 1. */
  readonly year: number;
  /** An index into `months`, counted from 0. */
  readonly month: number;
  /** Day of the month, counted from 1. */
  readonly day: number;
  /** Days since the first day of the year, counted from 0. */
  readonly dayOfYear: number;
  /** An index into `weekdays`, counted from 0. */
  readonly weekday: number;
  /** Days since the first day of year 1, counted from 0. */
  readonly absoluteDay: number;
}

function dateOfAbsoluteDay(c: CalendarDef, d: number): CalendarDate {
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

/**
 * The clock minute at the start of a date (month counted from 0, day from 1), or null when the
 * date is not in the calendar or comes before the clock's start.
 */
export function minuteOfDate(
  c: CalendarDef,
  year: number,
  month: number,
  day: number,
): number | null {
  if (
    validateCalendar(c).length > 0 ||
    !int(year, 1, 1e6) ||
    !int(month, 0, c.months.length - 1) ||
    !int(day, 1, monthDays(c, year, month))
  )
    return null;
  let d = daysBeforeYear(c, year);
  for (let m = 0; m < month; m++) d += monthDays(c, year, m);
  const days = d + day - 1 - startDay(c);
  return days < 0 ? null : days * minutesPerDay(c);
}

export function seasonAt(c: CalendarDef, date: CalendarDate): string | null {
  let name: string | null = c.seasons.at(-1)?.name ?? null;
  for (const s of c.seasons) if (s.startDay <= date.dayOfYear) name = s.name;
  return name;
}

export const moonPhase = (c: CalendarDef, date: CalendarDate) =>
  c.moonPeriodDays === null
    ? null
    : Math.floor(
        ((date.absoluteDay % c.moonPeriodDays) * 8) / c.moonPeriodDays,
      );

/** Each moon's phase (0 = new, 4 = full) on a date: a deep world's moons, else the one moon. */
export function moonPhases(
  c: CalendarDef,
  date: CalendarDate,
): { readonly name: string | null; readonly phase: number }[] {
  if (c.moons !== undefined)
    return c.moons.map((m) => ({
      name: m.name,
      phase: Math.floor(((date.absoluteDay % m.periodDays) * 8) / m.periodDays),
    }));
  const one = moonPhase(c, date);
  return one === null ? [] : [{ name: null, phase: one }];
}
