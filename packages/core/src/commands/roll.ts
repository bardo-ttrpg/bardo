// bardo roll <expr> [--who] [--reason] | --check <rule> [--who] [--vs <id>] — one fair roll,
// logged with its reason. A check rolls its rule's own dice, only once the player approved the
// rule as it stands (rules/rule.ts), and reports its band. With --vs both sides roll it.
import {
  canonicalExpr,
  type Expr,
  type ExprResult,
  parseExpr,
  rollExpr,
  statNames,
} from "../dice/expr.ts";
import { isRefusal, type Refusal, refuse, type Warning } from "../errors.ts";
import type { Rng } from "../rng.ts";
import { resolveCheck, resolveOpposed, type Winner } from "../rules/resolve.ts";
import {
  type Rule,
  type RuleParse,
  ruleApproval,
  type TieRule,
} from "../rules/rule.ts";
import { HIDDEN, type Hidden, type Lens } from "../views/lens.ts";
import type { CommitContext, Entity } from "../world.ts";
import { type Plan, plan, type RollDraft, validLine } from "./plan.ts";

/** One roll's output; an opposed check has both sides' rolls and the winner. */
export type SingleRollOutput = RollDraft & { readonly band: string | null };
export interface OpposedRollOutput {
  readonly check: string;
  readonly expr: string;
  readonly who: string | null;
  readonly vs: string;
  readonly reason: string | null;
  readonly attacker: RollDraft;
  readonly defender: RollDraft;
  readonly winner: Winner;
}
export type RollOutput = SingleRollOutput | OpposedRollOutput;

type Term = RollDraft["terms"][number];
/** A roll term as a view shows it: a secret stat's value may be hidden. */
export type ShownTerm =
  | Exclude<Term, { kind: "stat" }>
  | (Omit<Extract<Term, { kind: "stat" }>, "value"> & {
      readonly value: number | Hidden;
    });
/** A roll as a view shows it: a secret stat's value and the total it gives away may be hidden. */
export type ShownRoll = Omit<RollDraft, "terms" | "total"> & {
  readonly terms: readonly ShownTerm[];
  readonly total: number | Hidden;
};

/**
 * A roll as the view may see it: a stat that is also under the roller's secret: shows as
 * [hidden], and so does the total, which would give it away (review m2 F5). A roll recorded as
 * using a secret stat keeps it hidden whatever the roller holds now.
 */
export function shownRoll(lens: Lens, d: RollDraft): ShownRoll {
  const hidden = (t: Term) =>
    t.kind === "stat" &&
    lens.kind !== "gm" &&
    (d.secretStat === true || (d.who !== null && lens.hides(d.who, t.name)));
  if (!d.terms.some(hidden)) return d;
  return {
    ...d,
    terms: d.terms.map(
      (t): ShownTerm =>
        t.kind === "stat" && hidden(t) ? { ...t, value: HIDDEN } : t,
    ),
    total: HIDDEN,
  };
}

export type OpposedRollView = Omit<
  OpposedRollOutput,
  "attacker" | "defender"
> & { readonly attacker: ShownRoll; readonly defender: ShownRoll };
export type RollView = ShownRoll | OpposedRollView;

/** What a roll shows: each side's roll as the view may see it. */
export const rollView = (o: RollOutput, lens: Lens): RollView =>
  "attacker" in o
    ? {
        ...o,
        attacker: shownRoll(lens, o.attacker),
        defender: shownRoll(lens, o.defender),
      }
    : shownRoll(lens, o);

/** The largest stat (fact or counter) a roll may add or subtract. */
export const MAX_STAT = 1_000_000;

export interface RollInput {
  // The dice; null with --check, which rolls the rule's own dice.
  readonly expr: string | null;
  readonly who: string | null;
  readonly reason: string | null;
  readonly check: string | null;
  // An opposed check: the other side rolls the same check with its own stats.
  readonly vs?: string | null;
}

/** rules/<check>.md as the CLI read it: its text and parse, or null when there is none. */
export type RuleLookup = {
  readonly text: string;
  readonly parse: RuleParse;
} | null;

export interface RollWorld {
  // The roller, when --who names one (already looked up by the CLI).
  readonly roller: Entity | null;
  // The other side of an opposed check (--vs), looked up the same way.
  readonly opponent?: Entity | null;
  readonly rule: (check: string) => RuleLookup;
  // "<rule>:<hash>" for every approval `bardo rules approve` recorded and undo did not undo.
  readonly recorded: ReadonlySet<string>;
}

