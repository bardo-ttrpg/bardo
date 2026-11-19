// NPC daily routines: where a character usually is at a given moment, derived from a small
// schedule and the clock. Ported from the old world/routine.ts, with minutes of the day in
// place of ticks. Pure and never stored: the answer is recomputed from the routine, the
// calendar and the clock, so it cannot disagree with the files. A routine says where someone
// usually is, not what happened.
import { isValidId } from "../campaign/path.ts";

export const MAX_SLOTS = 12;

export interface Slot {
  readonly from: number; // minute of the day, inclusive
  readonly to: number; // minute of the day, exclusive
  readonly place: string;
  readonly weekdays?: readonly number[]; // 0-based; omitted = every day
}
export interface Routine {
  readonly npc: string;
  readonly home: string; // where they are when no slot applies
  readonly slots: readonly Slot[];
}

/** The shape of a day: its length in minutes and the number of weekdays. */
export interface DayShape {
  readonly minutesPerDay: number;
  readonly weekdays: number;
}

export type RoutineIssue =
  | "BAD_ID"
  | "BAD_CALENDAR"
  | "TOO_MANY_SLOTS"
  | "BAD_SLOT"
  | "OVERLAP";

const int = (n: unknown, lo: number, hi: number): n is number =>
  typeof n === "number" && Number.isInteger(n) && n >= lo && n <= hi;

const allDays = (d: DayShape) =>
  Array.from({ length: d.weekdays }, (_, i) => i);

export function validateRoutine(r: Routine, d: DayShape): RoutineIssue[] {
  const out = new Set<RoutineIssue>();
  if (
    typeof d !== "object" ||
    d === null ||
    !int(d.minutesPerDay, 1, 1_000_000) ||
    !int(d.weekdays, 1, 100)
  )
    return ["BAD_CALENDAR"];
  if (typeof r !== "object" || r === null) return ["BAD_ID"];
  if (!isValidId(r.npc) || !isValidId(r.home)) out.add("BAD_ID");
  if (!Array.isArray(r.slots) || r.slots.length > MAX_SLOTS)
    return [...out, "TOO_MANY_SLOTS"];
  for (const s of r.slots) {
    const days = s.weekdays;
    if (
      !isValidId(s.place) ||
      !int(s.from, 0, d.minutesPerDay - 1) ||
      !int(s.to, 1, d.minutesPerDay) ||
      s.to <= s.from ||
      (days !== undefined &&
        (!Array.isArray(days) ||
          days.length === 0 ||
          !days.every((x) => int(x, 0, d.weekdays - 1))))
    )
      out.add("BAD_SLOT");
  }
  if (out.has("BAD_SLOT")) return [...out];
  // Slots that can apply on the same weekday must not overlap.
  for (let i = 0; i < r.slots.length; i++)
    for (let j = i + 1; j < r.slots.length; j++) {
      const a = r.slots[i] as Slot;
      const b = r.slots[j] as Slot;
      const shared = (a.weekdays ?? allDays(d)).some((x: number) =>
        (b.weekdays ?? allDays(d)).includes(x),
      );
      if (shared && a.from < b.to && b.from < a.to) out.add("OVERLAP");
    }
  return [...out];
}

/** The slot that applies at a minute of the day on a weekday, if any. */
export function slotAt(
  r: Pick<Routine, "slots">,
  minuteOfDay: number,
  weekday: number | null,
): Slot | undefined {
  return r.slots.find(
    (s) =>
      minuteOfDay >= s.from &&
      minuteOfDay < s.to &&
      (s.weekdays === undefined ||
        (weekday !== null && s.weekdays.includes(weekday))),
  );
}

export type Where =
  | { ok: true; place: string; scheduled: boolean }
  | { ok: false; code: RoutineIssue };

/** Where the routine puts its NPC at a clock minute (weekday from the calendar, if any). */
export function whereIs(
  r: Routine,
  d: DayShape,
  minute: number,
  weekday: number | null,
): Where {
  const issues = validateRoutine(r, d);
  if (issues.length > 0) return { ok: false, code: issues[0] as RoutineIssue };
  const slot = slotAt(r, minute % d.minutesPerDay, weekday);
  return {
    ok: true,
    place: slot ? slot.place : r.home,
    scheduled: slot !== undefined,
  };
}
