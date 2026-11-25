import { isRecord } from "../guards.ts";
import type { EventLine } from "../log/events.ts";

/** A player view's count of a fight: its rounds and turns as that view was shown them. */
export interface ViewCount {
  readonly round: number;
  readonly turns: number;
}

/** A log read for counts of fights: the events in order, by number, and which undo took each back. */
export interface FightLog {
  readonly events: readonly EventLine[];
  readonly index: ReadonlyMap<number, number>;
  /** Each undone event's number, to the number of the undo that took it back. */
  readonly undoneBy: ReadonlyMap<number, number>;
}

export const fightLog = (events: readonly EventLine[]): FightLog => {
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  return {
    events: sorted,
    index: new Map(sorted.map((e, i) => [e.seq, i])),
    undoneBy: new Map(
      sorted.flatMap((e) => (e.undoes === null ? [] : [[e.undoes, e.seq]])),
    ),
  };
};

const fightAction = (e: EventLine) =>
  e.command === "fight" && isRecord(e.data) && typeof e.data.action === "string"
    ? e.data.action
    : null;

/**
 * A player view's count of the fight that runs at event `at` (that event included; now when
 * null): its first round is 1, each turn event the view was shown that began a new round adds
 * one, and its turns are the turn events it was shown. Rounds that ran while no viewer perceived
 * the fight count for nothing. The log is read as it stood when `at` was written: an undo made
 * after it leaves its count as it was, so nothing later rewrites a line the view read, and an
 * event undone before it counts for nothing. Null when no fight runs there, and when the view
 * was shown none of its events yet.
 */
export function viewCount(
  log: FightLog,
  viewers: readonly string[],
  at: number | null,
): ViewCount | null {
  const last = at === null ? log.events.length - 1 : (log.index.get(at) ?? -1);
  const live = (e: EventLine) => {
    if (e.undoes !== null) return false;
    const by = log.undoneBy.get(e.seq);
    return by === undefined || (at !== null && by > at);
  };
  let start = -1;
  for (let i = last; i >= 0; i--) {
    const e = log.events[i] as EventLine;
    if (!live(e)) continue;
    const action = fightAction(e);
    // a fight that ended before `at` is not the one running there
    if (action === "end" && i !== last) return null;
    if (action === "start") {
      start = i;
      break;
    }
  }
  if (start < 0) return null;
  let round = 1;
  let turns = 0;
  let truth = 1;
  let shown = false;
  for (let i = start; i <= last; i++) {
    const e = log.events[i] as EventLine;
    const action = live(e) ? fightAction(e) : null;
    if (action === null || action === "settings") continue;
    const w = e.data.witnesses;
    const seen = Array.isArray(w) && w.some((id) => viewers.includes(id));
    shown ||= seen;
    if (action !== "turn") continue;
    const next = typeof e.data.round === "number" ? e.data.round : truth;
    if (seen) {
      turns += 1;
      if (next > truth) round += 1;
    }
    truth = next;
  }
  return shown ? { round, turns } : null;
}

/**
 * The count of the running fight for viewers who perceive it now: as they were shown it, or its
 * first round when they were shown none of it yet (a walk-in).
 */
export const seenViewCount = (
  events: readonly EventLine[],
  viewers: readonly string[],
): ViewCount =>
  viewCount(fightLog(events), viewers, null) ?? { round: 1, turns: 0 };
