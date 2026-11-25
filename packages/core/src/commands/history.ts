import type { Warning } from "../errors.ts";
import { type FightLog, fightLog, viewCount } from "../fight/viewCount.ts";
import type { Claim } from "../knowledge/knowledge.ts";
import {
  type DiceLine,
  type EventLine,
  forcedRollSeqs,
  type RerollView,
  type RollLine,
  rerollBetween,
  rerollsOf,
  undoneSeqs,
  voidedRolls,
} from "../log/events.ts";
import { eventSpecOf } from "../log/registry.ts";
import {
  believedCounter,
  type HeldHistory,
  heldHistory,
  knewBefore,
} from "../views/held.ts";
import { HIDDEN, type Lens } from "../views/lens.ts";
import { lineNames } from "./named.ts";
import { type Beliefs, beliefsOf, believedBefore } from "./set.ts";

/** The log a view reads one event against: every event by number, and the view's beliefs. */
export interface EventContext {
  readonly bySeq: ReadonlyMap<number, EventLine>;
  readonly beliefs: Beliefs;
  readonly held: HeldHistory;
  /** The log as a view's count of a fight reads it (fight/viewCount.ts). */
  readonly fights: FightLog;
  /** Each view's first sighting of each entity, by its viewers, as far as it was read (metBefore). */
  readonly met: Map<string, Met>;
}

/** The events a view has read in order, and the first one of them whose line named each entity. */
interface Met {
  readonly order: readonly EventLine[];
  next: number;
  readonly first: Map<string, number>;
}

/** The context of `events`, for a view whose viewers hold `claims`. */
export const eventContext = (
  events: readonly EventLine[],
  claims: readonly Claim[],
): EventContext => ({
  bySeq: new Map(events.map((e) => [e.seq, e])),
  beliefs: beliefsOf(events, claims),
  held: heldHistory(events),
  fights: fightLog(events),
  met: new Map(),
});

/**
 * Whether a line `lens` shows before event `seq` named `id` (known.ts lineNames): whom the view
 * had met by then, from what it saw alone. Read once per view, in order, as far as asked.
 */
function metBefore(
  lens: Lens,
  context: EventContext,
  id: string,
  seq: number,
): boolean {
  const key = lens.viewers.join("\u0000");
  let m = context.met.get(key);
  if (m === undefined) {
    const undone = undoneSeqs([...context.bySeq.values()]);
    m = {
      order: [...context.bySeq.values()]
        .filter((e) => e.undoes === null && !undone.has(e.seq))
        .sort((a, b) => a.seq - b.seq),
      next: 0,
      first: new Map(),
    };
    context.met.set(key, m);
  }
  // a roll's line read on the way asks only of the events before it, all read by then
  for (let e = m.order[m.next]; e !== undefined && e.seq < seq; ) {
    const line = shownEvent(lens, e, context);
    if (line !== null)
      for (const n of lineNames(e, line, lens.viewers))
        if (!m.first.has(n)) m.first.set(n, e.seq);
    m.next++;
    e = m.order[m.next];
  }
  const first = m.first.get(id);
  return first !== undefined && first < seq;
}

/**
 * Whom a roll is about, as its line names them to `lens`: by name, a hidden one as the view knows
 * them; null when it has no target, or when the view did not know them then. It knew them when
 * they are one of its viewers, when one of its viewers perceived them as the roll was made, or
 * when a line it saw before named them (metBefore). A roll never makes its target known.
 */
export function rollTarget(
  lens: Lens,
  e: EventLine,
  context: EventContext,
): string | null {
  const { target, targetName, targetSeen } = e.data;
  if (
    e.command !== "roll" ||
    typeof target !== "string" ||
    typeof targetName !== "string"
  )
    return null;
  if (lens.kind === "gm") return targetName;
  const knew =
    lens.viewers.includes(target) ||
    (Array.isArray(targetSeen) &&
      targetSeen.some(
        (w) => typeof w === "string" && lens.viewers.includes(w),
      )) ||
    metBefore(lens, context, target, e.seq);
  return knew ? lens.redact(targetName) : null;
}

/**
 * An event as a view shows it: the command its line is labelled with and its summary. `standIn`:
 * the view perceives something of it but not its cause, so the line is built from what it
 * perceives alone (registry StandIn), and nothing else of the event (its command, data, ids or
 * rolls) may reach that view; `names` are what the line names.
 */
