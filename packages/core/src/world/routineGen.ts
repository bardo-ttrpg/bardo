// A default routine for an NPC that has none, derived from the campaign seed, the NPC id and a
// role. Ported from the old world/routineGen.ts, with minutes of the day in place of ticks.
// Pure and deterministic; `world seed --routines` writes it into the NPC's file once.
import { isValidId } from "../campaign/path.ts";
import { rngFrom, subSeed, type WorldDna } from "./dna.ts";
import {
  type DayShape,
  type Routine,
  type Slot,
  validateRoutine,
} from "./routine.ts";

export const ROLES = ["worker", "trader", "guard", "devout"] as const;
export type Role = (typeof ROLES)[number];

export type Generated =
  | { ok: true; routine: Routine }
  | { ok: false; code: "BAD_ID" | "BAD_ROLE" | "BAD_CALENDAR" | "TOO_COARSE" };

export function generateRoutine(
  seed: string,
  npc: string,
  role: Role,
  home: string,
  work: string,
  day: DayShape,
): Generated {
  if (![npc, home, work].every((s) => typeof s === "string" && isValidId(s)))
    return { ok: false, code: "BAD_ID" };
  if (!ROLES.includes(role)) return { ok: false, code: "BAD_ROLE" };
  if (validateRoutine({ npc, home, slots: [] }, day).length > 0)
    return { ok: false, code: "BAD_CALENDAR" };
  const tpd = day.minutesPerDay;
  if (tpd < 4) return { ok: false, code: "TOO_COARSE" };
  const dna: WorldDna = { seed, generators: { routine: 1 }, constraints: {} };
  const rng = rngFrom(subSeed(dna, "routine", [npc, role]));
  const days = Array.from({ length: day.weekdays }, (_, i) => i);
  const rest = rng.int(days.length);
  const workDays = days.filter((d) => d !== rest);
  // Work starts in the first half of the day and lasts a quarter to a half of it.
  const start = Math.floor(tpd / 8) + rng.int(Math.max(1, Math.floor(tpd / 4)));
  const length = Math.max(
    1,
    Math.floor(tpd / 4) + rng.int(Math.max(1, Math.floor(tpd / 4))),
  );
  const end = Math.min(tpd, start + length);
  const slots: Slot[] = [];
  const hours = (
    from: number,
    to: number,
    place: string,
    weekdays?: number[],
  ) => {
    if (to > from)
      slots.push({ from, to, place, ...(weekdays ? { weekdays } : {}) });
  };
  switch (role) {
    case "worker":
    case "trader":
      hours(start, end, work, workDays);
      break;
    case "guard": {
      // Guards also stand their watch on the rest day: a shorter turn, never off entirely.
      hours(start, end, work, workDays);
      hours(
        start,
        Math.min(end, start + Math.max(1, Math.floor(length / 2))),
        work,
        [rest],
      );
      break;
    }
    case "devout": {
      // A morning at the place of worship every day, the rest day included.
      hours(
        start,
        Math.min(end, start + Math.max(1, Math.floor(length / 2))),
        work,
      );
      break;
    }
  }
  const routine: Routine = { npc, home, slots };
  // The construction above is meant to be valid; if a day shape ever makes it otherwise,
  // refuse rather than hand back a routine that would not load.
  return validateRoutine(routine, day).length === 0
    ? { ok: true, routine }
    : { ok: false, code: "BAD_CALENDAR" };
}
