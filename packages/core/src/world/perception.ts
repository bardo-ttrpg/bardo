import { sealOf } from "../entity/inventory.ts";
import { inFight } from "../fight/tracker.ts";
import type { Fight } from "../state.ts";
import type { CalendarDef } from "../time/calendar.ts";
import type { Entity } from "../world.ts";
import { standingAt } from "./whereabouts.ts";

/**
 * Who perceives what, as people stand (`standing`: standingAt, routines included). Every path that
 * asks whether someone sees a person, a place or a thing asks here: witnesses, meetings on
 * arrival, the together rules, counters, conditions, facts, check effects, timed ends, fights and
 * the entities a player view knows (review m10-fixes-7: each path that kept its own reading let a
 * thing in an NPC's pack through).
 */
type Standing = ReadonlyMap<string, Entity>;

const isPerson = (e: Entity | undefined): e is Entity =>
  e !== undefined && (e.header.kind === "character" || e.header.kind === "npc");
const isPlace = (standing: Standing, id: string | null) =>
  id !== null && standing.get(id)?.header.kind === "place";

/** The person who carries a thing, through anything it lies inside; null for one no one holds. */
export function carrierOf(thing: Entity, standing: Standing): string | null {
  let at = (standing.get(thing.header.id) ?? thing).header.at;
  for (let depth = 0; at !== null && depth < 16; depth++) {
    const e = standing.get(at);
    if (e === undefined || e.header.kind === "place") return null;
    if (e.header.kind !== "thing") return e.header.id;
    at = e.header.at;
  }
  return null;
}

/**
 * Where an entity is: a place itself, the place a person stands or a thing lies, or a carried
 * thing's carrier's place. What the together rules compare (give, tell, a check's reach, a fight's
 * start). Null for anything in no place.
 */
export function placeOf(entity: Entity, standing: Standing): string | null {
  let e: Entity | undefined = standing.get(entity.header.id) ?? entity;
  // up through what holds it: the place it lies at, or where the one who carries it stands
  for (let depth = 0; e !== undefined && depth < 16; depth++) {
    if (e.header.kind === "place") return e.header.id;
    const at: string | null = e.header.at;
    if (at === null) return null;
    if (isPlace(standing, at)) return at;
    if (isPerson(e)) return null;
    e = standing.get(at);
  }
  return null;
}

/** Whether two people (or a thing and its receiver) are at the same place. */
export const together = (a: Entity, b: Entity, standing: Standing) => {
  const p = placeOf(a, standing);
  return p !== null && p === placeOf(b, standing);
};

/** Each standing's people by place, built once: perceivers runs for every entity of a campaign. */
const byPlace = new WeakMap<Standing, ReadonlyMap<string, readonly string[]>>();
const peopleByPlace = (standing: Standing) => {
  const known = byPlace.get(standing);
  if (known) return known;
  const index = new Map<string, string[]>();
  for (const e of standing.values()) {
    const at = e.header.at;
    if (!isPerson(e) || at === null) continue;
    const here = index.get(at) ?? [];
    here.push(e.header.id);
    index.set(at, here);
  }
  for (const here of index.values()) here.sort();
  byPlace.set(standing, index);
  return index;
};

/** The people standing at a place, by id. */
export const peopleAt = (place: string | null, standing: Standing): string[] =>
  place === null ? [] : [...(peopleByPlace(standing).get(place) ?? [])];

/**
 * Who perceives `subject` now:
 * - a place: those standing there;
 * - a person: those where they stand, and themself;
 * - a thing lying at a place: those there;
 * - a thing a party character carries (in hand or inside something they hold): those where that
 *   character stands, and the character;
 * - a thing anyone else carries: that carrier alone, since nobody sees into an NPC's pack;
 * - a thing inside a closed container: its carrier alone, or nobody when it lies at a place;
 * - a thing inside open containers lying at a place: those there;
 * - a thing inside something else lying at a place (nesting by hand, no container), or in no
 *   place: nobody.
 */
export function perceivers(
  subject: Entity,
  standing: Standing,
  party: readonly string[],
): string[] {
  const e = standing.get(subject.header.id) ?? subject;
  if (e.header.kind === "place") return peopleAt(e.header.id, standing);
  let seenAs = e;
  if (e.header.kind === "thing" && !isPlace(standing, e.header.at)) {
    const holder = carrierOf(e, standing);
    const carrier = holder === null ? undefined : standing.get(holder);
    const seal = sealOf(e, standing);
    if (carrier === undefined) {
      const place = seal === null ? placeOf(e, standing) : null;
      return place === null ? [] : peopleAt(place, standing);
    }
    if (seal === "closed" || !party.includes(carrier.header.id))
      return [carrier.header.id];
    seenAs = carrier;
  }
  const at = seenAs.header.at;
  const present = isPlace(standing, at) ? peopleAt(at, standing) : [];
  if (isPerson(seenAs) && !present.includes(seenAs.header.id))
    present.push(seenAs.header.id);
  return present.sort();
}

/** Whether `viewer` perceives `subject` now (perceivers). */
export const perceives = (
  viewer: string,
  subject: Entity,
  standing: Standing,
  party: readonly string[],
) => perceivers(subject, standing, party).includes(viewer);

/** Whether any of `viewers` perceives `subject` now. */
export const perceivedBy = (
  viewers: readonly string[],
  subject: Entity,
  standing: Standing,
  party: readonly string[],
) => {
  const who = perceivers(subject, standing, party);
  return viewers.some((v) => who.includes(v));
};

/** Who sees a change to `e` happen at `minute`: perceivers, as people stand then. */
export const presentAt = (
  e: Entity,
  entities: ReadonlyMap<string, Entity>,
  calendar: CalendarDef | null,
  minute: number,
  party: readonly string[],
): string[] => perceivers(e, standingAt(entities, calendar, minute), party);

/** Everyone who perceives any of `subjects` now, sorted. */
export const perceiversOfAny = (
  subjects: readonly (Entity | undefined)[],
  standing: Standing,
  party: readonly string[],
): string[] =>
  [
    ...new Set(
      subjects.flatMap((s) => (s ? perceivers(s, standing, party) : [])),
    ),
  ].sort();

/**
 * Who sees a fight now: whoever perceives someone still in it, the combatants themselves
 * included. A fight nobody of a view perceives is none to that view: far off between NPCs, it
 * reads as no fight at all (review m10-fixes-7 P1-2).
 */
export const fightPerceivers = (
  fight: Fight,
  standing: Standing,
  party: readonly string[],
): string[] =>
  perceiversOfAny(
    inFight(fight).map((c) => standing.get(c.id)),
    standing,
    party,
  );

/** Whether any of `viewers` sees the fight now (fightPerceivers). */
export const fightSeenBy = (
  viewers: readonly string[],
  fight: Fight,
  standing: Standing,
  party: readonly string[],
) => fightPerceivers(fight, standing, party).some((v) => viewers.includes(v));
