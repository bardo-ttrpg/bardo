import type { Claim } from "../knowledge/knowledge.ts";
import { type EventLine, undoneSeqs } from "../log/events.ts";
import { eventSpecOf } from "../log/registry.ts";
import type { Lens } from "../views/lens.ts";
import { perceivedBy, placeOf } from "../world/perception.ts";
import type { Entity } from "../world.ts";
import { type EventContext, shownEvent } from "./history.ts";

/** The keys of an event's data that name the people, places and things it involved. */
const NAMING_KEYS = [
  "who",
  "target",
  "vs",
  "id",
  "teller",
  "listener",
  "holder",
  "by",
  "witnesses",
  "movers",
  "to",
  "from",
  "at",
] as const;

const ids = (x: unknown): string[] =>
  typeof x === "string"
    ? [x]
    : Array.isArray(x)
      ? x.filter((v): v is string => typeof v === "string")
      : [];

/** Whether `viewers` went on this move or journey, rather than watched it (EventSpec.visits). */
export const wentOn = (e: EventLine, viewers: readonly string[]) =>
  eventSpecOf(e)?.visits === true &&
  ids(e.data.witnesses).some((w) => viewers.includes(w));

/**
 * The entities an event names in its data (who, where, what), its travel legs' places included.
 * A move's `from` maps each mover to where they left: the places `viewers` left (as world's
 * visited places read it), none without them. A move or a journey none of `viewers` went on names
 * its movers alone: those who only watched it saw no other place (review m10-fixes-6 P1-1).
 */
export const namedIn = (
  e: EventLine,
  viewers: readonly string[] = [],
): string[] =>
  eventSpecOf(e)?.visits === true && !wentOn(e, viewers)
    ? ids(e.data.movers)
    : [
        ...NAMING_KEYS.flatMap((k) => ids(e.data[k])),
        ...(typeof e.data.from === "object" && e.data.from !== null
          ? Object.entries(e.data.from).flatMap(([who, at]) =>
              viewers.includes(who) ? ids(at) : [],
            )
          : []),
        ...(Array.isArray(e.data.legs)
          ? e.data.legs.flatMap((l) =>
              typeof l === "object" && l !== null && "to" in l ? ids(l.to) : [],
            )
          : []),
      ];

/**
 * The entities a player view knows of, by the rule scene and the sheets follow: the viewers
 * themselves and what they carry; where they stand now, the exits from there, and the people and
 * things there; whatever an event the view sees names (who, where, what, the places a viewer
 * left); what a claim one of them holds is about (a place, a name, a fact's owner); and `also`
 * (the people a thread or quest the view sees names). Built from what the view sees alone, so no
 * hidden event, GM claim or unmet entity adds to it. The GM view knows every entity.
 */
export function knownEntities(
  world: KnownWorld,
  lens: Lens,
): ReadonlySet<string> {
  return knownness(world, lens).known;
}

/**
 * knownEntities, and `nameOnly`: the ones a player view knows by name alone, an exit from where a
 * viewer stands, or what a claim a viewer holds is about (a telling), that no viewer has been to,
 * seen there or knows otherwise. Scene shows its name (or the claim) and nothing else, and so does
 * a party search (review m10-fixes P3-3, m10-fixes-2 P3-5). Every one is also in `known`.
 */
export const knownSets = (
  world: KnownWorld,
  lens: Lens,
): {
  readonly known: ReadonlySet<string>;
  readonly nameOnly: ReadonlySet<string>;
} => knownness(world, lens);

export interface KnownWorld {
  /** The entities as they stand now (routines placed: standingAt). */
  readonly entities: ReadonlyMap<string, Entity>;
  readonly events: readonly EventLine[];
  readonly context: EventContext;
  /** The view's viewers' claims. */
  readonly claims: readonly Claim[];
  readonly also?: readonly string[];
}

function knownness(world: KnownWorld, lens: Lens) {
  const { entities } = world;
  if (lens.kind === "gm")
    return { known: new Set(entities.keys()), nameOnly: new Set<string>() };
  const known = new Set<string>();
  const add = (id: string) => {
    if (entities.has(id)) known.add(id);
  };
  const exits = new Set<string>();
  for (const v of lens.viewers) {
    add(v);
    const me = entities.get(v);
    const at = me ? placeOf(me, entities) : null;
    if (at === null) continue;
    for (const x of entities.get(at)?.header.exits ?? [])
      if (entities.has(x.to)) exits.add(x.to);
  }
  // what a viewer perceives now: where they stand, the people there, what lies there and what
  // the party there carries (world/perception.ts)
  for (const e of entities.values())
    if (perceivedBy(lens.viewers, e, entities, lens.party)) add(e.header.id);
  /** What a claim a viewer holds is about. */
  const told = new Set<string>();
  const undone = undoneSeqs(world.events);
  for (const e of world.events) {
    if (e.undoes !== null || undone.has(e.seq)) continue;
    const line = shownEvent(lens, e, world.context);
    if (line === null) continue;
    for (const id of line.standIn ? line.names : namedIn(e, lens.viewers))
      add(id);
  }
  for (const c of world.claims) {
    if (
      !lens.viewers.includes(c.holder) ||
      c.gmOnly ||
      c.state === "forgotten" ||
      !c.aware
    )
      continue;
    if (c.about.kind === "fact") told.add(c.about.id.split("#")[0] ?? "");
    else if (c.about.kind === "place" || c.about.kind === "name")
      told.add(c.about.id);
  }
  for (const id of world.also ?? []) add(id);
  // known only as an exit or from what a viewer was told: by name alone, as scene shows it
  const nameOnly = new Set(
    [...exits, ...told].filter((id) => entities.has(id) && !known.has(id)),
  );
  for (const id of nameOnly) known.add(id);
  return { known, nameOnly };
}
