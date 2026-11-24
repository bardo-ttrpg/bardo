import { isNewId } from "../campaign/path.ts";
import type { Naturals } from "../dice/dice.ts";
import { canonicalExpr, parseExpr } from "../dice/expr.ts";
import { type Refusal, refuse, type Warning } from "../errors.ts";
import { isMember } from "../guards.ts";
import { type EventLine, undoneSeqs } from "../log/events.ts";
import { type Band, bandIssues, bandText, parseBand } from "../rules/bands.ts";
import {
  EFFECT_ISSUE_TEXT,
  type Effect,
  effectsIssue,
  effectText,
  type ModifierRange,
  modifierRangeText,
  parseEffect,
  parseModifierRange,
} from "../rules/effects.ts";
import {
  type Approval,
  approveRuleText,
  naturalIssue,
  parseRuleFile,
  type Rule,
  ruleApproval,
  ruleHash,
  serializeRule,
  TIE_RULES,
  type TieRule,
} from "../rules/rule.ts";
import { gmOnlyProse, stripGmOnly } from "../secrets.ts";
import type { CommitContext } from "../world.ts";
import { type Noop, type Plan, plan, validProse } from "./plan.ts";
import type { RuleLookup } from "./roll.ts";

export const rulePath = (id: string) => `rules/${id}.md`;

/** A rule's effects and modifiers as its outputs show them: only when it states them. */
const effectsOut = (r: {
  readonly effects: readonly Effect[];
  readonly modifiers: ModifierRange | null;
}) => ({
  ...(r.effects.length ? { effects: r.effects.map(effectText) } : {}),
  ...(r.modifiers ? { modifiers: modifierRangeText(r.modifiers) } : {}),
});

/** A rule's natural faces as its outputs show them: only the ones it names. */
const naturalsOut = (n: Naturals) => ({
  ...(n.top === null ? {} : { naturalTop: n.top }),
  ...(n.bottom === null ? {} : { naturalBottom: n.bottom }),
});
const RULE_ID = /^[a-z][a-z0-9_-]{0,63}$/;

/** "<rule>:<hash>" for every approval recorded by `bardo rules approve` and not undone. */
export function recordedApprovals(
  events: readonly EventLine[],
): ReadonlySet<string> {
  const undone = undoneSeqs(events);
  const out = new Set<string>();
  for (const e of events)
    if (
      e.command === "rules" &&
      e.data.action === "approve" &&
      !undone.has(e.seq) &&
      typeof e.data.rule === "string" &&
      typeof e.data.hash === "string"
    )
      out.add(`${e.data.rule}:${e.data.hash}`);
  return out;
}

export interface RulesAddInput {
  readonly id: string;
  readonly roll: string;
  readonly bands: readonly string[];
  readonly tie: string | null;
  readonly text: string | null;
  /** The die face that lifts the check to its top band (a natural 20), if any. */
  readonly naturalTop?: number | null;
  /** The die face that drops the check to its bottom band (a natural 1), if any. */
  readonly naturalBottom?: number | null;
  /** What its outcomes do: "hit: target hp -1d8", "cost: self ammo -1" (ADR 0005). */
  readonly effects?: readonly string[];
  /** The situational modifiers a roll may add, such as "-2..+2". */
  readonly modifiers?: string | null;
}

/** A drafted check: its roll and bands as the player will be shown them. */
export interface RulesAddOutput {
  readonly id: string;
  readonly status: "draft";
  readonly roll: string;
  readonly bands: readonly string[];
  readonly tie: string | null;
  readonly naturalTop?: number;
  readonly naturalBottom?: number;
  readonly effects?: readonly string[];
  readonly modifiers?: string;
  readonly path: string;
}
/** An approved check, and what its approval was before. */
export interface RulesApproveOutput {
  readonly id: string;
  readonly status: "approved";
  readonly roll: string;
  readonly bands: readonly string[];
  readonly tie: TieRule | null;
  readonly naturalTop?: number;
  readonly naturalBottom?: number;
  readonly effects?: readonly string[];
  readonly modifiers?: string;
  readonly hash: string;
  readonly was: Approval;
}

