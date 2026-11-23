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
  readonly expr: string | null;
  readonly who: string | null;
  readonly reason: string | null;
  readonly check: string | null;
  readonly vs?: string | null;
  /** A GM-only roll (bardo roll --gm): no player view shows it or its total. */
  readonly gm?: boolean;
}

/** rules/<check>.md as the CLI read it: its text and parse, or null when there is none. */
export type RuleLookup = {
  readonly text: string;
  readonly parse: RuleParse;
} | null;

export interface RollWorld {
  readonly roller: Entity | null;
  readonly opponent?: Entity | null;
  readonly rule: (check: string) => RuleLookup;
  readonly recorded: ReadonlySet<string>;
}

const ISSUE_TEXT: Record<string, string> = {
  TOO_LONG: "The expression is longer than 64 characters.",
  BAD_NOTATION:
    "The expression is not understood. Use terms like 2d6, d20, 4d6kh3, 6d10>=8, 3d6!, 4dF, 2d6r1, +2 or +STR.",
  TOO_MANY_TERMS: "At most 8 terms.",
  COUNT_RANGE: "Between 1 and 50 dice per term, and 100 in all.",
  SIDES_RANGE: "A die has between 2 and 1,000 sides.",
  KEEP_RANGE: "Keep between 1 and the number of dice rolled.",
  TARGET_RANGE: "A pool's target is between 1 and the number of sides.",
  MODIFIER_RANGE: "A number term is at most 1,000.",
  NO_DICE: "The expression rolls no dice.",
  REROLL_RANGE:
    "A reroll threshold (2d6r1) is between 1 and one less than the number of sides.",
  BAD_COMBINATION:
    "Exploding dice (!) cannot keep (kh, kl), and Fudge dice (dF) take no !, r, k or >=.",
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
  if (found === null)
    return refuse(
      "UNKNOWN_CHECK",
      `No rule file defines the check “${check}”.`,
      "Roll plain dice, or draft the rule with bardo rules add and ask the player.",
    );
  const { parse } = found;
  if (!parse.ok)
    return refuse(
      "BAD_FILE",
      `rules/${check}.md cannot be read [${parse.issue}]${parse.line ? ` (line ${parse.line})` : ""}.`,
      "Fix the file by hand, then run bardo check.",
    );
  const { rule } = parse;
  if (rule === null)
    return refuse(
      "UNKNOWN_CHECK",
      `No rule file defines the check “${check}”.`,
      `rules/${check}.md has no bardo: rule header. Draft the check with bardo rules add.`,
    );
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

/**
 * What a roll asks for. With a check the dice are optional (they must be the rule's own) and
 * there may be an opponent; without one the dice are required and there is nobody to oppose.
 */
type Asked =
  | {
      readonly check: string;
      readonly given: Expr | null;
      readonly vs: string | null;
    }
  | { readonly check: null; readonly given: Expr; readonly vs: null };

/** The same roll once the rule is loaded: a rule roll has the rule's dice, a plain one has none of the rest. */
type Rolling =
  | { readonly rule: Rule; readonly expr: Expr; readonly vs: string | null }
  | { readonly rule: null; readonly expr: Expr; readonly vs: null };

/** The opposed side, once the rule says who wins a tie and the opponent's stats are read. */
interface Opposition {
  readonly vs: string;
  readonly rule: Rule & { readonly tie: TieRule };
  readonly stats: Record<string, number>;
}

function parseGiven(text: string): Expr | Refusal {
  const r = parseExpr(text);
  return r.ok ? r.expr : refuse("BAD_DICE", ISSUE_TEXT[r.code] ?? "Bad dice.");
}

function askedOf(input: RollInput): Asked | Refusal {
  const vs = input.vs ?? null;
  if (input.check !== null) {
    const given = input.expr === null ? null : parseGiven(input.expr);
    return isRefusal(given) ? given : { check: input.check, given, vs };
  }
  if (input.expr === null)
    return refuse("USAGE", "Give the dice to roll, or --check <rule>.");
  if (vs !== null)
    return refuse("USAGE", "--vs needs --check: an opposed roll uses a rule.");
  const given = parseGiven(input.expr);
  return isRefusal(given) ? given : { check: null, given, vs: null };
}

export function decideRoll(
  input: RollInput,
  world: RollWorld,
  ctx: CommitContext,
  rng: Rng,
): Plan<RollOutput> | Refusal {
  const asked = askedOf(input);
  if (isRefusal(asked)) return asked;
  if (input.reason !== null && !validLine(input.reason, 200))
    return refuse(
      "BAD_TEXT",
      "--reason must be one line of up to 200 characters.",
    );
  let rolling: Rolling;
  if (asked.check === null)
    rolling = { rule: null, expr: asked.given, vs: null };
  else {
    const r = checkRule(asked.check, world);
    if (isRefusal(r)) return r;
    if (asked.given && canonicalExpr(asked.given) !== r.roll)
      return refuse(
        "USAGE",
        `The check “${r.id}” rolls ${r.roll}; leave the dice out (bardo roll --check ${r.id}).`,
      );
    rolling = { rule: r, expr: r.expr, vs: asked.vs };
  }
  const { rule, expr } = rolling;
  if (input.who !== null && !world.roller)
    return refuse(
      "UNKNOWN_ENTITY",
      `No character or NPC has the id “${input.who}”.`,
    );
  let opposed: {
    vs: string;
    rule: Opposition["rule"];
    opponent: Entity;
  } | null = null;
  if (rolling.vs !== null) {
    const other = rolling.vs;
    if (input.who === null)
      return refuse("USAGE", "--vs needs --who: the side that acts.");
    const opponent = world.opponent;
    if (!opponent)
      return refuse(
        "UNKNOWN_ENTITY",
        `No character or NPC has the id “${other}”.`,
      );
    if (other === input.who)
      return refuse("USAGE", "--vs names the other side, not the roller.");
    if (rolling.rule.tie === null)
      return refuse(
        "NO_TIE_RULE",
        `The check “${rolling.rule.id}” does not say who wins a tie, so it cannot be opposed.`,
        "Add tie: attacker, defender or stalemate to the rule with the player, then approve it again.",
      );
    opposed = {
      vs: other,
      rule: { ...rolling.rule, tie: rolling.rule.tie },
      opponent,
    };
  }
  const names = statNames(expr);
  const stats = statsOf(names, world.roller);
  if (isRefusal(stats)) return stats;
  let opposition: Opposition | null = null;
  if (opposed) {
    const theirs = statsOf(names, opposed.opponent);
    if (isRefusal(theirs)) return theirs;
    opposition = { vs: opposed.vs, rule: opposed.rule, stats: theirs };
  }
  const vs = opposition === null ? null : opposition.vs;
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
    natural: "top" | "bottom" | null = null,
  ): RollDraft => ({
    id: rollIdFor(ctx.seq, n),
    expr: canonicalExpr(expr),
    who,
    reason: input.reason,
    check: input.check,
    terms: r.terms,
    total: r.total,
    ...(rule?.bands.length ? { band } : {}),
    ...(natural === null ? {} : { naturalBand: natural }),
    secretStat: addsSecretStat(
      names,
      who === vs && vs !== null ? (world.opponent ?? null) : world.roller,
    ),
    ...(input.gm ? { gm: true } : {}),
  });
  const why = input.reason ? ` (${input.reason})` : "";
  if (opposition) {
    const { rule: opposedRule, vs: other } = opposition;
    const o = resolveOpposed(rng, opposedRule, stats, opposition.stats);
    const a = draftOf(
      0,
      input.who,
      o.attacker.roll,
      o.attacker.band,
      o.attacker.natural,
    );
    const d = draftOf(
      1,
      other,
      o.defender.roll,
      o.defender.band,
      o.defender.natural,
    );
    if (!Number.isSafeInteger(a.total) || !Number.isSafeInteger(d.total))
      return refuse("BAD_DICE", "The total is too large to record.");
    const winner =
      o.winner === "attacker"
        ? input.who
        : o.winner === "defender"
          ? other
          : null;
    return plan({
      command: "roll",
      summary: `${input.gm ? "GM-only: " : ""}${input.who} vs ${other}: ${opposedRule.id} ${addsSecretStat(names, world.roller) ? "?" : a.total} to ${addsSecretStat(names, world.opponent ?? null) ? "?" : d.total}, ${winner === null ? "stalemate" : `${winner} wins`}${why}`,
      data: {
        roll: a.id,
        rolls: [a.id, d.id],
        expr: a.expr,
        who: input.who,
        vs: other,
        check: opposedRule.id,
        totals: [a.total, d.total],
        bands: [a.band ?? null, d.band ?? null],
        ...(a.naturalBand || d.naturalBand
          ? { naturalBands: [a.naturalBand ?? null, d.naturalBand ?? null] }
          : {}),
        winner: o.winner,
        reason: input.reason,
        ...(input.gm ? { gm: true } : {}),
      },
      rolls: [a, d],
      output: {
        check: opposedRule.id,
        expr: a.expr,
        who: input.who,
        vs: other,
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
    : { roll: rollExpr(rng, expr, stats), band: null, natural: null };
  if (!Number.isSafeInteger(result.roll.total))
    return refuse("BAD_DICE", "The total is too large to record.");
  const draft = draftOf(0, input.who, result.roll, result.band, result.natural);
  const band = draft.band ?? null;
  return plan({
    command: "roll",
    summary: `${input.gm ? "GM-only: " : ""}${input.who ?? "GM"} rolled ${rule ? `${rule.id} (${draft.expr})` : draft.expr} = ${addsSecretStat(names, world.roller) ? "? (a secret stat)" : draft.total}${band ? `: ${band}${draft.naturalBand && rule ? ` (a natural ${rule.naturals[draft.naturalBand]})` : ""}` : ""}${why}`,
    data: {
      roll: draft.id,
      expr: draft.expr,
      total: draft.total,
      who: input.who,
      reason: input.reason,
      ...(rule ? { check: rule.id, band } : {}),
      ...(draft.naturalBand ? { naturalBand: draft.naturalBand } : {}),
      ...(input.gm ? { gm: true } : {}),
    },
    rolls: [draft],
    output: { ...draft, band },
    warnings,
  });
}
