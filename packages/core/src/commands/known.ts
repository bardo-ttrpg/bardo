import type { Claim } from "../knowledge/knowledge.ts";
import type { DiceLine, EventLine } from "../log/events.ts";
import { namedInLog } from "../playerView/known.ts";
import { sightLogOf } from "../sight/perceive.ts";
import type { SeenEvent } from "../sight/sight.ts";
import type { Lens } from "../views/lens.ts";
import { perceivedBy, placeOf } from "../world/perception.ts";
import { exitsSeen, wayKnowledge } from "../world/ways.ts";
import type { Entity } from "../world.ts";
import type { EventContext } from "./history.ts";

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
  readonly dice?: readonly DiceLine[];
  /** The view's sight log, when the caller has it already (sightLogOf). */
  readonly log?: readonly SeenEvent[];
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
  // a hidden way, and a secret place, only once a viewer discovered it (world/ways.ts)
  const ways = wayKnowledge(world.claims, lens.viewers);
  for (const v of lens.viewers) {
    add(v);
    const me = entities.get(v);
    const at = me ? placeOf(me, entities) : null;
    if (at === null) continue;
    for (const x of exitsSeen(entities, entities.get(at), ways))
      if (entities.has(x.to)) exits.add(x.to);
  }
  // what a viewer perceives now: where they stand, the people there, what lies there and what
  // the party there carries (world/perception.ts)
  for (const e of entities.values())
    if (perceivedBy(lens.viewers, e, entities, lens.party)) add(e.header.id);
  /** What a claim a viewer holds is about. */
  const told = new Set<string>();
  // what the events the view saw name, from its sight log
  for (const id of namedInLog(
    world.log ??
      sightLogOf(lens, {
        events: world.events,
        dice: world.dice ?? [],
        claims: world.claims,
      }),
  ))
    add(id);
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