export function decideRulesAdd(
  input: RulesAddInput,
  world: { readonly exists: boolean },
  _ctx: CommitContext,
): Plan<RulesAddOutput> | Refusal {
  if (!RULE_ID.test(input.id) || !isNewId(input.id)) return refuse("BAD_ID");
  if (world.exists)
    return refuse(
      "RULE_EXISTS",
      `rules/${input.id}.md already exists.`,
      "Show it with bardo rules show, or pick another id.",
    );
  const parsed = parseExpr(input.roll);
  if (!parsed.ok)
    return refuse(
      "BAD_DICE",
      "--roll is not a valid dice expression (for example 2d6+WITS).",
    );
  const bands: Band[] = [];
  for (const b of input.bands
    .flatMap((x) => x.split(","))
    .map((x) => x.trim())) {
    const band = parseBand(b);
    if (!band)
      return refuse(
        "USAGE",
        `A band looks like "10+:success", "7-9:partial", "-6:miss" or "7:exact" (got “${b}”).`,
      );
    bands.push(band);
  }
  let modifiers: ModifierRange | null = null;
  if (input.modifiers != null) {
    modifiers = parseModifierRange(input.modifiers);
    if (modifiers === null)
      return refuse(
        "USAGE",
        "--modifiers looks like -2..+2: from at most 0 to at least 0, each at most 100.",
      );
  }
  if (bands.length) {
    const issue = bandIssues(bands, parsed.expr, modifiers);
    if (issue)
      return refuse(
        "USAGE",
        `The bands do not fit the roll [${issue}]: list them highest first, with no gap or overlap, covering every total${modifiers ? " the allowed modifiers can make" : ""}${parsed.expr.terms.some((t) => t.kind === "stat") ? " (open-ended at both ends, since the roll adds a stat)" : ""}.`,
      );
  }
  if (input.tie !== null && !isMember(TIE_RULES, input.tie))
    return refuse("USAGE", "--tie is attacker, defender or stalemate.");
  const naturals = {
    top: input.naturalTop ?? null,
    bottom: input.naturalBottom ?? null,
  };
  const naturalWhy = naturalIssue(parsed.expr, bands, naturals);
  if (naturalWhy !== null)
    return refuse(
      "USAGE",
      `--natural-top and --natural-bottom name a face of the roll's one die that lifts the check to its top band or drops it to its bottom band; this one ${naturalWhy}.`,
    );
  const effects: Effect[] = [];
  for (const t of input.effects ?? []) {
    const e = parseEffect(t.trim());
    if (typeof e === "string")
      return refuse("USAGE", `${EFFECT_ISSUE_TEXT[e]} (got “${t}”)`);
    effects.push(e);
  }
  const effectIssue = effectsIssue(
    effects,
    bands.map((b) => b.label),
  );
  if (effectIssue !== null)
    return refuse("USAGE", EFFECT_ISSUE_TEXT[effectIssue]);
  if (input.text !== null && !validProse(input.text))
    return refuse(
      "BAD_TEXT",
      "--text must be prose of up to 8,000 characters.",
    );
  const roll = canonicalExpr(parsed.expr);
  const body = `\n# ${input.id}\n${input.text === null ? "" : `\n${input.text.trim()}\n`}`;
  const content = serializeRule(
    { id: input.id, roll, tie: input.tie, bands, naturals, effects, modifiers },
    body,
  );
  return plan({
    command: "rules",
    summary: `Drafted the check ${input.id} (${roll})`,
    data: { action: "add", rule: input.id, roll },
    changes: [{ path: rulePath(input.id), content }],
    output: {
      id: input.id,
      status: "draft",
      roll,
      bands: bands.map(bandText),
      tie: input.tie,
      ...naturalsOut(naturals),
      ...effectsOut({ effects, modifiers }),
      path: rulePath(input.id),
    },
  });
}

/** What `rules approve` would do: a plan, a no-op (already approved), or a refusal. */
export function decideRulesApprove(
  id: string,
  world: {
    readonly lookup: RuleLookup;
    readonly recorded: ReadonlySet<string>;
  },
  _ctx: CommitContext,
): Plan<RulesApproveOutput> | Noop<RulesApproveOutput> | Refusal {
  const r = ruleOf(id, world.lookup);
  if ("_tag" in r) return r;
  const { rule, text } = r;
  const hash = ruleHash(text);
  const before = ruleApproval(rule, text, world.recorded);
  const output: RulesApproveOutput = {
    id,
    status: "approved",
    roll: rule.roll,
    bands: rule.bands.map(bandText),
    tie: rule.tie,
    ...naturalsOut(rule.naturals),
    ...effectsOut(rule),
    hash,
    was: before,
  };
  if (before === "approved") return { noop: true, output };
  return plan({
    command: "rules",
    summary: `The player approved the check ${id} (${rule.roll}${rule.bands.length ? `; ${rule.bands.map(bandText).join(", ")}` : ""}${rule.modifiers ? `; modifiers ${modifierRangeText(rule.modifiers)}` : ""}${rule.effects.length ? `; effects: ${rule.effects.map(effectText).join(", ")}` : ""})`,
    data: { action: "approve", rule: id, hash, roll: rule.roll },
    changes: [{ path: rulePath(id), content: approveRuleText(text) }],
    output,
  });
}

