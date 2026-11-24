import type { Warning } from "../errors.ts";
import type { Claim } from "../knowledge/knowledge.ts";
import {
  type DiceLine,
  type EventLine,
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
  conditionBelief,
  type HeldHistory,
  heldHistory,
} from "../views/held.ts";
import { HIDDEN, type Lens } from "../views/lens.ts";
import { type Beliefs, beliefsOf, believedBefore } from "./set.ts";

/** The log a view reads one event against: every event by number, and the view's beliefs. */
export interface EventContext {
  readonly bySeq: ReadonlyMap<number, EventLine>;
  readonly beliefs: Beliefs;
  readonly held: HeldHistory;
}

/** The context of `events`, for a view whose viewers hold `claims`. */
export const eventContext = (
  events: readonly EventLine[],
  claims: readonly Claim[],
): EventContext => ({
  bySeq: new Map(events.map((e) => [e.seq, e])),
  beliefs: beliefsOf(events, claims),
  held: heldHistory(events),
});

/** Whether `lens` may see event `e`, and the summary it sees. Null: hidden. */
export function eventFor(
  lens: Lens,
  e: EventLine,
  context: EventContext,
  depth = 0,
): string | null {
  const { bySeq } = context;
  const fired = firedOf(e);
  if (lens.kind === "gm")
    return [
      e.summary,
      ...fired.map((f) => `${f.id}${f.gm ? " [GM]" : ""}: ${f.text}`),
    ].join(" | ");
  const seen = (id: unknown) =>
    typeof id === "string" && lens.viewers.includes(id);
  const witnessed = (w: unknown) => Array.isArray(w) && w.some(seen);
  const kind = eventSpecOf(e);
  const data = kind?.parse(e.data) ?? null;
  const summary =
    kind === null || data === null
      ? null
      : kind.player({
          e,
          data,
          lens,
          seen,
          witnessed,
          shown: (seq) => {
            const target = seq === null ? undefined : bySeq.get(seq);
            return target && depth < 8
              ? eventFor(lens, target, context, depth + 1)
              : null;
          },
          before: (id, c) =>
            believedBefore(context.beliefs, lens.viewers, id, c, e.seq),
          knew: (holder, condition) =>
            conditionBelief(
              context.held,
              holder,
              condition,
              lens.viewers,
              false,
              e.seq,
            ).held,
          counterBefore: (holder, counter, truth) =>
            believedCounter(context.held, holder, counter, truth, e.seq),
        });
  const shownFired = fired
    .filter((f) => !f.gm && witnessed(f.witnesses))
    .map((f) => `${f.id}: ${f.text}`);
  const parts = [...(summary === null ? [] : [summary]), ...shownFired];
  return parts.length === 0 ? null : lens.redact(parts.join(" | "));
}

/**
 * How `lens` reads the log wherever it judges whether something happened (re-rolls, stall
 * counts, undo): a player view by the events it shows (eventFor), never by a list of what hides one.
 */
export const rerollView = (lens: Lens, context: EventContext): RerollView =>
  lens.kind === "gm"
    ? { gm: true }
    : { gm: false, shows: (e) => eventFor(lens, e, context) !== null };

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
    const shown = rolls.slice(-opts.limit).map((r) => ({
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
      reason: r.reason === null ? null : lens.redact(r.reason),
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
    const summary = eventFor(lens, e, context);
    return summary === null ? [] : [{ e, summary }];
  });
  const shown = visible.slice(-opts.limit).map(({ e, summary }) => {
    const repeated = e.rolls.find((r) => rerolls.has(r));
    const rerollOf = repeated ? (rerolls.get(repeated) ?? null) : null;
    if (repeated && rerollOf) flag(repeated, rerollOf, e.seq);
    return {
      seq: e.seq,
      id: e.id,
      ts: e.ts,
      command: e.command,
      summary,
      undone: undone.has(e.seq),
      rolls: e.rolls,
      rerollOf,
    };
  });
  return {
    data: { view: lens.view, events: shown, total: visible.length },
    warnings,
  };
}