export interface ShownEvent {
  readonly command: string;
  readonly summary: string;
  readonly standIn: boolean;
  readonly names: readonly string[];
  /** What the event names that its line leaves out (EventSpec.unnamed): the view learns none of it. */
  readonly unnamed: readonly string[];
}

/** Whether `lens` may see event `e`, and the summary it sees. Null: hidden. */
export const eventFor = (
  lens: Lens,
  e: EventLine,
  context: EventContext,
  depth = 0,
): string | null => shownEvent(lens, e, context, depth)?.summary ?? null;

/** Whether `lens` may see event `e`, and how it shows it (ShownEvent). Null: hidden. */
export function shownEvent(
  lens: Lens,
  e: EventLine,
  context: EventContext,
  depth = 0,
): ShownEvent | null {
  const { bySeq } = context;
  const fired = firedOf(e);
  if (lens.kind === "gm")
    return {
      command: e.command,
      summary: [
        e.summary,
        ...fired.map((f) => `${f.id}${f.gm ? " [GM]" : ""}: ${f.text}`),
      ].join(" | "),
      standIn: false,
      names: [],
      unnamed: [],
    };
  const seen = (id: unknown) =>
    typeof id === "string" && lens.viewers.includes(id);
  const witnessed = (w: unknown) => Array.isArray(w) && w.some(seen);
  const kind = eventSpecOf(e);
  const data = kind?.parse(e.data) ?? null;
  const s =
    kind === null || data === null
      ? null
      : {
          e,
          data,
          lens,
          seen,
          witnessed,
          shown: (seq: number | null) => {
            const target = seq === null ? undefined : bySeq.get(seq);
            return target && depth < 8
              ? eventFor(lens, target, context, depth + 1)
              : null;
          },
          before: (id: string, c: Parameters<typeof believedBefore>[3]) =>
            believedBefore(context.beliefs, lens.viewers, id, c, e.seq),
          knew: knewBefore(context.held, lens.viewers, e.seq),
          counterBefore: (
            holder: string,
            counter: string,
            truth: number | null,
          ) => believedCounter(context.held, holder, counter, truth, e.seq),
          fightCount: () => viewCount(context.fights, lens.viewers, e.seq),
          rollTarget: () => rollTarget(lens, e, context),
        };
  const summary = kind === null || s === null ? null : kind.player(s);
  const shownFired = fired
    .filter((f) => !f.gm && witnessed(f.witnesses))
    .map((f) => `${f.id}: ${f.text}`);
  const line =
    typeof summary === "string" ? summary : (summary?.summary ?? null);
  const parts = [...(line === null ? [] : [line]), ...shownFired];
  if (parts.length === 0) return null;
  // what fired alone, of an event the view saw nothing else of, is time passing to it
  const standIn =
    summary !== null && typeof summary !== "string"
      ? summary
      : line === null
        ? { command: "time", names: [] }
        : null;
  return {
    command: standIn?.command ?? e.command,
    summary: lens.redact(parts.join(" | ")),
    standIn: standIn !== null,
    names: standIn?.names ?? [],
    unnamed:
      line !== null && kind !== null && s !== null
        ? (kind.unnamed?.(s) ?? [])
        : [],
  };
}

/**
 * How `lens` reads the log wherever it judges whether something happened (re-rolls, stall
 * counts, undo): a player view by the events it shows (eventFor), never by a list of what hides one.
 */
export const rerollView = (lens: Lens, context: EventContext): RerollView =>
  lens.kind === "gm"
    ? { gm: true }
    : {
        gm: false,
        shows: (e) => eventFor(lens, e, context) !== null,
        party: lens.party,
        redact: (t) => lens.redact(t),
        target: (seq) => {
          const e = context.bySeq.get(seq);
          return e === undefined ? null : rollTarget(lens, e, context);
        },
        // a counter from the value the party believed, as its lines word it (a party character's
        // own, or a thing one of them carries); a secret one reads none
        counterBefore: (holder, key, truth, seq) =>
          lens.hides(holder, key)
            ? "hidden"
            : believedCounter(context.held, holder, key, truth, seq),
      };