/** The parsed rule a lookup holds, or the refusal for a missing or unreadable one. */
export function ruleOf(
  id: string,
  lookup: RuleLookup,
): { rule: Rule; text: string } | Refusal {
  if (!RULE_ID.test(id))
    return refuse("UNKNOWN_CHECK", `“${id}” is not a check name.`);
  const unknown = () =>
    refuse(
      "UNKNOWN_CHECK",
      `No rule file defines the check “${id}”.`,
      "Draft it with bardo rules add.",
    );
  if (lookup === null) return unknown();
  const { parse } = lookup;
  if (!parse.ok)
    return refuse(
      "BAD_FILE",
      `rules/${id}.md cannot be read [${parse.issue}]${parse.line ? ` (line ${parse.line})` : ""}.`,
      "Fix the file by hand, then run bardo check.",
    );
  const { rule } = parse;
  if (rule === null) return unknown();
  if (rule.id !== id)
    return refuse("BAD_FILE", `rules/${id}.md defines a different id.`);
  return { rule, text: lookup.text };
}

export interface RuleSummary {
  readonly id: string;
  readonly status: Rule["status"];
  readonly approval: Approval;
  readonly changed: boolean;
  readonly roll: string;
  readonly bands: readonly string[];
  readonly tie: TieRule | null;
  /** Only when the rule names one: the face that lifts it to its top band. */
  readonly naturalTop?: number;
  /** Only when the rule names one: the face that drops it to its bottom band. */
  readonly naturalBottom?: number;
  /** Only when the rule states them: what its outcomes do, as written. */
  readonly effects?: readonly string[];
  /** Only when the rule allows them: its modifier range. */
  readonly modifiers?: string;
}

const summary = (
  rule: Rule,
  text: string,
  recorded: ReadonlySet<string>,
): RuleSummary => {
  const approval = ruleApproval(rule, text, recorded);
  return {
    id: rule.id,
    status: rule.status,
    approval,
    changed: approval === "changed",
    roll: rule.roll,
    bands: rule.bands.map(bandText),
    tie: rule.tie,
    ...naturalsOut(rule.naturals),
    ...effectsOut(rule),
  };
};

/** Every rule file under rules/ (not rules/world/), and the ones that do not read. */
export function rulesList(
  files: readonly { readonly path: string; readonly text: string }[],
  recorded: ReadonlySet<string>,
): {
  readonly rules: readonly RuleSummary[];
  readonly unreadable: readonly { path: string; issue: string }[];
  readonly warnings: readonly Warning[];
} {
  const rules: RuleSummary[] = [];
  const unreadable: { path: string; issue: string }[] = [];
  for (const f of files) {
    const p = parseRuleFile(f.text);
    if (!p.ok) unreadable.push({ path: f.path, issue: p.issue });
    else if (p.rule) rules.push(summary(p.rule, f.text, recorded));
  }
  const warnings: Warning[] = unreadable.map((u) => ({
    code: "BAD_FILE",
    message: `${u.path} is not a readable rule [${u.issue}]. Run bardo check.`,
    path: u.path,
  }));
  return { rules, unreadable, warnings };
}

/** One rule: the party view leaves out its GM-only part. */
export function ruleShow(
  id: string,
  lookup: RuleLookup,
  recorded: ReadonlySet<string>,
  gm: boolean,
):
  | (RuleSummary & { text: string; gmText?: string; name: string | null })
  | Refusal {
  const r = ruleOf(id, lookup);
  if ("_tag" in r) return r;
  const gmText = gm ? gmOnlyProse(r.rule.body) : "";
  return {
    ...summary(r.rule, r.text, recorded),
    name: r.rule.name,
    text: stripGmOnly(r.rule.body).trim(),
    ...(gmText ? { gmText } : {}),
  };
}
