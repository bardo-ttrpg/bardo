import type { RollDraft } from "../commands/plan.ts";
import { type ExprResult, parseExpr, rollExpr } from "../dice/expr.ts";
import type { Rng } from "../rng.ts";
import {
  diceNotation,
  MAX_TABLE_DEPTH,
  type Table,
  type TableEntry,
} from "./table.ts";

/** The most rolls one table roll may make, its inline dice and the tables it names included. */
export const MAX_TABLE_ROLLS = 200;

/** One pick from a table: which entry the dice chose, and its text with every placeholder filled in. */
export interface TablePick {
  readonly table: string;
  readonly name: string;
  /** The roll that chose the entry. */
  readonly roll: string;
  readonly total: number;
  /** The entry's place in the file, from 0. */
  readonly entry: number;
  readonly text: string;
  /** The picks of the tables it names, in order. */
  readonly nested: readonly TablePick[];
}

/** What a table roll needs besides the dice: the tables it may name, and what each roll is logged with. */
export interface TableRolling {
  readonly lookup: (id: string) => Table | null;
  readonly who: string | null;
  readonly reason: string | null;
  readonly gm: boolean;
  /** The id of the n-th roll the event makes. */
  readonly rollId: (n: number) => string;
}

export type TableRollResult =
  | {
      readonly ok: true;
      readonly picks: readonly TablePick[];
      readonly rolls: readonly RollDraft[];
    }
  | {
      readonly ok: false;
      readonly issue: "UNKNOWN_TABLE" | "TOO_DEEP" | "TOO_MANY_ROLLS";
      readonly table: string;
    };

const D6 = (() => {
  const p = parseExpr("1d6");
  if (!p.ok) throw new Error("1d6");
  return p.expr;
})();

/** The entry a total lands on: by its range, or by weight (the n-th share of the weighted die). */
export function entryFor(t: Table, total: number): number {
  if (t.dice.kind !== "weighted")
    return t.entries.findIndex(
      (e) =>
        e.min !== null && e.max !== null && total >= e.min && total <= e.max,
    );
  let left = total;
  return t.entries.findIndex((e) => {
    left -= e.weight;
    return left <= 0;
  });
}

/** Rolls `count` times on table `id`, with every inline die and named table, as one event's rolls. */
export function rollTable(
  rng: Rng,
  id: string,
  count: number,
  r: TableRolling,
): TableRollResult {
  const rolls: RollDraft[] = [];
  const stop: { failed: Extract<TableRollResult, { ok: false }> | null } = {
    failed: null,
  };
  const draft = (
    expr: string,
    roll: Pick<ExprResult, "terms" | "total">,
    extra: Pick<RollDraft, "table" | "entry">,
  ): RollDraft | null => {
    if (rolls.length >= MAX_TABLE_ROLLS) {
      stop.failed = { ok: false, issue: "TOO_MANY_ROLLS", table: id };
      return null;
    }
    const d: RollDraft = {
      id: r.rollId(rolls.length),
      expr,
      who: r.who,
      reason: r.reason,
      check: null,
      terms: roll.terms,
      total: roll.total,
      ...extra,
      ...(r.gm ? { gm: true } : {}),
    };
    rolls.push(d);
    return d;
  };
  const pick = (tableId: string, depth: number): TablePick | null => {
    const t = r.lookup(tableId);
    if (!t) {
      stop.failed = { ok: false, issue: "UNKNOWN_TABLE", table: tableId };
      return null;
    }
    if (depth > MAX_TABLE_DEPTH) {
      stop.failed = { ok: false, issue: "TOO_DEEP", table: tableId };
      return null;
    }
    const roll = diceRoll(rng, t);
    const at = rolls.length;
    const d = draft(diceNotation(t), roll, { table: t.id });
    if (!d) return null;
    const index = entryFor(t, roll.total);
    const entry: TableEntry | undefined = t.entries[index];
    if (!entry)
      throw new Error(`rollTable: ${t.id} has no entry for ${roll.total}`);
    const nested: TablePick[] = [];
    let text = "";
    for (const piece of entry.pieces) {
      if (piece.kind === "text") text += piece.text;
      else if (piece.kind === "dice") {
        const inline = rollExpr(rng, piece.expr, {});
        if (!draft(piece.notation, inline, { table: t.id })) return null;
        text += String(inline.total);
      } else {
        const inner = pick(piece.id, depth + 1);
        if (!inner) return null;
        nested.push(inner);
        text += inner.text;
      }
    }
    rolls[at] = { ...d, entry: text };
    return {
      table: t.id,
      name: t.name,
      roll: d.id,
      total: roll.total,
      entry: index,
      text,
      nested,
    };
  };
  const picks: TablePick[] = [];
  for (let i = 0; i < count; i++) {
    const p = pick(id, 1);
    if (!p) break;
    picks.push(p);
  }
  if (stop.failed) return stop.failed;
  return { ok: true, picks, rolls };
}

/** The roll that chooses an entry: the table's dice, d66 as tens and units, or one die of the total weight. */
function diceRoll(rng: Rng, t: Table): Pick<ExprResult, "terms" | "total"> {
  if (t.dice.kind === "expr") return rollExpr(rng, t.dice.expr, {});
  if (t.dice.kind === "d66") {
    const tens = rollExpr(rng, D6, {});
    const units = rollExpr(rng, D6, {});
    const dice = [...tens.terms, ...units.terms].flatMap((x) =>
      x.kind === "dice" ? x.dice : [],
    );
    const total = (dice[0] ?? 0) * 10 + (dice[1] ?? 0);
    return {
      terms: [
        {
          kind: "dice",
          sign: 1,
          notation: "d66",
          dice,
          kept: [0, 1],
          value: total,
        },
      ],
      total,
    };
  }
  const sides = t.entries.reduce((s, e) => s + e.weight, 0);
  const p = parseExpr(`1d${sides}`);
  if (!p.ok) throw new Error(`rollTable: ${t.id} weighs ${sides}`);
  return rollExpr(rng, p.expr, {});
}