/** Whom a roll is about, as its event's line names them to `lens` (rollTarget): on the event's own roll. */
export const aboutOf = (
  lens: Lens,
  r: Pick<RollLine, "id" | "seq">,
  context: EventContext,
): { readonly target?: string } => {
  const e = context.bySeq.get(r.seq);
  const target =
    e === undefined || e.data.roll !== r.id
      ? null
      : rollTarget(lens, e, context);
  return target === null ? {} : { target };
};

function firedOf(e: EventLine) {
  const f = e.data.fired;
  if (!Array.isArray(f)) return [];
  return f.filter(
    (x): x is { id: string; text: string; gm: boolean; witnesses: unknown } =>
      typeof x === "object" &&
      x !== null &&
      typeof x.id === "string" &&
      typeof x.text === "string" &&
      typeof x.gm === "boolean",
  );
}

export function historyView(
  events: readonly EventLine[],
  dice: readonly DiceLine[],
  opts: {
    readonly limit: number;
    readonly rolls: boolean;
    readonly lens: Lens;
    /** The viewers' knowledge claims, for what they believed of a changed fact (none when absent). */
    readonly claims?: readonly Claim[];
  },
) {
  const { lens } = opts;
  const undone = undoneSeqs(events);
  const voided = voidedRolls(dice);
  const context = eventContext(events, opts.claims ?? []);
  const found = rerollsOf(dice, events, rerollView(lens, context));
  const rerolls = new Map([...found].map(([id, r]) => [id, r.of]));
  const warnings: Warning[] = [];
  const flag = (roll: string, of: string, seq: number) => {
    const r = found.get(roll);
    warnings.push({
      code: "REROLL",
      message: `Roll ${roll} (event ${seq}) repeats ${of} ${r ? rerollBetween(r) : "with nothing happening in between"}.`,
    });
  };
  if (opts.rolls) {
    const rolls = dice.filter(
      (d): d is RollLine =>
        d.type === "roll" &&
        (lens.kind === "gm" ||
          (d.gm !== true && d.who !== null && lens.viewers.includes(d.who))),
    );
    const forced = forcedRollSeqs(events);
    const shown = rolls.slice(-opts.limit).map((r) => ({
      ...aboutOf(lens, r, context),
      id: r.id,
      seq: r.seq,
      ts: r.ts,
      expr: r.expr,
      total:
        lens.kind !== "gm" &&
        (r.secretStat === true ||
          r.terms.some(
            (t) =>
              t.kind === "stat" && r.who !== null && lens.hides(r.who, t.name),
          ))
          ? HIDDEN
          : r.total,
      who: r.who,
      ...(lens.kind !== "gm" && forced.has(r.seq)
        ? { reason: null, forced: true }
        : { reason: r.reason === null ? null : lens.redact(r.reason) }),
      ...(r.label === undefined ? {} : { label: lens.redact(r.label) }),
      check: r.check,
      ...(r.gm ? { gm: true } : {}),
      ...(r.table === undefined ? {} : { tableId: r.table }),
      ...(r.entry === undefined ? {} : { pickText: lens.redact(r.entry) }),
      ...(r.effect === undefined ? {} : { effect: lens.redact(r.effect) }),
      ...(r.mod === undefined || r.modReason === undefined
        ? {}
        : { mod: r.mod, modReason: lens.redact(r.modReason) }),
      voided: voided.has(r.id),
      rerollOf: rerolls.get(r.id) ?? null,
    }));
    for (const r of shown) if (r.rerollOf) flag(r.id, r.rerollOf, r.seq);
    return {
      data: { view: lens.view, rolls: shown, total: rolls.length },
      warnings,
    };
  }
  const visible = events.flatMap((e) => {
    const line = shownEvent(lens, e, context);
    return line === null ? [] : [{ e, line }];
  });
  const shown = visible.slice(-opts.limit).map(({ e, line }) => {
    // a stand-in line carries none of its event's rolls
    const rolls = line.standIn ? [] : e.rolls;
    const repeated = rolls.find((r) => rerolls.has(r));
    const rerollOf = repeated ? (rerolls.get(repeated) ?? null) : null;
    if (repeated && rerollOf) flag(repeated, rerollOf, e.seq);
    return {
      seq: e.seq,
      id: e.id,
      ts: e.ts,
      command: line.command,
      summary: line.summary,
      undone: undone.has(e.seq),
      rolls,
      rerollOf,
    };
  });
  return {
    data: { view: lens.view, events: shown, total: visible.length },
    warnings,
  };
}
