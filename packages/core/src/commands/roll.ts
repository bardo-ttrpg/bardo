import {
  canonicalExpr,
  type Expr,
  type ExprResult,
  parseExpr,
  rollExpr,
  statNames,
} from "../dice/expr.ts";
import { isRefusal, type Refusal, refuse, type Warning } from "../errors.ts";
import { SOMEONE } from "../log/perceived.ts";
import type { Rng } from "../rng.ts";
import { parseModifier } from "../rules/effects.ts";
import { resolveCheck, resolveOpposed, type Winner } from "../rules/resolve.ts";
import {
  type Rule,
  type RuleParse,
  ruleApproval,
  type TieRule,
} from "../rules/rule.ts";
import type { CalendarDef } from "../time/calendar.ts";
import {
  type EndedSeen,
  type EndedView,
  endedData,
  endedSummary,
  endedView,
  endedWitnessed,
} from "../time/timers.ts";
import { HIDDEN, type Hidden, type Lens } from "../views/lens.ts";
import { presentAt, together } from "../world/perception.ts";
import { standingAt } from "../world/whereabouts.ts";
import type { CommitContext, Entity } from "../world.ts";
import {
  type AppliedEffect,
  type AppliedView,
  appliedText,
  appliedView,
  applyEffects,
  type EffectsApplied,
  type EffectWorld,
  effectsRefusal,
  namesTarget,
  type Sides,
} from "./effects.ts";
import { type Plan, plan, type RollDraft, validLine } from "./plan.ts";
import { leakRefusal } from "./playSession.ts";
import type { RecapLeak } from "./recap.ts";
import { addsSecretStat, rollIdFor, statsOf } from "./stats.ts";

export { addsSecretStat, MAX_STAT, rollIdFor, statsOf } from "./stats.ts";

/** What a check's effects did: the band whose effects applied (null: none did), each effect, who was defeated. */
export interface EffectsOutput {
  readonly band: string | null;
  /** Who the effects counted as self: the roller, or in an opposed check the winner. */
  readonly self: string | null;
  readonly target: string | null;
  readonly applied: readonly AppliedEffect[];
  /** The dice the effects rolled, in order. */
  readonly rolls: readonly RollDraft[];
  readonly defeated: readonly string[];
  /** Who saw the check: its sides and whoever was where they were; none for --gm. */
  readonly seen: readonly string[];
  /** The durations in rounds a defeat it made ended, and who saw them end. */
  readonly ended?: readonly EndedSeen[];
}

