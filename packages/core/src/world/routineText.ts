// An NPC's routine as its front matter holds it (in place of the old .bardo/routines/<npc>.json):
//
//   routine:
//     home: lantern-inn
//     - 08:00-18:00 square
//     - 18:00-20:00 old-mill Moonday, Restday
//
// Each slot is a span of the day (from inclusive, to exclusive, "24:00" ends the day), a place
// id and, optionally, the calendar's weekday names it applies on. `pinned: true` (set by
// `bardo move`) keeps the NPC at its `at:` until `bardo world routine <npc> --resume`.
import { isValidId } from "../campaign/path.ts";
import { hasControl } from "../text.ts";
import type { CalendarDef } from "../time/calendar.ts";
import { minutesPerDay } from "../time/calendar.ts";
import { type Routine, type RoutineIssue, validateRoutine } from "./routine.ts";

export interface RoutineSlotText {
  readonly from: number; // minute of the day
  readonly to: number;
  readonly place: string;
  // Weekday names as the calendar spells them; absent: every day.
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
  const [h1, m1, h2, m2] = [m[1], m[2], m[3], m[4]].map(Number) as [
    number,
    number,
    number,
    number,
  ];
  if (m1 > 59 || m2 > 59) return null;
  const from = h1 * 60 + m1;
  const to = h2 * 60 + m2;
  if (to <= from || !isValidId(m[5] as string)) return null;
  const days =
    m[6] === undefined
      ? undefined
      : (m[6] as string).split(",").map((d) => d.trim());
  if (
    days &&
    (days.length === 0 ||
      days.length > 20 ||
      !days.every(dayName) ||
      new Set(days).size !== days.length)
  )
    return null;
  return { from, to, place: m[5] as string, ...(days ? { days } : {}) };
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
  return issues.length
    ? { ok: false, code: issues[0] as RoutineIssue }
    : { ok: true, routine };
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
        ? { days: s.weekdays.map((i) => calendar.weekdays[i] as string) }
        : {}),
    })),
  };
}
