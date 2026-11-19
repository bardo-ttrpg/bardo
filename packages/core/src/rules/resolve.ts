// Resolving a named check: the rule's roll with the roller's stats, read against its bands.
// Ported from the old resolveCheck, outcome_bands and opposed_check resolvers, with the seeded
// roll replaced by the Rng the CLI passes in (crypto.randomInt), so a result cannot be
// predicted or replayed.
import { type ExprResult, rollExpr } from "../dice/expr.ts";
import type { Rng } from "../rng.ts";
import { type Band, bandIndexFor } from "./bands.ts";
import type { Rule, TieRule } from "./rule.ts";

export interface CheckResult {
  readonly roll: ExprResult;
  readonly band: string | null; // null when the rule has no bands
}

export function resolveCheck(
  rng: Rng,
  rule: Rule,
  stats: Readonly<Record<string, number>>,
): CheckResult {
  const roll = rollExpr(rng, rule.expr, stats);
  return { roll, band: bandOf(rule.bands, roll.total) };
}

export const bandOf = (bands: readonly Band[], total: number) => {
  if (bands.length === 0) return null;
  const i = bandIndexFor(bands, total);
  // Parsed rules tile every total; this only guards a hand-built one.
  return i < 0 ? null : (bands[i] as Band).label;
};

export type Winner = "attacker" | "defender" | "stalemate";

export interface OpposedResult {
  readonly attacker: CheckResult;
  readonly defender: CheckResult;
  readonly winner: Winner;
}

/**
 * Both sides roll the rule's roll with their own stats, in two independent rolls; the higher
 * total wins and the rule's stated tie rule settles a tie (it is never defaulted).
 */
export function resolveOpposed(
  rng: Rng,
  rule: Rule & { readonly tie: TieRule },
  attackerStats: Readonly<Record<string, number>>,
  defenderStats: Readonly<Record<string, number>>,
): OpposedResult {
  const attacker = resolveCheck(rng, rule, attackerStats);
  const defender = resolveCheck(rng, rule, defenderStats);
  const a = attacker.roll.total;
  const d = defender.roll.total;
  return {
    attacker,
    defender,
    winner: a > d ? "attacker" : d > a ? "defender" : rule.tie,
  };
}
