import { canonicalExpr, type Expr, parseExpr } from "../dice/expr.ts";
import { CONDITION, isManagedKey, validKey } from "../entity/entityFile.ts";
import { parseDuration } from "../time/duration.ts";

/** Who an effect lands on: the side that rolled (or won), or the check's target. */
export type EffectWho = "self" | "target";

/** How a counter changes: set to a number, by a number, or by what dice roll. */
export type CounterChange =
  | { readonly kind: "set"; readonly value: number }
  | { readonly kind: "by"; readonly sign: 1 | -1; readonly amount: number }
  | { readonly kind: "dice"; readonly sign: 1 | -1; readonly expr: Expr };

/** How long a condition lasts: a number of rounds of the running fight, or time on the clock. */
export type Duration =
  | { readonly kind: "rounds"; readonly rounds: number }
  | { readonly kind: "clock"; readonly text: string };

export type EffectAction =
  | {
      readonly kind: "counter";
      readonly who: EffectWho;
      readonly counter: string;
      readonly change: CounterChange;
    }
  | {
      readonly kind: "condition";
      readonly who: EffectWho;
      readonly op: "add" | "remove";
      readonly condition: string;
      readonly duration: Duration | null;
    };

/** One line of a rule's effects: what an outcome band does, or (band "cost") what every roll costs. */
export interface Effect {
  readonly band: string;
  readonly action: EffectAction;
}

/** The band name a cost line uses: no band of a rule with effects may take it. */
export const COST = "cost";
export const MAX_EFFECTS = 24;
export const MAX_COSTS = 4;
export const MAX_EFFECT_CHARS = 120;
export const MAX_ROUNDS = 100;
export const MAX_SITUATIONAL_MODIFIER = 100;
/** The largest number a counter change states (+n, -n, =n). */
export const MAX_CHANGE = 1_000_000;

export type EffectIssue =
  | "BAD_EFFECT"
  | "BAD_COST"
  | "EFFECT_BAND"
  | "TOO_MANY_EFFECTS";

const WHO = /^(self|target)$/;
const NUM = /^\d{1,7}$/;

export function parseDurationText(text: string): Duration | null {
  const r = /^(\d{1,3})r$/.exec(text);
  if (r) {
    const rounds = Number(r[1]);
    return rounds >= 1 && rounds <= MAX_ROUNDS
      ? { kind: "rounds", rounds }
      : null;
  }
  return parseDuration(text).ok ? { kind: "clock", text } : null;
}

export const durationText = (d: Duration) =>
  d.kind === "rounds" ? `${d.rounds}r` : d.text;

function parseChange(text: string): CounterChange | null {
  const sign = text[0];
  const rest = text.slice(1);
  if (sign === "=")
    return NUM.test(rest) && Number(rest) <= MAX_CHANGE
      ? { kind: "set", value: Number(rest) }
      : null;
  if (sign !== "+" && sign !== "-") return null;
  const s = sign === "+" ? 1 : -1;
  if (NUM.test(rest))
    return Number(rest) <= MAX_CHANGE
      ? { kind: "by", sign: s, amount: Number(rest) }
      : null;
  if (rest.startsWith("+") || rest.startsWith("-")) return null;
  const p = parseExpr(rest);
  return p.ok ? { kind: "dice", sign: s, expr: p.expr } : null;
}

export const counterChangeText = (c: CounterChange) =>
  c.kind === "set"
    ? `=${c.value}`
    : `${c.sign === 1 ? "+" : "-"}${c.kind === "by" ? c.amount : canonicalExpr(c.expr)}`;

/**
 * The action of one effect, as written after its band: `target hp -1d8+STR`, `self ammo -1`,
 * `target hp =0`, `target gains bleeding for 2r`, `self gains hidden for 10m`, `target loses
 * prone`. Null when it is not one.
 */
export function parseAction(text: string): EffectAction | null {
  const words = text.trim().split(/\s+/);
  const [who, second, third, fourth, fifth, ...more] = words;
  if (who === undefined || !WHO.test(who) || second === undefined) return null;
  const w = who as EffectWho;
  if (
    (second === "gains" || second === "loses") &&
    third !== undefined &&
    CONDITION.test(third)
  ) {
    if (more.length) return null;
    if (second === "loses")
      return fourth === undefined
        ? {
            kind: "condition",
            who: w,
            op: "remove",
            condition: third,
            duration: null,
          }
        : null;
    if (fourth === undefined)
      return {
        kind: "condition",
        who: w,
        op: "add",
        condition: third,
        duration: null,
      };
    const d =
      fourth === "for" && fifth !== undefined ? parseDurationText(fifth) : null;
    return d
      ? { kind: "condition", who: w, op: "add", condition: third, duration: d }
      : null;
  }
  if (third === undefined || fourth !== undefined) return null;
  const counter = second.toLowerCase();
  if (counter !== second || !validKey(counter) || isManagedKey(counter))
    return null;
  const change = parseChange(third);
  return change ? { kind: "counter", who: w, counter, change } : null;
}

