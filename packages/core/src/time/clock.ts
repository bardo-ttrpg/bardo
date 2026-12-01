import {
  type CalendarDef,
  minuteOfDate,
  minutesPerDay,
  seasonAt,
  toDate,
} from "./calendar.ts";

const pad = (n: number) => String(n).padStart(2, "0");

export function formatClock(
  minute: number,
  calendar: CalendarDef | null,
): string {
  const perDay = minutesPerDay(calendar);
  const inDay = minute % perDay;
  const time = `${pad(Math.floor(inDay / 60))}:${pad(inDay % 60)}`;
  const date = calendar ? toDate(calendar, minute) : null;
  if (!calendar || !date)
    return `Day ${Math.floor(minute / perDay) + 1}, ${time}`;
  const season = seasonAt(calendar, date);
  return `${calendar.weekdays[date.weekday]} ${date.day} ${calendar.months[date.month]?.name}, year ${date.year}, ${time}${season ? ` (${season})` : ""}`;
}

export const clockView = (minute: number, calendar: CalendarDef | null) => ({
  minute,
  text: formatClock(minute, calendar),
  day: Math.floor(minute / minutesPerDay(calendar)) + 1,
});
export type ClockView = ReturnType<typeof clockView>;

/**
 * The clock minute a date names, read as the clock prints it: `day 40 08:00`, or with a calendar
 * `14 Sowing year 413 08:00` (a weekday before it, which must be the date's, commas and a season
 * after it are allowed). A date without a year is its next one after `now`; without a time, its
 * first minute.
 * Null when it names no date.
 */
export function parseClockDate(
  input: string,
  calendar: CalendarDef | null,
  now: number,
): number | null {
  if (input.length > 120) return null;
  let text = input
    .replace(/\([^)]*\)\s*$/, "")
    .replace(/,/g, " ")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
  let minuteOfDay = 0;
  const perDay = minutesPerDay(calendar);
  const time = /(?:^| )(\d{1,3}):(\d{2})$/.exec(text);
  if (time) {
    const h = Number(time[1]);
    const m = Number(time[2]);
    if (m > 59 || h * 60 + m >= perDay) return null;
    minuteOfDay = h * 60 + m;
    text = text.slice(0, time.index).trim();
  }
  const day = /^day (\d{1,9})$/.exec(text);
  if (day) {
    const n = Number(day[1]);
    return n < 1 ? null : (n - 1) * perDay + minuteOfDay;
  }
  if (!calendar) return null;
  const words = text.split(" ");
  const weekday = calendar.weekdays.findIndex(
    (w) => w.toLowerCase() === words[0],
  );
  if (weekday >= 0) words.shift();
  const m = /^(\d{1,3}) (.+?)(?: year (\d{1,7}))?$/.exec(words.join(" "));
  if (!m) return null;
  const month = calendar.months.findIndex((x) => x.name.toLowerCase() === m[2]);
  if (month < 0) return null;
  const dayOfMonth = Number(m[1]);
  // a weekday that is not the date's names no date
  const at = (year: number) => {
    const start = minuteOfDate(calendar, year, month, dayOfMonth);
    if (start === null) return null;
    if (weekday >= 0 && toDate(calendar, start)?.weekday !== weekday)
      return null;
    return start + minuteOfDay;
  };
  if (m[3] !== undefined) return at(Number(m[3]));
  // without a year: the next such date after now (today's own minute is not next)
  const year = toDate(calendar, now)?.year;
  if (year === undefined) return null;
  for (let y = year; y <= year + 4 * calendar.weekdays.length + 8; y++) {
    const t = at(y);
    if (t !== null && t > now) return t;
  }
  return null;
}
