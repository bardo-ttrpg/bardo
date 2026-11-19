// Multi-term roll expressions: dice terms, flat numbers and named stats joined by + and -.
//
//   2d6+1d4+2     d20+STR     4d6kh3     2d20kl1-1     d100 - 10     6d10>=8
//
// A success pool (`6d10>=8`) counts the dice that show the target or more: its value is that
// count, not the sum (ported from the old dice_pool primitive). It takes no keep.
// A stat is a name that is not dice; it is read from the roller's facts or counters
// (case-insensitive: +STR reads the fact `str`). Spaces are ignored. Hard caps keep every
// expression cheap: 64 characters, 8 terms, 100 dice in total.
import type { Rng } from "../rng.ts";
import {
  canonical as canonicalDice,
  type DiceSpec,
  MAX_DICE,
  MAX_MODIFIER,
  MAX_SIDES,
  roll as rollDice,
} from "./dice.ts";

export const MAX_EXPR_CHARS = 64;
export const MAX_TERMS = 8;
export const MAX_TOTAL_DICE = 100;

export type Term =
  | {
      readonly sign: 1 | -1;
      readonly kind: "dice";
      readonly spec: DiceSpec;
      // A success pool: the value is the number of dice showing this face or more.
      readonly pool?: number;
    }
  | { readonly sign: 1 | -1; readonly kind: "number"; readonly value: number }
  | { readonly sign: 1 | -1; readonly kind: "stat"; readonly name: string };

export interface Expr {
  readonly terms: readonly Term[];
}

export type ExprIssue =
  | "TOO_LONG"
  | "BAD_NOTATION"
  | "TOO_MANY_TERMS"
  | "COUNT_RANGE"
  | "SIDES_RANGE"
  | "KEEP_RANGE"
  | "TARGET_RANGE"
  | "MODIFIER_RANGE"
  | "NO_DICE";

export type ParseExpr =
  | { ok: true; expr: Expr }
  | { ok: false; code: ExprIssue };

const DICE = /^(\d{0,3})d(\d{1,4})(?:k([hl])(\d{1,3})|>=(\d{1,4}))?$/;
const NUMBER = /^\d{1,4}$/;
const STAT = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;

/** Never throws, whatever the input. */
export function parseExpr(input: unknown): ParseExpr {
  if (typeof input !== "string" || input.length > MAX_EXPR_CHARS)
    return { ok: false, code: "TOO_LONG" };
  const text = input.replace(/[ \t]+/g, "");
  if (text === "") return { ok: false, code: "BAD_NOTATION" };
  const parts = text.split(/(?=[+-])/);
  if (parts.length > MAX_TERMS) return { ok: false, code: "TOO_MANY_TERMS" };
  const terms: Term[] = [];
  let dice = 0;
  for (const [i, part] of parts.entries()) {
    let sign: 1 | -1 = 1;
    let body = part;
    if (body.startsWith("+") || body.startsWith("-")) {
      if (i === 0 && body.startsWith("+"))
        return { ok: false, code: "BAD_NOTATION" };
      sign = body.startsWith("-") ? -1 : 1;
      body = body.slice(1);
    }
    const d = DICE.exec(body);
    if (d) {
      const count = d[1] === "" ? 1 : Number(d[1]);
      const sides = Number(d[2]);
      if (count < 1 || count > MAX_DICE)
        return { ok: false, code: "COUNT_RANGE" };
      if (sides < 2 || sides > MAX_SIDES)
        return { ok: false, code: "SIDES_RANGE" };
      let keep: DiceSpec["keep"] = null;
      if (d[3] !== undefined) {
        const n = Number(d[4]);
        if (n < 1 || n > count) return { ok: false, code: "KEEP_RANGE" };
        keep = { mode: d[3] === "h" ? "high" : "low", n };
      }
      let pool: number | undefined;
      if (d[5] !== undefined) {
        pool = Number(d[5]);
        if (pool < 1 || pool > sides)
          return { ok: false, code: "TARGET_RANGE" };
      }
      dice += count;
      if (dice > MAX_TOTAL_DICE) return { ok: false, code: "COUNT_RANGE" };
      terms.push({
        sign,
        kind: "dice",
        spec: { count, sides, keep, modifier: 0 },
        ...(pool === undefined ? {} : { pool }),
      });
    } else if (NUMBER.test(body)) {
      const value = Number(body);
      if (value > MAX_MODIFIER) return { ok: false, code: "MODIFIER_RANGE" };
      terms.push({ sign, kind: "number", value });
    } else if (STAT.test(body)) {
      terms.push({ sign, kind: "stat", name: body });
    } else return { ok: false, code: "BAD_NOTATION" };
  }
  if (!terms.some((t) => t.kind === "dice"))
    return { ok: false, code: "NO_DICE" };
  return { ok: true, expr: { terms } };
}

