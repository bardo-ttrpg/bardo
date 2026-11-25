import type { Plan } from "../commands/plan.ts";
import { type EventLine, undoneSeqs } from "../log/events.ts";
import { type HeldChange, metOf } from "../log/heldChanges.ts";
import { eventSpecOf } from "../log/registry.ts";
import type { EngineState, Mask } from "../state.ts";
import { shownConditions } from "../time/masks.ts";
import { carrierOf } from "../world/perception.ts";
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
 * views believed before. A condition's changes are those of the party's world (time/masks.ts):
 * a --gm one is left out, and one a --gm change left otherwise in the truth is read as the
 * party's world had it. What meetings let the party see (EventSpec.meets) comes after the
 * event's own changes, as an observation of each condition the holder had then in that world,
 * or that the log knew them to have had; but not for a witness who still holds what learn
 * --condition told them of it (toldStill).
 */
export interface HeldHistory {
  readonly counters: ReadonlyMap<string, readonly CounterChange[]>;
  readonly conditions: ReadonlyMap<string, readonly ConditionChange[]>;
}

const keyOf = (holder: string, key: string) => `${holder}#${key}`;

/**
 * The party member whose counters `id`'s are to the party: a party character's own, or a
 * thing's that a party character carries (on them, or in a thing they carry); null for anyone
 * or anything else, whose counters are the GM's.
 */
export function partyHolder(
  id: string,
  entities: ReadonlyMap<string, Entity>,
  party: readonly string[],
): string | null {
  if (party.includes(id)) return id;
  const e = entities.get(id);
  if (e?.header.kind !== "thing") return null;
  const carrier = carrierOf(e, entities);
  return carrier !== null && party.includes(carrier) ? carrier : null;
}

/** Where the GM reads an NPC's or a thing's counters, which a player view never shows. */
export const gmViewOf = (id: string) => `bardo scene --gm --as ${id}`;
/** The line a player view's output gives the GM for them: the same whatever the change did. */
export const gmLineOf = (id: string) =>
  `An NPC's or a thing's counters are the GM's: ${gmViewOf(id)} shows them, and any at 0 or below, never to the player.`;

export const NO_HELD: HeldHistory = {
  counters: new Map(),
  conditions: new Map(),
};

/**
 * Whether `viewer`'s latest news of a condition is what learn --condition told them, and the
 * party's world has not changed it since: a meeting then leaves them that news. In a campaign
 * without --gm changes the meeting would show them the same, and the changes this reads are the
 * party's world's, so no --gm change decides it (review m9-fixes-3 P3-3).
 */
const toldStill = (list: readonly ConditionChange[], viewer: string) => {
  const i = list.findLastIndex((c) => c.witnesses.includes(viewer));
  return (
    i >= 0 &&
    list[i]?.told === true &&
    list.slice(i + 1).every((c) => c.observed === true)
  );
};

