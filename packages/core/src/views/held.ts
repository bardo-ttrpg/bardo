import { type EventLine, undoneSeqs } from "../log/events.ts";
import type { HeldChange } from "../log/heldChanges.ts";
import { eventSpecOf } from "../log/registry.ts";
import type { Entity } from "../world.ts";

type CounterChange = Extract<HeldChange, { kind: "counter" }> & {
  readonly seq: number;
};
type ConditionChange = Extract<HeldChange, { kind: "condition" }> & {
  readonly seq: number;
};

/**
 * Every change the log's events made to counters and conditions (EventSpec.held), per holder
 * and key, in the order of the log; undone events are left out, so an undo gives back what the
 * views believed before.
 */
export interface HeldHistory {
  readonly counters: ReadonlyMap<string, readonly CounterChange[]>;
  readonly conditions: ReadonlyMap<string, readonly ConditionChange[]>;
}

const keyOf = (holder: string, key: string) => `${holder}#${key}`;

export const NO_HELD: HeldHistory = {
  counters: new Map(),
  conditions: new Map(),
};

export function heldHistory(events: readonly EventLine[]): HeldHistory {
  const undone = undoneSeqs(events);
  const counters = new Map<string, CounterChange[]>();
  const conditions = new Map<string, ConditionChange[]>();
  for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
    if (e.undoes !== null || undone.has(e.seq)) continue;
    const held = eventSpecOf(e)?.held;
    if (!held) continue;
    for (const c of held(e.data)) {
      const k = keyOf(c.holder, c.key);
      if (c.kind === "counter") {
        const list = counters.get(k) ?? [];
        list.push({ ...c, seq: e.seq });
        counters.set(k, list);
      } else {
        const list = conditions.get(k) ?? [];
        list.push({ ...c, seq: e.seq });
        conditions.set(k, list);
      }
    }
  }
  return { counters, conditions };
}

/**
 * A party character's counter as the player views believe it just before event `upTo`: the
 * party sees every change to it but a --gm one, and keeps the value it last knew across --gm
 * changes until a change it sees. `truth` is the value just before `upTo` (the file's, for now).
 */
export function believedCounter(
  history: HeldHistory,
  holder: string,
  counter: string,
  truth: number | null,
  upTo = Number.POSITIVE_INFINITY,
): number | null {
  let belief: number | null | undefined;
  for (const c of history.counters.get(keyOf(holder, counter)) ?? []) {
    if (c.seq >= upTo) break;
    if (!c.gm) belief = undefined;
    else if (belief === undefined) belief = c.before;
  }
  return belief === undefined ? truth : belief;
}

/** A party character's counters as the player views believe them (believedCounter); the GM view's are the file's. */
export function believedCounters(
  e: Entity,
  history: HeldHistory,
): Record<string, number> {
  const out: Record<string, number> = { ...e.header.counters };
  const prefix = keyOf(e.header.id, "");
  for (const k of history.counters.keys()) {
    if (!k.startsWith(prefix)) continue;
    const counter = k.slice(prefix.length);
    const truth = Object.hasOwn(e.header.counters, counter)
      ? (e.header.counters[counter] ?? null)
      : null;
    const v = believedCounter(history, e.header.id, counter, truth);
    if (v === null) delete out[counter];
    else out[counter] = v;
  }
  return out;
}

/** What some viewers believe of one condition: whether its holder has it, and whether that is the latest news of it. */
export interface ConditionBelief {
  readonly held: boolean;
  /** Their latest news of it is the latest change: what they know of how long it lasts is true. */
  readonly current: boolean;
}

/**
 * Whether `viewers` believe `holder` has `condition` just before event `upTo`: as the latest
 * change any of them witnessed left it. Without one, a viewer who is the holder knows what it
 * was before the log changed it, or as its file has it when no event ever did (a condition
 * from before Bardo logged who saw it, which only the holder's own history showed); anyone else
 * knows nothing of it.
 */
export function conditionBelief(
  history: HeldHistory,
  holder: string,
  condition: string,
  viewers: readonly string[],
  truthHeld: boolean,
  upTo = Number.POSITIVE_INFINITY,
): ConditionBelief {
  const all = history.conditions.get(keyOf(holder, condition)) ?? [];
  let best = -1;
  for (const [i, c] of all.entries()) {
    if (c.seq >= upTo) break;
    if (c.witnesses.some((w) => viewers.includes(w))) best = i;
  }
  const seen = all[best];
  if (seen) return { held: seen.after, current: best === all.length - 1 };
  if (!viewers.includes(holder)) return { held: false, current: false };
  const first = all[0];
  return first
    ? { held: first.before, current: false }
    : { held: truthHeld, current: true };
}

/**
 * The conditions `viewers` believe an entity has (conditionBelief), its file's order first, and
 * those whose latest news they have. The GM view's are the file's.
 */
export function believedConditions(
  e: Entity,
  viewers: readonly string[],
  history: HeldHistory,
): { readonly conditions: string[]; readonly current: ReadonlySet<string> } {
  const prefix = keyOf(e.header.id, "");
  const names = [
    ...new Set([
      ...e.header.conditions,
      ...[...history.conditions.keys()]
        .filter((k) => k.startsWith(prefix))
        .map((k) => k.slice(prefix.length)),
    ]),
  ];
  const conditions: string[] = [];
  const current = new Set<string>();
  for (const c of names) {
    const b = conditionBelief(
      history,
      e.header.id,
      c,
      viewers,
      e.header.conditions.includes(c),
    );
    if (!b.held) continue;
    conditions.push(c);
    if (b.current) current.add(c);
  }
  return { conditions, current };
}
