import type { Warning } from "../errors.ts";
import {
  type DiceLine,
  type EventLine,
  findRerolls,
  type RollLine,
  undoneSeqs,
  voidedRolls,
} from "../log/events.ts";
import { HIDDEN, type Lens } from "../views/lens.ts";

const str = (x: unknown) => (typeof x === "string" ? x : null);

/** Whether `lens` may see event `e`, and the summary it sees. Null: hidden. */
export function eventFor(
  lens: Lens,
  e: EventLine,
  bySeq: ReadonlyMap<number, EventLine>,
  depth = 0,
): string | null {
  const fired = firedOf(e);
  if (lens.kind === "gm")
    return [
      e.summary,
      ...fired.map((f) => `${f.id}${f.gm ? " [GM]" : ""}: ${f.text}`),
    ].join(" | ");
  const seen = (id: unknown) =>
    typeof id === "string" && lens.viewers.includes(id);
  const witnessed = (w: unknown) => Array.isArray(w) && w.some(seen);
  let summary: string | null = null;
  switch (e.command) {
    case "time":
      if (e.data.action === "advance") summary = e.summary;
      break;
    case "move":
    case "travel":
    case "counter":
    case "condition":
    case "fight":
      if (witnessed(e.data.witnesses)) summary = e.summary;
      break;
    case "init":
    case "setup":
      summary = e.summary;
      break;
    case "roll":
      if (seen(e.data.who) || seen(e.data.vs)) summary = e.summary;
      break;
    case "rules":
      if (e.data.action === "approve") summary = e.summary;
      break;
    case "record": {
      const w = e.data.witnesses;
      if (Array.isArray(w) && w.some(seen)) summary = str(e.data.text);
      break;
    }
    case "quest":
      if (
        e.data.kind === "main" ||
        e.data.kind === "side" ||
        (e.data.kind === "personal" && seen(e.data.owner))
      )
        summary = e.summary;
      break;
    case "learn":
      if (lens.kind === "character" && seen(e.data.who)) summary = e.summary;
      break;
    case "undo": {
      const target = e.undoes === null ? undefined : bySeq.get(e.undoes);
      const shown =
        target && depth < 8 ? eventFor(lens, target, bySeq, depth + 1) : null;
      if (shown !== null) summary = `Undid event ${e.undoes}: ${shown}`;
      break;
    }
  }
  const shownFired = fired
    .filter((f) => !f.gm && witnessed(f.witnesses))
    .map((f) => `${f.id}: ${f.text}`);
  const parts = [...(summary === null ? [] : [summary]), ...shownFired];
  return parts.length === 0 ? null : lens.redact(parts.join(" | "));
}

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
  },
) {
  const { lens } = opts;
  const undone = undoneSeqs(events);
  const voided = voidedRolls(dice);
  const rerolls = findRerolls(dice, events);
  const bySeq = new Map(events.map((e) => [e.seq, e]));
  const warnings: Warning[] = [];
  const flag = (roll: string, of: string, seq: number) =>
    warnings.push({
      code: "REROLL",
      message: `Roll ${roll} (event ${seq}) repeats ${of} with nothing happening in between.`,
    });
  if (opts.rolls) {
    const rolls = dice.filter(
      (d): d is RollLine =>
        d.type === "roll" &&
        (lens.kind === "gm" ||
          (d.who !== null && lens.viewers.includes(d.who))),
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
    const summary = eventFor(lens, e, bySeq);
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