export function actionText(a: EffectAction): string {
  if (a.kind === "counter")
    return `${a.who} ${a.counter} ${counterChangeText(a.change)}`;
  if (a.op === "remove") return `${a.who} loses ${a.condition}`;
  return `${a.who} gains ${a.condition}${a.duration ? ` for ${durationText(a.duration)}` : ""}`;
}

/** A cost is a fixed amount the roller pays: `self <counter> -<n>`. */
const isCost = (a: EffectAction) =>
  a.kind === "counter" &&
  a.who === "self" &&
  a.change.kind === "by" &&
  a.change.sign === -1;

/** `hit: target hp -1d8` -> an effect; an issue when it is not one. */
export function parseEffect(text: string): Effect | EffectIssue {
  if (typeof text !== "string" || text.length > MAX_EFFECT_CHARS)
    return "BAD_EFFECT";
  const colon = text.indexOf(":");
  if (colon < 0) return "BAD_EFFECT";
  const band = text.slice(0, colon).trim();
  const action = parseAction(text.slice(colon + 1));
  if (band === "" || action === null)
    return band === COST ? "BAD_COST" : "BAD_EFFECT";
  if (band === COST && !isCost(action)) return "BAD_COST";
  return { band, action };
}

export const effectText = (e: Effect) => `${e.band}: ${actionText(e.action)}`;

/** Whether effects name only the rule's bands (or cost), and stay within the caps. */
export function effectsIssue(
  effects: readonly Effect[],
  bandLabels: readonly string[],
): EffectIssue | null {
  if (effects.length > MAX_EFFECTS) return "TOO_MANY_EFFECTS";
  if (effects.filter((e) => e.band === COST).length > MAX_COSTS)
    return "TOO_MANY_EFFECTS";
  if (effects.some((e) => e.band !== COST) && bandLabels.includes(COST))
    return "EFFECT_BAND";
  for (const e of effects)
    if (e.band !== COST && !bandLabels.includes(e.band)) return "EFFECT_BAND";
  return null;
}

export const EFFECT_ISSUE_TEXT: Record<EffectIssue, string> = {
  BAD_EFFECT:
    'An effect looks like "hit: target hp -1d8+STR", "hit: target hp -3", "miss: self gains off-balance for 1r", "hit: target gains bleeding for 10m" or "hit: target loses hidden".',
  BAD_COST:
    'A cost is a fixed amount the roller pays, like "cost: self ammo -1".',
  EFFECT_BAND:
    'Every effect names one of the rule\'s bands (or "cost"), and no band is called cost.',
  TOO_MANY_EFFECTS: `A rule states at most ${MAX_EFFECTS} effects, ${MAX_COSTS} of them costs.`,
};

/** A rule's allowed situational modifiers: from min to max, inclusive. */
export interface ModifierRange {
  readonly min: number;
  readonly max: number;
}

const signed = (n: number) => (n > 0 ? `+${n}` : `${n}`);
export const modifierRangeText = (m: ModifierRange) =>
  `${signed(m.min)}..${signed(m.max)}`;

/** `-2..+2` -> the range; null when it is not one (min <= 0 <= max, at most 100 either way). */
export function parseModifierRange(text: string): ModifierRange | null {
  const m = /^([+-]?\d{1,3})\.\.([+-]?\d{1,3})$/.exec(text.trim());
  if (!m) return null;
  const min = Number(m[1]);
  const max = Number(m[2]);
  if (
    min > 0 ||
    max < 0 ||
    min === max ||
    Math.abs(min) > MAX_SITUATIONAL_MODIFIER ||
    Math.abs(max) > MAX_SITUATIONAL_MODIFIER
  )
    return null;
  return { min, max };
}

/** `+2`, `-1` or `0` -> the number; null otherwise. */
export function parseModifier(text: string): number | null {
  const m = /^[+-]?\d{1,3}$/.exec(text.trim());
  if (!m) return null;
  const n = Number(text.trim());
  return Number.isSafeInteger(n) ? n : null;
}
