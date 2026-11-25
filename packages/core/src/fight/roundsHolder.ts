import { type Refusal, refuse } from "../errors.ts";
import type { EngineState, Fight } from "../state.ts";
import type { CalendarDef } from "../time/calendar.ts";
import { type Due, roundsHeldBy } from "../time/timers.ts";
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

/** A fight and the world around it, as an event finds it or leaves it. */
export interface FightPart {
  readonly fight: Fight | null;
  readonly entities: ReadonlyMap<string, Entity>;
  readonly calendar: CalendarDef | null;
  readonly clock: number;
}

/**
 * The holders an event takes out of the running fight: each holds a duration in rounds, took
 * part in the fight before the event (takesPart) and takes none after it, whatever its kind: a
 * person who leaves or is defeated, a thing no longer at a place where someone in the fight
 * stands nor carried by someone in it, a place no one in the fight stands at any more. A duration
 * in rounds belongs to the fight, so every one of theirs ends in that event (time/timers.ts
 * roundsHeldBy).
 */
export function outOfFight(
  engine: Pick<EngineState, "timers" | "masks" | "told">,
  before: FightPart,
  after: FightPart,
): ReadonlySet<string> {
  const out = new Set<string>();
  const fight = before.fight;
  if (fight === null) return out;
  const holders = new Set(
    [...(engine.timers ?? []), ...(engine.masks ?? []), ...(engine.told ?? [])]
      .filter((t) => t.round !== undefined)
      .map((t) => t.holder),
  );
  if (holders.size === 0) return out;
  const was = standingAt(before.entities, before.calendar, before.clock);
  const now = standingAt(after.entities, after.calendar, after.clock);
  for (const id of holders) {
    const then = was.get(id);
    if (!then || !takesPart(fight, then, was)) continue;
    const e = now.get(id);
    if (!after.fight || !e || !takesPart(after.fight, e, now)) out.add(id);
  }
  return out;
}

/**
 * Due, among timers, masks and told times, for the durations in rounds of the holders an event
 * takes out of the fight (outOfFight: `out`), and for what `also` makes due, whose cause comes
 * first: a duration whose time runs out in the event ends by its time.
 */
export function dueOutOfFight(
  engine: Pick<EngineState, "timers" | "masks" | "told">,
  before: FightPart,
  after: FightPart,
  also: Due = () => false,
): Due {
  const out = roundsHeldBy(outOfFight(engine, before, after));
  return (t) => also(t) || (out(t) ? "out" : false);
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
