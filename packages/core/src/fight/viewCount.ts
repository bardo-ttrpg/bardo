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

/** A turn of the fight (its start is the first): whose it was, its own round, and its event. */
interface Turn {
  readonly at: number;
  readonly who: string | null;
  readonly round: number;
  /** Its event, a turn's or the start's, was shown to the view. */
  readonly seen: boolean;
  /** The turn order as it stood then. */
  readonly order: readonly string[];
}

const ids = (x: unknown): string[] =>
  Array.isArray(x) ? x.filter((v): v is string => typeof v === "string") : [];

/** The order after a join, as joinFight (fight/tracker.ts) makes it. */
const joined = (order: readonly string[], id: string, after: unknown) => {
  const rest = order.filter((c) => c !== id);
  if (typeof after === "string" && rest.includes(after)) {
    const at = rest.indexOf(after);
    return [...rest.slice(0, at + 1), id, ...rest.slice(at + 1)];
  }
  return order.includes(id) ? [...order] : [...rest, id];
};

/**
 * Whether a view that sighted turn `prev`, the order standing as `then` when it last saw it, and
 * then turn `t`, the order standing as `now`, can tell a round began between them: from whose
 * turns they were and the orders it saw, never from the truth's round (review m10-fixes-11
 * P3-1). `passed`: it saw the turn pass from `prev` to `t`; a round began when the turn went round
 * to someone at or before `prev`'s holder in the order at the pass (nextTurn: a join keeps the
 * turn with its holder). Back after a gap, it can tell one began when `t`'s holder is earlier
 * than `prev`'s in the order now and was not later in the order it saw then: a leave and a join
 * again behind the turn count for nothing. A log whose turns name no one (written before Bardo
 * recorded whose turn it was) reads the truth's round at a pass it saw, as it did then.
 */
function newRound(
  prev: Turn,
  then: readonly string[],
  t: Turn,
  now: readonly string[],
  passed: boolean,
): boolean {
  const order = passed ? t.order : now;
  if (
    t.who === null ||
    prev.who === null ||
    !order.includes(t.who) ||
    !order.includes(prev.who)
  )
    return passed && t.round > prev.round;
  if (passed) return order.indexOf(t.who) <= order.indexOf(prev.who);
  return (
    now.indexOf(t.who) < now.indexOf(prev.who) &&
    !(then.includes(t.who) && then.indexOf(t.who) > then.indexOf(prev.who))
  );
}

/**
 * A player view's count of the fight that runs at event `at` (that event included; now when
 * null): its first round is 1, and its turns are the turn events it was shown. A view sights a
 * turn when it was shown its event, when it saw anything of the fight while that turn was the
 * current one (it saw whose turn it was), and, now, the current turn: the count is asked only for
 * viewers who perceive the fight then. From one sighted turn to the next, the round goes up by
 * one when the view can tell that a round began (newRound): it was shown the turn pass round the
 * order, or, back after a gap, the current turn is someone earlier in the orders it saw than the
 * last one it saw. So it never reads one round twice, and rounds that ran while no viewer
 * perceived the fight count for nothing (whole rounds bring back the same turn). The log is read
 * as it stood when `at` was written: an undo made after it leaves its count as it was, so nothing
 * later rewrites a line the view read, and an event undone before it counts for nothing. Null
 * when no fight runs there, and when the view was shown none of its events yet.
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
  const turns: Turn[] = [];
  // the turn each shown event saw as the current one, and the order it saw last while it was
  const sighted = new Map<number, readonly string[]>();
  let order: string[] = [];
  let truth = 1;
  let shown = false;
  for (let i = start; i <= last; i++) {
    const e = log.events[i] as EventLine;
    const action = live(e) ? fightAction(e) : null;
    if (action === null || action === "settings") continue;
    const w = e.data.witnesses;
    const seen = Array.isArray(w) && w.some((id) => viewers.includes(id));
    shown ||= seen;
    if (action === "start") order = ids(e.data.combatants);
    if (action === "join" && typeof e.data.id === "string")
      order = joined(order, e.data.id, e.data.after);
    // a turn passing is seen from the turn before it: the view saw whose turn that was
    if (seen && turns.length) sighted.set(turns.length - 1, order);
    if (action === "start" || action === "turn") {
      truth = typeof e.data.round === "number" ? e.data.round : truth;
      const who =
        action === "start"
          ? (order[0] ?? null)
          : typeof e.data.who === "string"
            ? e.data.who
            : null;
      turns.push({
        at: i,
        who,
        round: action === "start" ? 1 : truth,
        seen,
        order,
      });
      if (seen) sighted.set(turns.length - 1, order);
    }
  }
  if (!shown) return null;
  // now: viewers who perceive the fight see whose turn it is
  if (at === null && turns.length) sighted.set(turns.length - 1, order);
  let round = 1;
  let seenTurns = 0;
  let prev: { readonly turn: Turn; readonly saw: readonly string[] } | null =
    null;
  for (const [k, t] of turns.entries()) {
    const saw = sighted.get(k);
    if (saw === undefined) continue;
    if (t.seen && k > 0) seenTurns += 1;
    if (
      prev !== null &&
      newRound(
        prev.turn,
        prev.saw,
        t,
        saw,
        t.seen && turns[k - 1] === prev.turn,
      )
    )
      round += 1;
    prev = { turn: t, saw };
  }
  return { round, turns: seenTurns };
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
