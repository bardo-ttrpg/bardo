import type { Warning } from "../errors.ts";
import type { Claim } from "../knowledge/knowledge.ts";
import {
  type DiceLine,
  type EventLine,
  type RollLine,
  rerollBetween,
  rerollsOf,
  undoneSeqs,
  voidedRolls,
} from "../log/events.ts";
import { playerHistory } from "../playerView/history.ts";
import { sightLogOf } from "../sight/perceive.ts";
import type { Lens } from "../views/lens.ts";
import { aboutOf, eventContext, shownEvent } from "./history.ts";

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
  if (lens.kind !== "gm")
    return playerHistory(
      sightLogOf(lens, { events, dice, claims: opts.claims ?? [] }),
      lens,
      { limit: opts.limit, rolls: opts.rolls, view: lens.view },
    );
  return gmHistoryView(events, dice, opts);
}

/**
 * The GM's history: the truth, read from the events themselves. Every player view's is built from
 * its sight log alone (playerView/history.ts).
 */
function gmHistoryView(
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
  const found = rerollsOf(dice, events);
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
    const rolls = dice.filter((d): d is RollLine => d.type === "roll");
    const shown = rolls.slice(-opts.limit).map((r) => ({
      ...aboutOf(lens, r, context),
      id: r.id,
      seq: r.seq,
      ts: r.ts,
      expr: r.expr,
      total: r.total,
      who: r.who,
      reason: r.reason,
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