export const canonicalExpr = (e: Expr) =>
  e.terms
    .map((t, i) => {
      const body =
        t.kind === "dice"
          ? termNotation(t)
          : t.kind === "number"
            ? String(t.value)
            : t.name;
      return t.sign === -1 ? `-${body}` : i === 0 ? body : `+${body}`;
    })
    .join("");

const termNotation = (t: Extract<Term, { kind: "dice" }>) =>
  `${canonicalDice(t.spec)}${t.pool === undefined ? "" : `>=${t.pool}`}`;

export const statNames = (e: Expr) => [
  ...new Set(e.terms.flatMap((t) => (t.kind === "stat" ? [t.name] : []))),
];

export type RolledTerm =
  | {
      readonly kind: "dice";
      readonly sign: 1 | -1;
      readonly notation: string;
      readonly dice: readonly number[];
      // The dice that count: kept ones, or for a pool the successes.
      readonly kept: readonly number[];
      readonly value: number;
      readonly pool?: number;
    }
  | { readonly kind: "number"; readonly sign: 1 | -1; readonly value: number }
  | {
      readonly kind: "stat";
      readonly sign: 1 | -1;
      readonly name: string;
      readonly value: number;
    };

export interface ExprResult {
  readonly expr: string;
  readonly terms: readonly RolledTerm[];
  readonly total: number;
}

/** Rolls every dice term in order. `stats` must hold a number for every stat name. */
export function rollExpr(
  rng: Rng,
  e: Expr,
  stats: Readonly<Record<string, number>>,
): ExprResult {
  const terms: RolledTerm[] = e.terms.map((t) => {
    if (t.kind === "dice") {
      const r = rollDice(rng, t.spec);
      if (t.pool !== undefined) {
        const target = t.pool;
        const hits = r.dice.flatMap((d, i) => (d >= target ? [i] : []));
        return {
          kind: "dice",
          sign: t.sign,
          notation: termNotation(t),
          dice: r.dice,
          kept: hits,
          value: hits.length,
          pool: target,
        };
      }
      return {
        kind: "dice",
        sign: t.sign,
        notation: termNotation(t),
        dice: r.dice,
        kept: r.kept,
        value: r.total,
      };
    }
    if (t.kind === "number")
      return { kind: "number", sign: t.sign, value: t.value };
    const value = stats[t.name];
    if (value === undefined)
      throw new Error(`rollExpr: no value for stat ${t.name}`);
    return { kind: "stat", sign: t.sign, name: t.name, value };
  });
  const total = terms.reduce((s, t) => s + t.sign * t.value, 0);
  return { expr: canonicalExpr(e), terms, total };
}

/**
 * The lowest and highest total an expression can make, or null when it adds a named stat
 * (unknown until someone rolls).
 */
export function exprRange(e: Expr): { min: number; max: number } | null {
  let min = 0;
  let max = 0;
  for (const t of e.terms) {
    let lo: number;
    let hi: number;
    if (t.kind === "stat") return null;
    if (t.kind === "number") lo = hi = t.value;
    else if (t.pool !== undefined) {
      lo = 0;
      hi = t.spec.count;
    } else {
      const n = t.spec.keep ? t.spec.keep.n : t.spec.count;
      lo = n;
      hi = n * t.spec.sides;
    }
    if (t.sign === 1) {
      min += lo;
      max += hi;
    } else {
      min -= hi;
      max -= lo;
    }
  }
  return { min, max };
}