const ISSUE_TEXT: Record<string, string> = {
  TOO_LONG: "The expression is longer than 64 characters.",
  BAD_NOTATION:
    "The expression is not understood. Use terms like 2d6, d20, 4d6kh3, 6d10>=8, +2 or +STR.",
  TOO_MANY_TERMS: "At most 8 terms.",
  COUNT_RANGE: "Between 1 and 50 dice per term, and 100 in all.",
  SIDES_RANGE: "A die has between 2 and 1,000 sides.",
  KEEP_RANGE: "Keep between 1 and the number of dice rolled.",
  TARGET_RANGE: "A pool's target is between 1 and the number of sides.",
  MODIFIER_RANGE: "A number term is at most 1,000.",
  NO_DICE: "The expression rolls no dice.",
};

const CHECK_ID = /^[a-z][a-z0-9_-]{0,63}$/;

/** The approved rule a check names, or why it cannot be used. */
export function checkRule(
  check: string,
  world: Pick<RollWorld, "rule" | "recorded">,
): Rule | Refusal {
  if (!CHECK_ID.test(check))
    return refuse("UNKNOWN_CHECK", `“${check}” is not a check name.`);
  const found = world.rule(check);
  if (found === null || (found.parse.ok && found.parse.rule === null))
    return refuse(
      "UNKNOWN_CHECK",
      `No rule file defines the check “${check}”.`,
      found === null
        ? "Roll plain dice, or draft the rule with bardo rules add and ask the player."
        : `rules/${check}.md has no bardo: rule header. Draft the check with bardo rules add.`,
    );
  if (!found.parse.ok)
    return refuse(
      "BAD_FILE",
      `rules/${check}.md cannot be read [${found.parse.issue}]${found.parse.line ? ` (line ${found.parse.line})` : ""}.`,
      "Fix the file by hand, then run bardo check.",
    );
  const rule = found.parse.rule as Rule;
  if (rule.id !== check)
    return refuse(
      "BAD_FILE",
      `rules/${check}.md defines a different id.`,
      "Fix the file by hand, then run bardo check.",
    );
  const approval = ruleApproval(rule, found.text, world.recorded);
  if (approval === "draft")
    return refuse(
      "CHECK_NOT_APPROVED",
      `The check “${check}” is a draft: the player has not approved it.`,
      `Show the player bardo rules show ${check}, ask "use this rule?", and run bardo rules approve ${check} only after a yes.`,
    );
  if (approval === "changed")
    return refuse(
      "CHECK_CHANGED",
      `The check “${check}” changed after the player approved it.`,
      `Show the player bardo rules show ${check} and run bardo rules approve ${check} again only after a yes.`,
    );
  return rule;
}

/** The roller's value for each named stat, or why one cannot be used. */
export function statsOf(
  names: readonly string[],
  roller: Entity | null,
): Record<string, number> | Refusal {
  const stats: Record<string, number> = {};
  if (!names.length) return stats;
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
    // A stat that is also under secret: is the GM's: the refusal never quotes its value,
    // whatever it is now (review m2 r2 R3).
    if (Math.abs(value) > MAX_STAT)
      return refuse(
        "BAD_DICE",
        Object.hasOwn(roller.header.secret, key)
          ? `${roller.header.id}'s secret “${key}” is out of range; a stat added to a roll must be between -1,000,000 and 1,000,000.`
          : `${roller.header.id}'s “${key}” is ${value}; a stat added to a roll must be between -1,000,000 and 1,000,000.`,
      );
    stats[name] = value;
  }
  return stats;
}

/**
 * Whether a roll adds one of the roller's secret stats (a fact or counter that is also under
 * secret:): its total gives the value away, so summaries leave the total out (review m2 F5).
 */
export const addsSecretStat = (
  names: readonly string[],
  roller: Entity | null,
): boolean =>
  roller !== null &&
  names.some((n) => Object.hasOwn(roller.header.secret, n.toLowerCase()));

/** The id of the n-th roll (0-based) an event makes: r-<seq>, then r-<seq>-2, ... */
export const rollIdFor = (seq: number, n: number) =>
  n === 0 ? `r-${seq}` : `r-${seq}-${n + 1}`;

