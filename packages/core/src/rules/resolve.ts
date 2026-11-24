import { naturalOf } from "../dice/dice.ts";
import { type ExprResult, rollExpr } from "../dice/expr.ts";
import type { Rng } from "../rng.ts";
import { type Band, bandIndexFor } from "./bands.ts";
import type { Rule, TieRule } from "./rule.ts";

export interface CheckResult {
  readonly roll: ExprResult;
  readonly band: string | null;
  /** The index of its band (0 is the top), or -1 for a rule without bands. */
  readonly rank: number;
  /** Whether a natural face of the rule set the band, not the total. */
  readonly natural: "top" | "bottom" | null;
}

/** The faces that count of the roll's one die term (what a natural face is read from). */
const keptOfDie = (roll: ExprResult): number[] => {
  const dice = roll.terms.flatMap((t) => (t.kind === "dice" ? [t] : []));
  const [term] = dice;
  if (dice.length !== 1 || term === undefined) return [];
  return term.kept.flatMap((i) => {
    const f = term.dice[i];
    return f === undefined ? [] : [f];
  });
};

/** Rolls a check; a situational modifier `mod` is added to the total before its band is read. */
export function resolveCheck(
  rng: Rng,
  rule: Rule,
  stats: Readonly<Record<string, number>>,
  mod = 0,
): CheckResult {
  const rolled = rollExpr(rng, rule.expr, stats);
  const roll = mod === 0 ? rolled : { ...rolled, total: rolled.total + mod };
  if (rule.bands.length === 0)
    return { roll, band: null, rank: -1, natural: null };
  const natural = naturalOf(keptOfDie(roll), rule.naturals);
  const rank =
    natural === "top"
      ? 0
      : natural === "bottom"
        ? rule.bands.length - 1
        : bandIndexFor(rule.bands, roll.total);
  return { roll, band: rule.bands[rank]?.label ?? null, rank, natural };
}

export const bandOf = (bands: readonly Band[], total: number) => {
  if (bands.length === 0) return null;
  return bands[bandIndexFor(bands, total)]?.label ?? null;
};

export type Winner = "attacker" | "defender" | "stalemate";

export interface OpposedResult {
  readonly attacker: CheckResult;
  readonly defender: CheckResult;
  readonly winner: Winner;
}

/**
 * Both sides roll the rule's roll with their own stats, in two independent rolls. The side in
 * the better band wins (only a natural face can put the lower total there); in the same band
 * the higher total wins, and the rule's stated tie rule settles a tie (it is never defaulted).
 * A situational modifier `mod` is the attacker's.
 */
export function resolveOpposed(
  rng: Rng,
  rule: Rule & { readonly tie: TieRule },
  attackerStats: Readonly<Record<string, number>>,
  defenderStats: Readonly<Record<string, number>>,
  mod = 0,
): OpposedResult {
  const attacker = resolveCheck(rng, rule, attackerStats, mod);
  const defender = resolveCheck(rng, rule, defenderStats);
  const byBand = defender.rank - attacker.rank;
  const byTotal = attacker.roll.total - defender.roll.total;
  const by = byBand !== 0 ? byBand : byTotal;
  return {
    attacker,
    defender,
    winner: by > 0 ? "attacker" : by < 0 ? "defender" : rule.tie,
  };
}
