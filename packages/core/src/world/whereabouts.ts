// Where an NPC is now. A routine says where someone usually is; the files say where they were
// put. The effective place of a character or NPC at a clock minute is:
//
//   1. its at:, when it is pinned (bardo move pins an NPC that has a routine) or has no routine;
//   2. else the place of the routine slot that applies then (time of day and weekday);
//   3. else the routine's home;
//
// and always a place that exists: a routine place that is gone (or not a place) falls back to
// the next rule, ending at at:. Everything that asks who is somewhere (scene, the witness rule,
// fired consequences, fight start) uses this; files are never rewritten by it.

import { type CalendarDef, minutesPerDay, toDate } from "../time/calendar.ts";
import type { Entity } from "../world.ts";
import { slotAt } from "./routine.ts";
import { routineOf } from "./routineText.ts";

export type PlaceLookup = ReadonlyMap<string, Entity>;

const isPlace = (entities: PlaceLookup, id: string | null | undefined) =>
  id !== null && id !== undefined && entities.get(id)?.header.kind === "place";

/** The weekday of a clock minute (null without a calendar). */
const weekdayAt = (calendar: CalendarDef | null, minute: number) =>
  calendar ? (toDate(calendar, minute)?.weekday ?? null) : null;

/** Whether an entity follows a routine right now (it has one and is not pinned). */
export const followsRoutine = (e: Entity) =>
  e.header.kind === "npc" && e.header.routine !== undefined && !e.header.pinned;

/** Where `e` is at `minute`, as the rules above decide. */
export function effectivePlace(
  e: Entity,
  entities: PlaceLookup,
  calendar: CalendarDef | null,
  minute: number,
): string | null {
  const at = e.header.at;
  if (!followsRoutine(e)) return at;
  const r = routineOf(
    e.header.id,
    e.header.routine as NonNullable<Entity["header"]["routine"]>,
    calendar,
  );
  if (!r.ok) return at;
  const slot = slotAt(
    r.routine,
    minute % minutesPerDay(calendar),
    weekdayAt(calendar, minute),
  );
  if (slot && isPlace(entities, slot.place)) return slot.place;
  if (isPlace(entities, r.routine.home)) return r.routine.home;
  return at;
}

/** Who is where at a minute: (minute) => (id) => place, for time passing (schedule.ts). */
export const routineWhere =
  (entities: PlaceLookup, calendar: CalendarDef | null) =>
  (minute: number) =>
  (id: string): string | null => {
    const e = entities.get(id);
    return e ? effectivePlace(e, entities, calendar, minute) : null;
  };

/**
 * The entities as they stand at `minute`: each NPC that follows a routine has its effective
 * place as its at:. For views and witness decisions only, never to write a file from.
 */
export function standingAt(
  entities: PlaceLookup,
  calendar: CalendarDef | null,
  minute: number,
): Map<string, Entity> {
  const out = new Map<string, Entity>();
  for (const [id, e] of entities) {
    if (!followsRoutine(e)) {
      out.set(id, e);
      continue;
    }
    const at = effectivePlace(e, entities, calendar, minute);
    out.set(id, at === e.header.at ? e : { ...e, header: { ...e.header, at } });
  }
  return out;
}