export function decideRoll(
  input: RollInput,
  world: RollWorld,
  ctx: CommitContext,
  rng: Rng,
): Plan<RollOutput> | Refusal {
  const vs = input.vs ?? null;
  if (input.expr === null && input.check === null)
    return refuse("USAGE", "Give the dice to roll, or --check <rule>.");
  if (vs !== null && input.check === null)
    return refuse("USAGE", "--vs needs --check: an opposed roll uses a rule.");
  const given = input.expr === null ? null : parseExpr(input.expr);
  if (given && !given.ok)
    return refuse("BAD_DICE", ISSUE_TEXT[given.code] ?? "Bad dice.");
  if (input.reason !== null && !validLine(input.reason, 200))
    return refuse(
      "BAD_TEXT",
      "--reason must be one line of up to 200 characters.",
    );
  let rule: Rule | null = null;
  if (input.check !== null) {
    const r = checkRule(input.check, world);
    if (isRefusal(r)) return r;
    rule = r;
    if (given?.ok && canonicalExpr(given.expr) !== rule.roll)
      return refuse(
        "USAGE",
        `The check “${rule.id}” rolls ${rule.roll}; leave the dice out (bardo roll --check ${rule.id}).`,
      );
  }
  const expr = rule ? rule.expr : (given as { ok: true; expr: Expr }).expr;
  if (input.who !== null && !world.roller)
    return refuse(
      "UNKNOWN_ENTITY",
      `No character or NPC has the id “${input.who}”.`,
    );
  if (vs !== null) {
    if (input.who === null)
      return refuse("USAGE", "--vs needs --who: the side that acts.");
    if (!world.opponent)
      return refuse(
        "UNKNOWN_ENTITY",
        `No character or NPC has the id “${vs}”.`,
      );
    if (vs === input.who)
      return refuse("USAGE", "--vs names the other side, not the roller.");
    if ((rule as Rule).tie === null)
      return refuse(
        "NO_TIE_RULE",
        `The check “${(rule as Rule).id}” does not say who wins a tie, so it cannot be opposed.`,
        "Add tie: attacker, defender or stalemate to the rule with the player, then approve it again.",
      );
  }
  const names = statNames(expr);
  const stats = statsOf(names, world.roller);
  if (isRefusal(stats)) return stats;
  const opponentStats =
    vs === null ? null : statsOf(names, world.opponent ?? null);
  if (opponentStats && isRefusal(opponentStats)) return opponentStats;
  const warnings: Warning[] = [];
  if (input.reason === null && input.check === null)
    warnings.push({
      code: "ROLL_WITHOUT_REASON",
      message: "Give every roll a --reason, so history explains it.",
    });
  const draftOf = (
    n: number,
    who: string | null,
    r: ExprResult,
    band: string | null,
  ): RollDraft => ({
    id: rollIdFor(ctx.seq, n),
    expr: canonicalExpr(expr),
    who,
    reason: input.reason,
    check: input.check,
    terms: r.terms,
    total: r.total,
    ...(rule?.bands.length ? { band } : {}),
    secretStat: addsSecretStat(
      names,
      who === vs && vs !== null ? (world.opponent ?? null) : world.roller,
    ),
  });
  const why = input.reason ? ` (${input.reason})` : "";
  if (rule && vs !== null && opponentStats) {
    const o = resolveOpposed(
      rng,
      rule as Rule & { tie: TieRule },
      stats,
      opponentStats,
    );
    const a = draftOf(0, input.who, o.attacker.roll, o.attacker.band);
    const d = draftOf(1, vs, o.defender.roll, o.defender.band);
    if (!Number.isSafeInteger(a.total) || !Number.isSafeInteger(d.total))
      return refuse("BAD_DICE", "The total is too large to record.");
    const winner =
      o.winner === "attacker" ? input.who : o.winner === "defender" ? vs : null;
    return plan({
      command: "roll",
      summary: `${input.who} vs ${vs}: ${rule.id} ${addsSecretStat(names, world.roller) ? "?" : a.total} to ${addsSecretStat(names, world.opponent ?? null) ? "?" : d.total}, ${winner === null ? "stalemate" : `${winner} wins`}${why}`,
      data: {
        roll: a.id,
        rolls: [a.id, d.id],
        expr: a.expr,
        who: input.who,
        vs,
        check: rule.id,
        totals: [a.total, d.total],
        bands: [a.band ?? null, d.band ?? null],
        winner: o.winner,
        reason: input.reason,
      },
      rolls: [a, d],
      output: {
        check: rule.id,
        expr: a.expr,
        who: input.who,
        vs,
        reason: input.reason,
        attacker: a,
        defender: d,
        winner: o.winner,
      },
      warnings,
    });
  }
  const result = rule
    ? resolveCheck(rng, rule, stats)
    : { roll: rollExpr(rng, expr, stats), band: null };
  // With the caps above a total is at most a few million; this guards the dice log's format.
  if (!Number.isSafeInteger(result.roll.total))
    return refuse("BAD_DICE", "The total is too large to record.");
  const draft = draftOf(0, input.who, result.roll, result.band);
  const band = draft.band ?? null;
  return plan({
    command: "roll",
    summary: `${input.who ?? "GM"} rolled ${rule ? `${rule.id} (${draft.expr})` : draft.expr} = ${addsSecretStat(names, world.roller) ? "? (a secret stat)" : draft.total}${band ? `: ${band}` : ""}${why}`,
    data: {
      roll: draft.id,
      expr: draft.expr,
      total: draft.total,
      who: input.who,
      reason: input.reason,
      ...(rule ? { check: rule.id, band } : {}),
    },
    rolls: [draft],
    output: { ...draft, band },
    warnings,
  });
}
