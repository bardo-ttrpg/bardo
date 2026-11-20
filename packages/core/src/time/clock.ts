// How the engine clock reads: "Day 3, 08:05" without a calendar, or the calendar's date.
import {
  type CalendarDef,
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

/** The clock as commands report it. */
export const clockView = (minute: number, calendar: CalendarDef | null) => ({
  minute,
  text: formatClock(minute, calendar),
  day: Math.floor(minute / minutesPerDay(calendar)) + 1,
});
export type ClockView = ReturnType<typeof clockView>;
