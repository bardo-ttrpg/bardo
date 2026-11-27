import type { Exit } from "../entity/entityFile.ts";
import type { Claim } from "../knowledge/knowledge.ts";
import type { Entity } from "../world.ts";

/**
 * Hidden ways and secret places (docs/perception.md, "Hidden ways"). An exit marked hidden, or
 * any exit to a place marked hidden, is a hidden way: a viewer sees it only once one of its
 * characters holds a live claim that discovered it (`link:<from>.<to>` for the exit,
 * `place:<id>` for the place). The claim is written by `bardo discover` and passed on by `tell`,
 * so what a view knows of hidden ways is what its characters' knowledge says, as for names.
 */

/** The id of a link claim about the exit from `from` to `to` (an entity id never holds a dot). */
export const wayId = (from: string, to: string) => `${from}.${to}`;

/** The two ends of a link claim's id; null when it is not one. */
export const wayEnds = (id: string): { from: string; to: string } | null => {
  const at = id.indexOf(".");
  if (at <= 0 || at === id.length - 1 || id.indexOf(".", at + 1) >= 0)
    return null;
  return { from: id.slice(0, at), to: id.slice(at + 1) };
};

/** What a viewer knows of the hidden ways and places. */
export interface WayKnowledge {
  readonly knowsWay: (from: string, to: string) => boolean;
  readonly knowsPlace: (id: string) => boolean;
}

/** The GM's: every way and place. */
export const KNOWS_EVERY_WAY: WayKnowledge = {
  knowsWay: () => true,
  knowsPlace: () => true,
};

const live = (c: Claim) => c.aware && c.state !== "forgotten" && !c.gmOnly;

/** What `holders` know of hidden ways and places, from their claims. */
export function wayKnowledge(
  claims: readonly Claim[],
  holders: readonly string[],
): WayKnowledge {
  const ways = new Set<string>();
  const places = new Set<string>();
  for (const c of claims) {
    if (!holders.includes(c.holder) || !live(c)) continue;
    if (c.about.kind === "link") ways.add(c.about.id);
    else if (c.about.kind === "place") places.add(c.about.id);
  }
  return {
    knowsWay: (from, to) => ways.has(wayId(from, to)),
    knowsPlace: (id) => places.has(id),
  };
}

const isHiddenPlace = (entities: ReadonlyMap<string, Entity>, id: string) => {
  const e = entities.get(id);
  return e?.header.kind === "place" && e.header.hidden === true;
};

/** Whether the exit from `from` is a hidden way: the exit is hidden, or the place it leads to is. */
export const isHiddenWay = (
  entities: ReadonlyMap<string, Entity>,
  exit: Exit,
): boolean => exit.hidden === true || isHiddenPlace(entities, exit.to);

/**
 * Whether a write to the exit from one place to another is a hidden way's, before or after it:
 * the one answer every exit decision (add, change, remove, the way back) reads for who sees it.
 * A hidden way's write is seen by nobody; undo shows its undoing as the write was shown.
 */
export const hiddenWrite = (
  entities: ReadonlyMap<string, Entity>,
  before: Exit | undefined,
  after: Exit | undefined,
): boolean =>
  (before !== undefined && isHiddenWay(entities, before)) ||
  (after !== undefined && isHiddenWay(entities, after));

/** What a viewer who knows `k` must still discover to use the exit from `from`: nothing when it sees it. */
export function unknownParts(
  entities: ReadonlyMap<string, Entity>,
  from: string,
  exit: Exit,
  k: WayKnowledge,
): { readonly way: boolean; readonly place: boolean } {
  return {
    way: exit.hidden === true && !k.knowsWay(from, exit.to),
    place: isHiddenPlace(entities, exit.to) && !k.knowsPlace(exit.to),
  };
}

/** Whether a viewer who knows `k` sees the exit from `from`. */
export const seesExit = (
  entities: ReadonlyMap<string, Entity>,
  from: string,
  exit: Exit,
  k: WayKnowledge,
): boolean => {
  const u = unknownParts(entities, from, exit, k);
  return !u.way && !u.place;
};

/** Whether a viewer who knows `k` knows of the place `id` (a secret place only once discovered). */
export const seesPlace = (
  entities: ReadonlyMap<string, Entity>,
  id: string,
  k: WayKnowledge,
): boolean => !isHiddenPlace(entities, id) || k.knowsPlace(id);

/** The exits of `place` a viewer who knows `k` sees. */
export const exitsSeen = (
  entities: ReadonlyMap<string, Entity>,
  place: Entity | undefined,
  k: WayKnowledge,
): readonly Exit[] =>
  place?.header.kind === "place"
    ? place.header.exits.filter((x) =>
        seesExit(entities, place.header.id, x, k),
      )
    : [];

/** The map of places and exits a viewer who knows `k` may route by: every place, only the ways it sees. */
export function graphSeen(
  entities: ReadonlyMap<string, Entity>,
  k: WayKnowledge,
): Map<string, readonly Exit[]> {
  return new Map(
    [...entities.values()]
      .filter((e) => e.header.kind === "place")
      .map((e) => [e.header.id, exitsSeen(entities, e, k)] as const),
  );
}

/** An exit as a reply and a line read it: `20 min, trail, ford`. */
export const exitWords = (x: Pick<Exit, "minutes" | "kind" | "crossing">) =>
  [
    ...(x.minutes === null ? [] : [`${x.minutes} min`]),
    ...(x.kind ? [x.kind] : []),
    ...(x.crossing ? [x.crossing] : []),
  ].join(", ");
