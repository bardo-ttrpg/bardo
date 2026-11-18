// Dice notation and fair rolls, ported from the old storyteller package. Notation is a closed
// grammar with hard limits, so no input can be expensive. A roll draws from the Rng it is
// given (crypto.randomInt in the CLI), never from a seed: there is no roll secret.
//
//   NdS [kh|kl K] [+|- M]      3d6   2d20kh1   4d6kh3+2   d100-5     (N defaults to 1)
//   advantage/disadvantage are 2d20kh1 / 2d20kl1; there is no other syntax.
import type { Rng } from "../rng.ts";

export const MAX_DICE = 50;
export const MAX_SIDES = 1000;
export const MAX_MODIFIER = 1000;
export const MAX_NOTATION_CHARS = 24;

export interface DiceSpec {
  readonly count: number;
  readonly sides: number;
  readonly keep: { readonly mode: "high" | "low"; readonly n: number } | null;
  readonly modifier: number;
}

export type DiceIssue =
  | "TOO_LONG"
  | "BAD_NOTATION"
  | "COUNT_RANGE"
  | "SIDES_RANGE"
  | "KEEP_RANGE"
  | "MODIFIER_RANGE";

export type ParseDice =
  | { ok: true; spec: DiceSpec }
  | { ok: false; code: DiceIssue };

const GRAMMAR =
  /^(\d{0,3})d(\d{1,4})(?:k([hl])(\d{1,3}))?(?:([+-])(\d{1,4}))?$/;

export function parseDice(notation: string): ParseDice {
  if (typeof notation !== "string" || notation.length > MAX_NOTATION_CHARS)
    return { ok: false, code: "TOO_LONG" };
  const m = GRAMMAR.exec(notation);
  if (!m) return { ok: false, code: "BAD_NOTATION" };
  const count = m[1] === "" ? 1 : Number(m[1]);
  const sides = Number(m[2]);
  if (count < 1 || count > MAX_DICE) return { ok: false, code: "COUNT_RANGE" };
  if (sides < 2 || sides > MAX_SIDES) return { ok: false, code: "SIDES_RANGE" };
  let keep: DiceSpec["keep"] = null;
  if (m[3] !== undefined) {
    const n = Number(m[4]);
    if (n < 1 || n > count) return { ok: false, code: "KEEP_RANGE" };
    keep = { mode: m[3] === "h" ? "high" : "low", n };
  }
  let modifier = 0;
  if (m[5] !== undefined) {
    modifier = Number(m[6]) * (m[5] === "-" ? -1 : 1);
    if (Math.abs(modifier) > MAX_MODIFIER)
      return { ok: false, code: "MODIFIER_RANGE" };
  }
  return { ok: true, spec: { count, sides, keep, modifier } };
}

export interface RollResult {
  readonly dice: readonly number[]; // every die in the order rolled
  readonly kept: readonly number[]; // indexes into `dice` that count
  readonly total: number;
}

export function roll(rng: Rng, spec: DiceSpec): RollResult {
  const dice = Array.from(
    { length: spec.count },
    () => 1 + rng.int(spec.sides),
  );
  let kept = dice.map((_, i) => i);
  const keep = spec.keep;
  if (keep) {
    // stable: ties keep the earlier die, so the result never depends on sort internals
    const order = [...kept].sort(
      (a, b) =>
        (keep.mode === "high"
          ? (dice[b] as number) - (dice[a] as number)
          : (dice[a] as number) - (dice[b] as number)) || a - b,
    );
    kept = order.slice(0, keep.n).sort((a, b) => a - b);
  }
  const total =
    kept.reduce((s, i) => s + (dice[i] as number), 0) + spec.modifier;
  return { dice, kept, total };
}

export const canonical = (s: DiceSpec) =>
  `${s.count}d${s.sides}${s.keep ? `k${s.keep.mode === "high" ? "h" : "l"}${s.keep.n}` : ""}${s.modifier === 0 ? "" : s.modifier > 0 ? `+${s.modifier}` : String(s.modifier)}`;

export const range = (s: DiceSpec) => {
  const n = s.keep ? s.keep.n : s.count;
  return { min: n + s.modifier, max: n * s.sides + s.modifier };
};

// A check against a difficulty: success on total >= difficulty. Natural extremes are
// reported (every kept die at its minimum or maximum) so a ruleset can decide what they mean.
export type Degree =
  | "critical_failure"
  | "failure"
  | "success"
  | "critical_success";
export function check(
  r: RollResult,
  spec: DiceSpec,
  difficulty: number,
): {
  success: boolean;
  degree: Degree;
} {
  const success = r.total >= difficulty;
  const kept = r.kept.map((i) => r.dice[i] as number);
  const allMax = kept.every((d) => d === spec.sides);
  const allMin = kept.every((d) => d === 1);
  return {
    success,
    degree: allMax
      ? "critical_success"
      : allMin
        ? "critical_failure"
        : success
          ? "success"
          : "failure",
  };
}
