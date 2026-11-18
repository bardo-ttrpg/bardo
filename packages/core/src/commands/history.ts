// bardo history [-n] [--rolls] — what happened, newest last, with undone events and voided or
// repeated rolls marked.
import {
  type DiceLine,
  type EventLine,
  findRerolls,
  type RollLine,
  undoneSeqs,
  voidedRolls,
} from "../log/events.ts";

export function historyView(
  events: readonly EventLine[],
  dice: readonly DiceLine[],
  opts: { readonly limit: number; readonly rolls: boolean },
) {
  const undone = undoneSeqs(events);
  const voided = voidedRolls(dice);
  const rerolls = findRerolls(dice, events);
  if (opts.rolls) {
    const rolls = dice.filter((d): d is RollLine => d.type === "roll");
    return {
      rolls: rolls.slice(-opts.limit).map((r) => ({
        id: r.id,
        seq: r.seq,
        ts: r.ts,
        expr: r.expr,
        total: r.total,
        who: r.who,
        reason: r.reason,
        check: r.check,
        voided: voided.has(r.id),
        rerollOf: rerolls.get(r.id) ?? null,
      })),
      total: rolls.length,
    };
  }
  return {
    events: events.slice(-opts.limit).map((e) => ({
      seq: e.seq,
      id: e.id,
      ts: e.ts,
      command: e.command,
      summary: e.summary,
      undone: undone.has(e.seq),
      rolls: e.rolls,
    })),
    total: events.length,
  };
}
