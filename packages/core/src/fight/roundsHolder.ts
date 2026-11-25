import { type Refusal, refuse } from "../errors.ts";
import type { Fight } from "../state.ts";
import type { CalendarDef } from "../time/calendar.ts";
import { carrierOf, fightSeenBy, placeOf } from "../world/perception.ts";
import { standingAt } from "../world/whereabouts.ts";
import type { Entity } from "../world.ts";
import { inFight } from "./tracker.ts";

/** What deciding whether a holder takes part in the running fight reads. */
export interface RoundsWorld {
  readonly fight: Fight | null;
  readonly clock: number;
  readonly entities?: ReadonlyMap<string, Entity>;
  readonly calendar?: CalendarDef | null;
  readonly party?: readonly string[];
}

/**
 * Whether `holder` takes part in the running fight, whose rounds a duration in rounds counts: a
 * character or NPC in it; a place where someone still in it stands; a thing lying at such a
 * place, or carried by someone in it.
 */
export function takesPart(
  fight: Fight,
  holder: Entity,
  standing: ReadonlyMap<string, Entity>,
): boolean {
  const fighters = new Set(inFight(fight).map((c) => c.id));
  const id = holder.header.id;
  if (holder.header.kind === "character" || holder.header.kind === "npc")
    return fighters.has(id);
  const places = new Set(
    [...fighters].flatMap((f) => {
      const e = standing.get(f);
      const at = e ? placeOf(e, standing) : null;
      return at === null ? [] : [at];
    }),
  );
  if (holder.header.kind === "place") return places.has(id);
  const carrier = carrierOf(holder, standing);
  if (carrier !== null && fighters.has(carrier)) return true;
  const at = placeOf(holder, standing);
  return at !== null && places.has(at);
}

/**
 * Why a duration in rounds on `holder` cannot be kept, or null when its holder takes part in the
 * running fight (takesPart). Where the party's views show a fight the holder takes no part in,
 * it says so (`NOT_IN_FIGHT`), with what would bring it in. Where they show none, it is
 * `NO_FIGHT`, the same words whether no fight runs or one runs out of their sight (review
 * m10-fixes-8 P2-1, m10-fixes-9 P2-3). `what` begins the message: "A duration in rounds".
 */
export function roundsRefusal(
  holder: Entity,
  world: RoundsWorld,
  what: string,
  noFightHint: string,
): Refusal | null {
  const standing = standingAt(
    world.entities ?? new Map(),
    world.calendar ?? null,
    world.clock,
  );
  const fight = world.fight;
  if (fight && takesPart(fight, holder, standing)) return null;
  const party = world.party ?? [];
  if (!fight || !fightSeenBy(party, fight, standing, party))
    return refuse(
      "NO_FIGHT",
      `${what} counts the rounds of a fight its holder takes part in, and the party's views show no fight.`,
      noFightHint,
    );
  const id = holder.header.id;
  const kind = holder.header.kind;
  return refuse(
    "NOT_IN_FIGHT",
    `“${id}” takes no part in the running fight: ${what.charAt(0).toLowerCase()}${what.slice(1)} counts the rounds of a fight its holder takes part in.`,
    kind === "character" || kind === "npc"
      ? `Bring them in first (bardo fight join ${id}, where the fight is), or give a clock duration (10m).`
      : kind === "place"
        ? "A place takes part in a fight held there: give a clock duration (10m)."
        : "A thing takes part in a fight where it lies or that its carrier is in: give a clock duration (10m), or let someone in the fight carry it.",
  );
}
