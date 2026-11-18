// bardo roll <expr> [--who] [--reason] [--check] — one fair roll, logged with its reason.
import { canonicalExpr, parseExpr, rollExpr, statNames } from "../dice/expr.ts";
import { type Refusal, refuse, type Warning } from "../errors.ts";
import type { Rng } from "../rng.ts";
import type { CommitContext, Entity } from "../world.ts";
import { type Plan, plan, validLine } from "./plan.ts";

/** The largest stat (fact or counter) a roll may add or subtract. */
export const MAX_STAT = 1_000_000;

export interface RollInput {
  readonly expr: string;
  readonly who: string | null;
  readonly reason: string | null;
  readonly check: string | null;
}

export interface RollWorld {
  // The roller, when --who names one (already looked up by the CLI).
  readonly roller: Entity | null;
  // Does rules/<check>.md exist? Approval arrives in milestone 2, so every check is a draft.
  readonly ruleExists: (check: string) => boolean;
}

const ISSUE_TEXT: Record<string, string> = {
  TOO_LONG: "The expression is longer than 64 characters.",
  BAD_NOTATION:
    "The expression is not understood. Use terms like 2d6, d20, 4d6kh3, +2 or +STR.",
  TOO_MANY_TERMS: "At most 8 terms.",
  COUNT_RANGE: "Between 1 and 50 dice per term, and 100 in all.",
  SIDES_RANGE: "A die has between 2 and 1,000 sides.",
  KEEP_RANGE: "Keep between 1 and the number of dice rolled.",
  MODIFIER_RANGE: "A number term is at most 1,000.",
  NO_DICE: "The expression rolls no dice.",
};

export function rollRefusal(
  input: RollInput,
  world: RollWorld,
): Refusal | null {
  if (input.check !== null) {
    if (!/^[a-z][a-z0-9_-]{0,63}$/.test(input.check))
      return refuse("UNKNOWN_CHECK", `“${input.check}” is not a check name.`);
    return world.ruleExists(input.check)
      ? refuse(
          "CHECK_NOT_APPROVED",
          `The check “${input.check}” has not been approved by the player.`,
        )
      : refuse(
          "UNKNOWN_CHECK",
          `No rule file defines the check “${input.check}”.`,
          "Roll plain dice, or write the rule first.",
        );
  }
  return null;
}

export function decideRoll(
  input: RollInput,
  world: RollWorld,
  ctx: CommitContext,
  rng: Rng,
): Plan | Refusal {
  const parsed = parseExpr(input.expr);
  if (!parsed.ok)
    return refuse("BAD_DICE", ISSUE_TEXT[parsed.code] ?? "Bad dice.");
  if (input.reason !== null && !validLine(input.reason, 200))
    return refuse(
      "BAD_TEXT",
      "--reason must be one line of up to 200 characters.",
    );
  const checkRefusal = rollRefusal(input, world);
  if (checkRefusal) return checkRefusal;
  const names = statNames(parsed.expr);
  if (input.who !== null && !world.roller)
    return refuse(
      "UNKNOWN_ENTITY",
      `No character or NPC has the id “${input.who}”.`,
    );
  const stats: Record<string, number> = {};
  if (names.length) {
    const roller = world.roller;
    if (!roller) return refuse("STAT_NEEDS_WHO");
    for (const name of names) {
      const key = name.toLowerCase();
      const value = roller.header.facts[key] ?? roller.header.counters[key];
      if (value === undefined)
        return refuse(
          "UNKNOWN_STAT",
          `${roller.header.id} has no fact or counter “${key}”.`,
        );
      if (typeof value !== "number" || !Number.isSafeInteger(value))
        return refuse(
          "STAT_NOT_NUMBER",
          `${roller.header.id}'s “${key}” is not a whole number.`,
        );
      if (Math.abs(value) > MAX_STAT)
        return refuse(
          "BAD_DICE",
          `${roller.header.id}'s “${key}” is ${value}; a stat added to a roll must be between -1,000,000 and 1,000,000.`,
        );
      stats[name] = value;
    }
  }
  const result = rollExpr(rng, parsed.expr, stats);
  // With the caps above a total is at most a few million; this guards the dice log's format.
  if (!Number.isSafeInteger(result.total))
    return refuse("BAD_DICE", "The total is too large to record.");
  const id = `r-${ctx.seq}`;
  const warnings: Warning[] = [];
  if (input.reason === null)
    warnings.push({
      code: "ROLL_WITHOUT_REASON",
      message: "Give every roll a --reason, so history explains it.",
    });
  const draft = {
    id,
    expr: canonicalExpr(parsed.expr),
    who: input.who,
    reason: input.reason,
    check: input.check,
    terms: result.terms,
    total: result.total,
  };
  return plan({
    command: "roll",
    summary: `${input.who ?? "GM"} rolled ${draft.expr} = ${draft.total}${input.reason ? ` (${input.reason})` : ""}`,
    data: {
      roll: id,
      expr: draft.expr,
      total: draft.total,
      who: input.who,
      reason: input.reason,
    },
    rolls: [draft],
    output: draft,
    warnings,
  });
}