export function heldHistory(events: readonly EventLine[]): HeldHistory {
  const undone = undoneSeqs(events);
  const counters = new Map<string, CounterChange[]>();
  const conditions = new Map<string, ConditionChange[]>();
  for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
    if (e.undoes !== null || undone.has(e.seq)) continue;
    const spec = eventSpecOf(e);
    for (const c of spec?.held?.(e.data) ?? []) {
      const k = keyOf(c.holder, c.key);
      if (c.kind === "counter") {
        const list = counters.get(k) ?? [];
        list.push({ ...c, seq: e.seq });
        counters.set(k, list);
      } else if (c.kind === "condition" && c.gm !== true) {
        const list = conditions.get(k) ?? [];
        list.push({ ...c, ...(c.seen ?? {}), seq: e.seq });
        conditions.set(k, list);
      }
    }
    if (!spec?.meets) continue;
    for (const m of metOf(e.data)) {
      const prefix = keyOf(m.holder, "");
      const keys = new Set([
        ...m.conditions,
        ...[...conditions.keys()]
          .filter((k) => k.startsWith(prefix))
          .map((k) => k.slice(prefix.length)),
      ]);
      for (const key of keys) {
        const k = keyOf(m.holder, key);
        const has = m.conditions.includes(key);
        const list = conditions.get(k) ?? [];
        const witnesses = m.witnesses.filter((w) => !toldStill(list, w));
        if (!witnesses.length) continue;
        list.push({
          kind: "condition",
          holder: m.holder,
          key,
          before: has,
          after: has,
          witnesses,
          observed: true,
          seq: e.seq,
        });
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
  /**
   * The viewers whose told time (learn --condition) is the view's latest news of it: that time,
   * and its end, count in the view; no other told time does (review m10-fixes-4 P2-2).
   */
  readonly told: readonly string[];
}

const toldTo = (
  c: ConditionChange | undefined,
  viewers: readonly string[],
): readonly string[] =>
  c?.told === true ? c.witnesses.filter((w) => viewers.includes(w)) : [];

/**
 * Whether `viewers` believe `holder` has `condition` just before event `upTo`: as the latest
 * change any of them witnessed, or the latest time they saw or were told of it (an observation),
 * left it. Without one, a viewer who is the holder knows what it was before the log changed it,
 * or as the party's world has it (`truthHeld`) when no event ever did (a condition from before
 * Bardo logged who saw it, which only the holder's own history showed); anyone else knows
 * nothing of it. Their news is current only when they witnessed the latest change itself: an
 * observation tells whether the holder has it, never how long it lasts. The end of a told time
 * is news to them only while that time is their latest news: in a view of several viewers, one's
 * later news outlasts another's older told time.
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
  let bestChange = -1;
  let lastChange = -1;
  for (const [i, c] of all.entries()) {
    if (c.observed !== true) lastChange = i;
    if (c.seq >= upTo) continue;
    if (!c.witnesses.some((w) => viewers.includes(w))) continue;
    if (
      c.toldEnd === true &&
      !toldTo(all[best], viewers).some((w) => c.witnesses.includes(w))
    )
      continue;
    best = i;
    if (c.observed !== true) bestChange = i;
  }
  const seen = all[best];
  if (seen)
    return {
      held: seen.after,
      current: bestChange >= 0 && bestChange === lastChange,
      told: toldTo(seen, viewers),
    };
  if (!viewers.includes(holder))
    return { held: false, current: false, told: [] };
  // what someone else saw or was told is no change of it
  const first = all.find((c) => c.observed !== true);
  return first
    ? { held: first.before, current: false, told: [] }
    : { held: truthHeld, current: true, told: [] };
}

/**
 * Whether `viewers` knew of a condition just before event `upTo` (conditionBelief); of the end
 * of a told time (`toldTo`, its learners), also that the time was their latest news of it.
 */
export const knewBefore =
  (history: HeldHistory, viewers: readonly string[], upTo: number) =>
  (holder: string, condition: string, toldTo?: readonly string[]) => {
    const b = conditionBelief(history, holder, condition, viewers, false, upTo);
    return (
      b.held && (toldTo === undefined || b.told.some((w) => toldTo.includes(w)))
    );
  };

/**
 * The conditions `viewers` believe an entity has (conditionBelief), by name, and those whose
 * latest news they have. `masks` are the engine's (time/masks.ts): no belief starts from what a
 * --gm change did, and the order is the names', not the file's, which a --gm change can reorder.
 * The GM view's are the file's.
 */
export function believedConditions(
  e: Entity,
  viewers: readonly string[],
  history: HeldHistory,
  masks: readonly Mask[] | undefined,
): {
  readonly conditions: string[];
  readonly current: ReadonlySet<string>;
  /** Of each condition, the viewers whose told time is the latest news of it (ConditionBelief). */
  readonly told: ReadonlyMap<string, readonly string[]>;
} {
  const prefix = keyOf(e.header.id, "");
  const shown = shownConditions(e.header.id, e.header.conditions, masks);
  const names = [
    ...new Set([
      ...shown,
      ...[...history.conditions.keys()]
        .filter((k) => k.startsWith(prefix))
        .map((k) => k.slice(prefix.length)),
    ]),
  ].sort();
  const conditions: string[] = [];
  const current = new Set<string>();
  const told = new Map<string, readonly string[]>();
  for (const c of names) {
    const b = conditionBelief(
      history,
      e.header.id,
      c,
      viewers,
      shown.includes(c),
    );
    if (!b.held) continue;
    conditions.push(c);
    if (b.current) current.add(c);
    if (b.told.length) told.set(c, b.told);
  }
  return { conditions, current, told };
}

/**
 * A committed event's engine with every learner taken off what learn --condition told them of a
 * timed condition (state.ts Told) once they witness a change of it themselves: their news is then
 * that change's, not the time they were told. Undo restores the engine as it was.
 */
export function settleTold<O>(p: Plan<O>, before: EngineState): Plan<O> {
  if (p.undoes !== null) return p;
  const engine = p.state ?? before;
  const told = engine.told ?? [];
  if (told.length === 0) return p;
  const off = new Set(
    (eventSpecOf(p)?.held?.(p.data) ?? []).flatMap((c) =>
      c.kind === "condition" && c.gm !== true && c.observed !== true
        ? c.witnesses.map((w) => `${keyOf(c.holder, c.key)}#${w}`)
        : [],
    ),
  );
  if (off.size === 0) return p;
  const next = told
    .map((t) => ({
      ...t,
      learners: t.learners.filter(
        (l) => !off.has(`${keyOf(t.holder, t.condition)}#${l}`),
      ),
    }))
    .filter((t) => t.learners.length > 0);
  return next.length === told.length &&
    next.every((t, i) => t.learners.length === told[i]?.learners.length)
    ? p
    : { ...p, state: { ...engine, told: next } };
}
