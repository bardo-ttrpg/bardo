import { isValidId } from "../campaign/path.ts";
import { elementAt, groupAt } from "../guards.ts";
import { hasControl } from "../text.ts";
import type { CalendarDef } from "../time/calendar.ts";
import { minutesPerDay } from "../time/calendar.ts";
import { type Routine, type RoutineIssue, validateRoutine } from "./routine.ts";

export interface RoutineSlotText {
  readonly from: number;
  readonly to: number;
  readonly place: string;
  readonly days?: readonly string[];
}
export interface RoutineText {
  readonly home: string;
  readonly slots: readonly RoutineSlotText[];
}

const SLOT =
  /^(\d{2}):(\d{2})-(\d{2}):(\d{2}) ([a-z][a-z0-9_-]{0,63})(?: (.+))?$/;
const dayName = (s: string) =>
  s.length > 0 &&
  s.length <= 40 &&
  s === s.trim() &&
  !hasControl(s) &&
  !/[|,]/.test(s);

/** One slot as typed after "- " (and on the command line): "08:00-18:00 square [Mon, Tue]". */
export function parseSlot(text: string): RoutineSlotText | null {
  const m = SLOT.exec(text.trim());
  if (!m) return null;
  const num = (group: number) => Number(groupAt(m, group));
  const [h1, m1, h2, m2] = [num(1), num(2), num(3), num(4)];
  if (m1 > 59 || m2 > 59) return null;
  const from = h1 * 60 + m1;
  const to = h2 * 60 + m2;
  const place = groupAt(m, 5);
  if (to <= from || !isValidId(place)) return null;
  const list = m[6];
  const days =
    list === undefined ? undefined : list.split(",").map((d) => d.trim());
  if (
    days &&
    (days.length === 0 ||
      days.length > 20 ||
      !days.every(dayName) ||
      new Set(days).size !== days.length)
  )
    return null;
  return { from, to, place, ...(days ? { days } : {}) };
}

const pad = (n: number) => String(n).padStart(2, "0");
export const clockOfDay = (minute: number) =>
  `${pad(Math.floor(minute / 60))}:${pad(minute % 60)}`;

export const formatSlot = (s: RoutineSlotText) =>
  `${clockOfDay(s.from)}-${clockOfDay(s.to)} ${s.place}${s.days?.length ? ` ${s.days.join(", ")}` : ""}`;

export type RoutineCheck =
  | { readonly ok: true; readonly routine: Routine }
  | {
      readonly ok: false;
      readonly code: RoutineIssue | "UNKNOWN_WEEKDAY" | "NO_CALENDAR";
    };

/**
 * The routine as the engine reads it: weekday names become the calendar's indices. A weekday
 * that the calendar does not name (or any weekday without a calendar) is refused, so check can
 * report it; the slot never silently applies on the wrong day.
 */
export function routineOf(
  npc: string,
  r: RoutineText,
  calendar: CalendarDef | null,
): RoutineCheck {
  const names = calendar?.weekdays.map((w) => w.toLowerCase()) ?? [];
  const slots = [];
  for (const s of r.slots) {
    let weekdays: number[] | undefined;
    if (s.days !== undefined) {
      if (!calendar) return { ok: false, code: "NO_CALENDAR" };
      weekdays = [];
      for (const d of s.days) {
        const i = names.indexOf(d.toLowerCase());
        if (i < 0) return { ok: false, code: "UNKNOWN_WEEKDAY" };
        weekdays.push(i);
      }
    }
    slots.push({
      from: s.from,
      to: s.to,
      place: s.place,
      ...(weekdays ? { weekdays } : {}),
    });
  }
  const routine: Routine = { npc, home: r.home, slots };
  const issues = validateRoutine(routine, {
    minutesPerDay: minutesPerDay(calendar),
    weekdays: calendar?.weekdays.length ?? 7,
  });
  const [issue] = issues;
  return issue === undefined
    ? { ok: true, routine }
    : { ok: false, code: issue };
}

/** A generated routine in front-matter form: weekday indices become the calendar's names. */
export function routineText(
  r: Routine,
  calendar: CalendarDef | null,
): RoutineText {
  return {
    home: r.home,
    slots: r.slots.map((s) => ({
      from: s.from,
      to: s.to,
      place: s.place,
      ...(s.weekdays && calendar
        ? { days: s.weekdays.map((i) => elementAt(calendar.weekdays, i)) }
        : {}),
    })),
  };
}