/** One roll's output; an opposed check has both sides' rolls and the winner. */
export type SingleRollOutput = RollDraft & {
  readonly band: string | null;
  readonly effects?: EffectsOutput;
};
export interface OpposedRollOutput {
  readonly check: string;
  readonly expr: string;
  readonly who: string | null;
  readonly vs: string;
  readonly reason: string | null;
  readonly label?: string;
  readonly attacker: RollDraft;
  readonly defender: RollDraft;
  readonly winner: Winner;
  readonly effects?: EffectsOutput;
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
/** A roll without the GM's notes the view leaves out (rollView `notes`): the amount of a modifier stays. */
const unnoted = <R extends ShownRoll>(
  r: R,
  lens: Lens,
  notes: { readonly reason: boolean; readonly modReason: boolean },
): R => {
  if (lens.kind === "gm") return r;
  const { modReason: _m, ...rest } = r;
  const out = notes.modReason && r.modReason !== undefined ? (rest as R) : r;
  return notes.reason && out.reason !== null ? { ...out, reason: null } : out;
};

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

/** A check's effects as the view may see them: holders named as it knows them, secret numbers hidden. */
export interface EffectsView {
  readonly band: string | null;
  readonly self: Shown | null;
  readonly target: Shown | null;
  readonly applied: readonly AppliedView[];
  readonly rolls: readonly ShownRoll[];
  readonly defeated: readonly Shown[];
  /** What a defeat it made ended, of what the view knew of or saw this check give. */
  readonly ended: EndedView;
}
type Shown = ReturnType<Lens["display"]>;

/**
 * A check's effects as the view may see them (the belief rule for counters and conditions): all
 * of them for the GM; for a player view, none unless one of its viewers saw the check, and then
 * each on someone one of its viewers perceived at it (`perceives`), as appliedView words it, a
 * party character's counter from the value the party believed (`counterBefore`, before this check).
 */
export function effectsView(
  o: EffectsOutput,
  lens: Lens,
  counterBefore: (
    holder: string,
    counter: string,
    truth: number | null,
  ) => number | null = (_h, _c, truth) => truth,
  /** Whether the view believed the holder had the condition before this check; absent: the truth. */
  knew?: (holder: string, condition: string) => boolean,
  /** Whether one of the view's viewers perceived this person at the check (rollPerceives); absent: all. */
  perceives: (id: string) => boolean = () => true,
  /** The GM's notes the view leaves out (rollView). */
  notes: { readonly reason: boolean; readonly modReason: boolean } = {
    reason: false,
    modReason: false,
  },
): EffectsView {
  const seen = (id: string) => lens.kind === "gm" || perceives(id);
  const saw =
    lens.kind === "gm" || o.seen.some((w) => lens.viewers.includes(w));
  const now = new Map<string, number | null>();
  const held = new Map<string, boolean>();
  const applied = saw
    ? o.applied
        .filter((a) => seen(a.who))
        .map((a) => {
          if (a.kind !== "counter") {
            if (lens.kind === "gm" || !knew) return appliedView(a, lens);
            // changed as the view saw it: never "still" for what a change it did not see did
            const k = `${a.who}#${a.condition}`;
            const was = held.get(k) ?? knew(a.who, a.condition);
            held.set(k, a.op === "add");
            return appliedView(
              { ...a, changed: was !== (a.op === "add") },
              lens,
            );
          }
          const k = `${a.who}#${a.counter}`;
          const before = now.has(k)
            ? (now.get(k) ?? null)
            : counterBefore(a.who, a.counter, a.before);
          now.set(k, a.after);
          return appliedView(a, lens, before);
        })
    : [];
  return {
    band: o.band,
    self:
      o.self === null || !saw || !seen(o.self) ? null : lens.display(o.self),
    target:
      o.target === null || !saw || !seen(o.target)
        ? null
        : lens.display(o.target),
    applied,
    // each of its dice by whom it was rolled, as the view perceived them, without the GM's notes
    rolls: saw
      ? o.rolls
          .filter((r) => lens.kind === "gm" || r.gm !== true)
          .map((r) => {
            const shown = unnoted(shownRoll(lens, r), lens, notes);
            return r.who === null || lens.kind === "gm" || seen(r.who)
              ? shown
              : { ...shown, who: SOMEONE };
          })
      : [],
    defeated: saw ? o.defeated.filter(seen).map((id) => lens.display(id)) : [],
    ended: saw
      ? endedView(
          o.ended ?? [],
          lens,
          (h, c) =>
            !knew ||
            knew(h, c) ||
            o.applied.some(
              (a) =>
                seen(a.who) &&
                a.kind === "condition" &&
                a.op === "add" &&
                a.who === h &&
                a.condition === c,
            ),
        )
      : [],
  };
}

/** COUNTER_AT_ZERO for each counter the view sees a check's effects bring to 0 or below. */
export const effectsWarnings = (v: EffectsView): Warning[] =>
  v.applied.flatMap((a) =>
    a.kind === "counter" && typeof a.after === "number" && a.after <= 0
      ? [
          {
            code: "COUNTER_AT_ZERO",
            message: `${a.who.name}'s ${a.counter} is ${a.after}. What that means is the campaign's rules' call, not Bardo's.`,
          },
        ]
      : [],
  );

export type OpposedRollView = Omit<
  OpposedRollOutput,
  "attacker" | "defender" | "effects"
> & {
  readonly attacker: ShownRoll;
  readonly defender: ShownRoll;
  readonly effects?: EffectsView;
};
export type SingleRollView = ShownRoll & { readonly effects?: EffectsView };
export type RollView = SingleRollView | OpposedRollView;

/**
 * What a roll shows: each side's roll, and the effects, as the view may see them. A roller or an
 * opponent none of its viewers perceived at it (`perceives`) reads `someone`.
 */
export const rollView = (
  o: RollOutput,
  lens: Lens,
  counterBefore?: Parameters<typeof effectsView>[2],
  knew?: Parameters<typeof effectsView>[3],
  perceives: (id: string) => boolean = () => true,
  /**
   * What the party's line leaves out (docs/perception.md, "Replies"): the GM's `--reason` (on a
   * forced roll, or one about no party character) and `--mod-reason` (on one about no party
   * character). The reply is a player view, so it leaves them out too.
   */
  notes: { readonly reason: boolean; readonly modReason: boolean } = {
    reason: false,
    modReason: false,
  },
): RollView => {
  const effects =
    o.effects === undefined
      ? {}
      : {
          effects: effectsView(
            o.effects,
            lens,
            counterBefore,
            knew,
            perceives,
            notes,
          ),
        };
  const side = <W extends string | null>(id: W): W | typeof SOMEONE =>
    id === null || lens.kind === "gm" || perceives(id) ? id : SOMEONE;
  const by = <R extends ShownRoll>(r: R): R =>
    unnoted(side(r.who) === r.who ? r : { ...r, who: SOMEONE }, lens, notes);
  if ("attacker" in o) {
    const { effects: _x, ...opposed } = o;
    return {
      ...opposed,
      who: side(o.who),
      vs: side(o.vs),
      attacker: by(shownRoll(lens, o.attacker)),
      defender: by(shownRoll(lens, o.defender)),
      ...effects,
    };
  }
  if (o.effects === undefined) return by(shownRoll(lens, o));
  const { effects: _e, ...single } = o;
  return { ...by(shownRoll(lens, single)), ...effects };
};

export interface RollInput {
  readonly expr: string | null;
  readonly who: string | null;
  readonly reason: string | null;
  readonly check: string | null;
  readonly vs?: string | null;
  /** A GM-only roll (bardo roll --gm): no player view shows it or its total. */
  readonly gm?: boolean;
  /** Whom the roll is about (--target): a check's `target` effects land on them. */
  readonly target?: string | null;
  /** A short public label (--label): every view that shows the roll shows it, and it keys the roll. */
  readonly label?: string | null;
  /** A situational modifier (--mod, such as "+2") and why (--mod-reason). */
  readonly mod?: string | null;
  readonly modReason?: string | null;
  /** The target is not with the roller (story fiat): needs --reason. */
  readonly force?: boolean;
}

/** rules/<check>.md as the CLI read it: its text and parse, or null when there is none. */
export type RuleLookup = {
  readonly text: string;
  readonly parse: RuleParse;
} | null;

export interface RollWorld {
  readonly roller: Entity | null;
  readonly opponent?: Entity | null;
  readonly target?: Entity | null;
  /** What a check with effects reads and changes; a rule with effects needs it. */
  readonly effects?: EffectWorld & {
    readonly entities: ReadonlyMap<string, Entity>;
    readonly calendar: CalendarDef | null;
  };
  readonly rule: (check: string) => RuleLookup;
  readonly recorded: ReadonlySet<string>;
  /** What a public text gives away that only the GM knows (recapChecker), for --label. */
  readonly leaks?: (text: string) => RecapLeak | null;
}

/** The longest public label a roll takes. */
export const MAX_LABEL = 60;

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

/** The modifier a roll adds, or why it cannot: it needs a rule that allows it, a value in range and a reason. */
function modifierOf(
  input: RollInput,
  rule: Rule | null,
): { mod: number; reason: string | null } | Refusal {
  const text = input.mod ?? null;
  const reason = input.modReason ?? null;
  if (text === null) {
    if (reason !== null)
      return refuse("USAGE", "--mod-reason goes with --mod.");
    return { mod: 0, reason: null };
  }
  if (rule === null)
    return refuse(
      "USAGE",
      "--mod needs --check: a rule says which modifiers it allows.",
    );
  const mod = parseModifier(text);
  if (mod === null)
    return refuse("BAD_MODIFIER", "--mod is a whole number such as +2 or -1.");
  if (rule.modifiers === null)
    return refuse(
      "BAD_MODIFIER",
      `The check “${rule.id}” allows no situational modifier.`,
      "Add modifiers: (such as -2..+2) to the rule with the player, then approve it again.",
    );
  if (mod < rule.modifiers.min || mod > rule.modifiers.max)
    return refuse(
      "BAD_MODIFIER",
      `The check “${rule.id}” allows modifiers from ${rule.modifiers.min} to ${rule.modifiers.max}.`,
    );
  if (reason === null)
    return refuse(
      "REASON_REQUIRED",
      '--mod needs --mod-reason "<why>", such as "high ground".',
    );
  if (!validLine(reason, 200))
    return refuse(
      "BAD_TEXT",
      "--mod-reason must be one line of up to 200 characters.",
    );
  return { mod, reason };
}

const modText = (mod: number, reason: string | null) =>
  reason === null ? "" : ` (${mod >= 0 ? "+" : ""}${mod} ${reason})`;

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
  const targetId = input.target ?? null;
  const label = input.label ?? null;
  if (label !== null) {
    if (label.trim() === "" || !validLine(label, MAX_LABEL))
      return refuse(
        "BAD_TEXT",
        `--label must be one line of up to ${MAX_LABEL} characters.`,
      );
    // the label is the party's to read: the recap's leak check guards it (review m10-fixes-8 P3-1)
    const leak = world.leaks?.(label) ?? null;
    if (leak) return leakRefusal("The --label", leak);
  }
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
  const modifier = modifierOf(input, rule);
  if (isRefusal(modifier)) return modifier;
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
  const target = targetId === null ? null : (world.target ?? null);
  if (targetId !== null && target === null)
    return refuse("UNKNOWN_ENTITY", `Nothing has the id “${targetId}”.`);
  if (target !== null && target.header.kind === "place")
    return refuse(
      "USAGE",
      "--target names a character, an NPC or a thing, not a place.",
    );
  const force = input.force === true;
  if (force && input.reason === null)
    return refuse(
      "REASON_REQUIRED",
      'roll --force puts the target out of reach aside, so it needs --reason "<why>".',
    );
  // a plain roll about someone follows a check's reach rule: the target is where the roller is,
  // or the GM forces it, and then it is the GM's alone (review m10-fixes-9 P3-2)
  let far = false;
  const reach = world.effects;
  if (rule === null && target !== null && world.roller !== null && reach) {
    const standing = standingAt(
      reach.entities,
      reach.calendar,
      reach.engine.clock,
    );
    far =
      target.header.id !== world.roller.header.id &&
      !together(world.roller, target, standing);
    if (far && !force)
      return refuse(
        "NOT_TOGETHER",
        `${target.header.name} is not where ${world.roller.header.name} is, so a roll about them cannot be made from there.`,
        'Move them together first, or use --force --reason "<why>" for story fiat.',
      );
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
  const withEffects = rule !== null && rule.effects.length > 0;
  const effectWorld = world.effects;
  /** Who self and target are when the roller wins, and when the other side does. */
  const rollerWins: Sides = {
    self: world.roller,
    target: target ?? opposed?.opponent ?? null,
  };
  const otherWins: Sides | null = opposed
    ? { self: opposed.opponent, target: target ?? world.roller }
    : null;
  if (withEffects) {
    if (!effectWorld)
      return refuse("INTERNAL", "A check with effects needs the world.");
    if (namesTarget(rule) && world.roller !== null && !force) {
      const roller = world.roller;
      const standing = standingAt(
        effectWorld.entities,
        effectWorld.calendar,
        effectWorld.engine.clock,
      );
      const away = [rollerWins.target, otherWins?.target ?? null].filter(
        (t): t is Entity =>
          t !== null &&
          t.header.id !== roller.header.id &&
          !together(roller, t, standing),
      );
      const [first] = away;
      if (first)
        return refuse(
          "NOT_TOGETHER",
          `${first.header.name} is not where ${world.roller.header.name} is, so the check's effects cannot reach them.`,
          'Move them together first, or use --force --reason "<why>" for story fiat.',
        );
    }
    const refusal = effectsRefusal(
      rule,
      world.roller,
      otherWins ? [rollerWins, otherWins] : [rollerWins],
      { ...effectWorld, gm: input.gm === true },
    );
    if (refusal) return refusal;
  }
  const vs = opposition === null ? null : opposition.vs;
  const warnings: Warning[] = [];
  if (input.reason === null && input.check === null)
    warnings.push({
      code: "ROLL_WITHOUT_REASON",
      message: "Give every roll a --reason, so history explains it.",
    });
  const modData =
    modifier.reason === null
      ? {}
      : { mod: modifier.mod, modReason: modifier.reason };
  const draftOf = (
    n: number,
    who: string | null,
    r: ExprResult,
    band: string | null,
    natural: "top" | "bottom" | null = null,
    withMod = false,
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
    ...(withMod ? modData : {}),
    ...(label === null ? {} : { label }),
  });
  const why = input.reason ? ` (${input.reason})` : "";
  const labelled = label === null ? "" : ` — ${label}`;
  // whom it is about, by name: a player view's line keeps it only where one of its viewers
  // perceived them as it was made (log/perceived.ts)
  const about = target === null ? "" : ` about ${target.header.name}`;
  // the dice a check's effects roll belong to it: a separate check's are separate too
  const ofThis = (rolls: readonly RollDraft[]): RollDraft[] =>
    label === null ? [...rolls] : rolls.map((r) => ({ ...r, label }));
  const nameOf = (id: string) =>
    effectWorld?.entities.get(id)?.header.name ?? id;
  // Who saw the roll (a check, or someone's plain roll): its sides, and whoever perceived them
  // (world/perception.ts); nobody saw a --gm one. A roll by no one is the GM's open dice.
  const recordsSeen =
    (rule !== null || world.roller !== null) && effectWorld !== undefined;
  const seen =
    !recordsSeen || !effectWorld || input.gm
      ? []
      : [
          ...new Set(
            [
              world.roller,
              opposed?.opponent ?? null,
              far ? null : target,
            ].flatMap((e) =>
              e
                ? presentAt(
                    e,
                    effectWorld.entities,
                    effectWorld.calendar,
                    effectWorld.engine.clock,
                    effectWorld.party ?? [],
                  )
                : [],
            ),
          ),
        ].sort();
  // who perceived each person the roll involves as it was made: a player view's line names only
  // those one of its viewers perceived (log/perceived.ts)
  const seenBy = (e: Entity | null | undefined) =>
    !e || !effectWorld || input.gm
      ? []
      : presentAt(
          e,
          effectWorld.entities,
          effectWorld.calendar,
          effectWorld.engine.clock,
          effectWorld.party ?? [],
        );
  const seenData = {
    ...(recordsSeen ? { seen } : {}),
    ...(world.roller ? { whoSeen: seenBy(world.roller) } : {}),
    ...(opposed ? { vsSeen: seenBy(opposed.opponent) } : {}),
    ...(target === null
      ? {}
      : { targetName: target.header.name, targetSeen: seenBy(target) }),
  };
  const applyFor = (
    band: string | null,
    sides: Sides,
    firstRoll: number,
  ): EffectsApplied | null =>
    withEffects && effectWorld
      ? applyEffects(rng, rule, band, world.roller, sides, effectWorld, {
          seq: ctx.seq,
          firstRoll,
          reason: input.reason,
          gm: input.gm === true,
        })
      : null;
  const effectsParts = (
    applied: EffectsApplied | null,
    band: string | null,
    sides: Sides,
    head: string,
  ) => {
    if (applied === null || !effectWorld) return null;
    // the durations in rounds a defeat ended, and who saw them end
    const ended = endedWitnessed(
      applied.ended,
      effectWorld.entities,
      applied.changes,
      effectWorld.calendar,
      effectWorld.engine.clock,
      effectWorld.party ?? [],
    );
    const output: EffectsOutput = {
      band,
      self: sides.self?.header.id ?? null,
      target: sides.target?.header.id ?? null,
      applied: applied.applied,
      rolls: applied.rolls,
      defeated: applied.defeated,
      seen,
      ...(ended.length ? { ended } : {}),
    };
    const diceOf = (a: AppliedEffect) => {
      const r =
        a.kind === "counter" && a.roll !== null && !a.secret
          ? applied.rolls.find((x) => x.id === a.roll)
          : undefined;
      return r ? { ...a, dice: `${r.expr} = ${r.total}` } : a;
    };
    const lines = [
      ...applied.applied.map((a) => appliedText(a, nameOf, applied.rolls)),
      ...applied.defeated.map(
        (id) => `${nameOf(id)} is defeated and out of the fight`,
      ),
    ];
    return {
      output,
      text: `${lines.length ? `; ${lines.join("; ")}` : ""}${endedSummary(ended, nameOf)}`,
      data: {
        ...(ended.length ? { ended: endedData(ended) } : {}),
        effects: {
          band,
          self: output.self,
          target: output.target,
          applied: applied.applied.map(diceOf),
          defeated: applied.defeated,
          // the summary before the effects: a player view words them anew (log/heldText.ts)
          head,
        },
      },
      plan: {
        changes: applied.changes,
        rolls: applied.rolls,
        state: {
          ...effectWorld.engine,
          fight: applied.fight,
          timers: applied.timers,
          masks: applied.masks,
          told: applied.told,
        },
        warnings: applied.warnings,
      },
    };
  };
  if (opposition) {
    const { rule: opposedRule, vs: other } = opposition;
    const o = resolveOpposed(
      rng,
      opposedRule,
      stats,
      opposition.stats,
      modifier.mod,
    );
    const a = draftOf(
      0,
      input.who,
      o.attacker.roll,
      o.attacker.band,
      o.attacker.natural,
      true,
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
    // The winner's band applies, with the winner as self; a stalemate applies only the cost.
    const sides = o.winner === "defender" && otherWins ? otherWins : rollerWins;
    const band =
      o.winner === "attacker"
        ? (o.attacker.band ?? null)
        : o.winner === "defender"
          ? (o.defender.band ?? null)
          : null;
    const head = `${input.gm ? "GM-only: " : ""}${input.who} vs ${other}${about}: ${opposedRule.id} ${addsSecretStat(names, world.roller) ? "?" : a.total} to ${addsSecretStat(names, world.opponent ?? null) ? "?" : d.total}, ${winner === null ? "stalemate" : `${winner} wins`}${modText(modifier.mod, modifier.reason)}${labelled}`;
    const fx = effectsParts(applyFor(band, sides, 2), band, sides, head);
    return plan({
      command: "roll",
      summary: `${head}${fx?.text ?? ""}${why}`,
      data: {
        roll: a.id,
        rolls: [a.id, d.id, ...(fx?.plan.rolls.map((r) => r.id) ?? [])],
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
        ...modData,
        ...(targetId !== null ? { target: targetId } : {}),
        ...(force ? { forced: true } : {}),
        ...seenData,
        ...(fx?.data ?? {}),
      },
      rolls: [a, d, ...ofThis(fx?.plan.rolls ?? [])],
      ...(fx ? { changes: fx.plan.changes, state: fx.plan.state } : {}),
      output: {
        check: opposedRule.id,
        expr: a.expr,
        who: input.who,
        vs: other,
        reason: input.reason,
        ...(label === null ? {} : { label }),
        attacker: a,
        defender: d,
        winner: o.winner,
        ...(fx ? { effects: fx.output } : {}),
      },
      warnings: [...warnings, ...(fx?.plan.warnings ?? [])],
    });
  }
  const result = rule
    ? resolveCheck(rng, rule, stats, modifier.mod)
    : { roll: rollExpr(rng, expr, stats), band: null, natural: null };
  if (!Number.isSafeInteger(result.roll.total))
    return refuse("BAD_DICE", "The total is too large to record.");
  const draft = draftOf(
    0,
    input.who,
    result.roll,
    result.band,
    result.natural,
    true,
  );
  const band = draft.band ?? null;
  const head = `${input.gm ? "GM-only: " : ""}${input.who ?? "GM"} rolled ${rule ? `${rule.id} (${draft.expr})` : draft.expr}${about} = ${addsSecretStat(names, world.roller) ? "? (a secret stat)" : draft.total}${band ? `: ${band}${draft.naturalBand && rule ? ` (a natural ${rule.naturals[draft.naturalBand]})` : ""}` : ""}${modText(modifier.mod, modifier.reason)}${labelled}`;
  const fx = effectsParts(
    applyFor(band, rollerWins, 1),
    band,
    rollerWins,
    head,
  );
  return plan({
    command: "roll",
    summary: `${head}${fx?.text ?? ""}${why}`,
    data: {
      roll: draft.id,
      ...(fx ? { rolls: [draft.id, ...fx.plan.rolls.map((r) => r.id)] } : {}),
      expr: draft.expr,
      total: draft.total,
      who: input.who,
      reason: input.reason,
      ...(rule ? { check: rule.id, band } : {}),
      ...(draft.naturalBand ? { naturalBand: draft.naturalBand } : {}),
      ...(input.gm ? { gm: true } : {}),
      ...modData,
      ...(targetId !== null ? { target: targetId } : {}),
      // a forced roll's reason is the GM's note; forced out of the target's reach (`far`), it is
      // seen only by those who perceive the roller
      ...(force ? { forced: true } : {}),
      ...(far ? { far: true } : {}),
      ...seenData,
      ...(fx?.data ?? {}),
    },
    rolls: [draft, ...ofThis(fx?.plan.rolls ?? [])],
    ...(fx ? { changes: fx.plan.changes, state: fx.plan.state } : {}),
    output: { ...draft, band, ...(fx ? { effects: fx.output } : {}) },
    warnings: [...warnings, ...(fx?.plan.warnings ?? [])],
  });
}
