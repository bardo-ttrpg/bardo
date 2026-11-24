import { isRecord } from "../guards.ts";
import { type EventLine, undoneSeqs } from "../log/events.ts";

/**
 * Where a player view's count of a fight begins: the fight's own round it counts as its first,
 * and the turns taken before it.
 */
export interface FightSight {
  readonly round: number;
  readonly turns: number;
}

/** A log read for first sights: the events in order, by number, and those an undo took back. */
export interface SightLog {
  readonly events: readonly EventLine[];
  readonly index: ReadonlyMap<number, number>;
  readonly undone: ReadonlySet<number>;
}

export const sightLog = (events: readonly EventLine[]): SightLog => {
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  return {
    events: sorted,
    index: new Map(sorted.map((e, i) => [e.seq, i])),
    undone: undoneSeqs(sorted),
  };
};

const fightAction = (e: EventLine) =>
  e.command === "fight" && isRecord(e.data) && typeof e.data.action === "string"
    ? e.data.action
    : null;

/**
 * Where `viewers` first perceived the fight that runs at event `upTo` (that event included; the
 * last event when null): the fight's round and turn count just before the first of its events (its
 * start, a turn, a join, a leave, its end) a viewer witnessed. Null when none of them did, and
 * when no fight runs there. Derived from the log alone, so an undone event counts for nothing and
 * undo needs no record of it: a party member who walks in counts the fight from there, and one
 * who walks in and out unseen by any of its events counts it anew from the next time.
 */
export function fightSight(
  log: SightLog,
  viewers: readonly string[],
  upTo: number | null,
): FightSight | null {
  const last =
    upTo === null ? log.events.length - 1 : (log.index.get(upTo) ?? -1);
  const live = (e: EventLine) => e.undoes === null && !log.undone.has(e.seq);
  let start = -1;
  for (let i = last; i >= 0; i--) {
    const e = log.events[i] as EventLine;
    if (!live(e)) continue;
    const action = fightAction(e);
    // a fight that ended before `upTo` is not the one running there
    if (action === "end" && i !== last) return null;
    if (action === "start") {
      start = i;
      break;
    }
  }
  if (start < 0) return null;
  let round = 1;
  let turns = 0;
  for (let i = start; i <= last; i++) {
    const e = log.events[i] as EventLine;
    const action = live(e) ? fightAction(e) : null;
    if (action === null || action === "settings") continue;
    const w = e.data.witnesses;
    if (Array.isArray(w) && w.some((id) => viewers.includes(id)))
      return { round, turns };
    if (action === "turn") {
      turns += 1;
      if (typeof e.data.round === "number") round = e.data.round;
    }
  }
  return null;
}

/** A fight's round and turns as a view counts them from `sight`; the truth without one. */
export const sightedCount = (
  o: { readonly round: number; readonly turns: number },
  sight: FightSight | null,
) =>
  sight === null
    ? { round: o.round, turns: o.turns }
    : { round: o.round - sight.round + 1, turns: o.turns - sight.turns };

/**
 * Where viewers who perceive the running fight now count it from: their first sight of it, or
 * now when none of its events showed it to them yet (a walk-in).
 */
export const seenFightSight = (
  events: readonly EventLine[],
  viewers: readonly string[],
  now: { readonly round: number; readonly turns: number },
): FightSight =>
  fightSight(sightLog(events), viewers, null) ?? {
    round: now.round,
    turns: now.turns,
  };
