import type { Naturals } from "../dice/dice.ts";
import { canonicalExpr, type Expr, parseExpr } from "../dice/expr.ts";
import { groupAt, isMember } from "../guards.ts";
import { sha256Hex } from "../hash.ts";
import { withoutComment } from "../lineText.ts";
import { utf8Length } from "../text.ts";
import { type Band, bandIssues, bandText, parseBand } from "./bands.ts";
import {
  type Effect,
  effectsIssue,
  effectText,
  type ModifierRange,
  modifierRangeText,
  parseEffect,
  parseModifierRange,
} from "./effects.ts";

export type TieRule = "attacker" | "defender" | "stalemate";
export const TIE_RULES: readonly TieRule[] = [
  "attacker",
  "defender",
  "stalemate",
];
export const MAX_RULE_FILE_BYTES = 64 * 1024;

export interface Rule {
  readonly id: string;
  readonly name: string | null;
  readonly status: "draft" | "approved";
  readonly roll: string;
  readonly expr: Expr;
  readonly tie: TieRule | null;
  readonly bands: readonly Band[];
  /** The faces of its one die term that lift it to its top band and drop it to its bottom band. */
  readonly naturals: Naturals;
  /** What its outcomes do (and what every roll costs), in the order written: none for most rules. */
  readonly effects: readonly Effect[];
  /** The situational modifiers a roll of it may add, with a stated reason; null: none. */
  readonly modifiers: ModifierRange | null;
  readonly approvedHash: string | null;
  readonly body: string;
}

export const NO_NATURALS: Naturals = { top: null, bottom: null };

/**
 * Why a rule's natural faces do not fit its roll, or null when they do (or it names none). A
 * natural face needs bands to lift to, one die term that adds its faces (not a pool, not Fudge
 * dice, not exploding dice), and a face that die has; the top and bottom faces differ.
 */
export function naturalIssue(
  expr: Expr,
  bands: readonly Band[],
  n: Naturals,
): string | null {
  if (n.top === null && n.bottom === null) return null;
  if (bands.length === 0) return "needs bands to lift to";
  const dice = expr.terms.flatMap((t) => (t.kind === "dice" ? [t] : []));
  const [term] = dice;
  if (dice.length !== 1 || term === undefined)
    return "needs a roll with exactly one die term";
  if (
    term.sign !== 1 ||
    term.pool !== undefined ||
    term.spec.fudge ||
    term.spec.explode
  )
    return "needs a die term that adds its faces (not a pool, Fudge or exploding dice)";
  for (const f of [n.top, n.bottom])
    if (f !== null && (f < 1 || f > term.spec.sides))
      return `is not a face of a d${term.spec.sides}`;
  if (n.top !== null && n.top === n.bottom)
    return "names the same face for the top and the bottom";
  return null;
}

export type RuleParse =
  | { readonly ok: true; readonly rule: Rule }
  | { readonly ok: true; readonly rule: null }
  | { readonly ok: false; readonly issue: string; readonly line?: number };

const ID = /^[a-z][a-z0-9_-]{0,63}$/;
const HASH = /^[0-9a-f]{64}$/;
const STATUS_LINE = /^status:/;
const HASH_LINE = /^approved_hash:/;

function header(text: string): { lines: string[]; end: number } | null {
  const lines = text.split("\n");
  if ((lines[0] ?? "").replace(/\r$/, "") !== "---") return null;
  const end = lines.findIndex(
    (l, i) => i > 0 && l.replace(/\r$/, "") === "---",
  );
  return end < 0 ? null : { lines, end };
}

/**
 * The approval hash: SHA-256 of the file without its front matter's status and approved_hash
 * lines. Every other byte counts.
 */
export function ruleHash(text: string): string {
  const h = header(text);
  if (!h) return sha256Hex(text);
  const kept = h.lines.filter(
    (l, i) =>
      !(i > 0 && i < h.end && (STATUS_LINE.test(l) || HASH_LINE.test(l))),
  );
  return sha256Hex(kept.join("\n"));
}

const unquote = (v: string) => {
  if (!v.startsWith('"')) return v;
  try {
    const s = JSON.parse(v);
    return typeof s === "string" ? s : null;
  } catch {
    return null;
  }
};

export function parseRuleFile(text: string): RuleParse {
  if (utf8Length(text) > MAX_RULE_FILE_BYTES)
    return { ok: false, issue: "TOO_LARGE" };
  const h = header(text);
  if (!h) return { ok: true, rule: null };
  const head = h.lines.slice(1, h.end).map((l) => l.replace(/\r$/, ""));
  if (!head.some((l) => /^bardo:\s*rule\s*$/.test(l)))
    return { ok: true, rule: null };
  const seen = new Set<string>();
  let id = "";
  let name: string | null = null;
  let status: Rule["status"] | null = null;
  let roll: string | null = null;
  let tie: TieRule | null = null;
  let approvedHash: string | null = null;
  const naturals = {
    top: null as number | null,
    bottom: null as number | null,
  };
  const bands: Band[] = [];
  const effects: Effect[] = [];
  const effectLines: number[] = [];
  let modifiers: ModifierRange | null = null;
  let block: "bands" | "effects" | null = null;
  for (const [i, raw] of head.entries()) {
    const line = i + 2;
    const fail = (issue: string) => ({ ok: false as const, issue, line });
    if (raw.trim() === "" || raw.trimStart().startsWith("#")) continue;
    if (block === "bands" && raw.startsWith("  ")) {
      const m = /^ {2}- (.*)$/.exec(raw);
      const b = m ? parseBand(groupAt(m, 1).trim()) : null;
      if (!b) return fail("BAD_BAND");
      bands.push(b);
      continue;
    }
    if (block === "effects" && raw.startsWith("  ")) {
      const m = /^ {2}- (.*)$/.exec(raw);
      const e = m ? parseEffect(withoutComment(groupAt(m, 1)).trim()) : null;
      if (e === null || typeof e === "string") return fail(e ?? "BAD_EFFECT");
      effects.push(e);
      effectLines.push(line);
      continue;
    }
    block = null;
    const m = /^([a-z_]+):(?: (.*))?$/.exec(raw);
    if (!m) return fail("BAD_LINE");
    const key = groupAt(m, 1);
    const given = (m[2] ?? "").trim();
    const value = given.startsWith('"') ? given : withoutComment(given).trim();
    if (seen.has(key)) return fail("DUPLICATE_KEY");
    seen.add(key);
    switch (key) {
      case "bardo":
        if (value !== "rule") return fail("BAD_KIND");
        break;
      case "id":
        if (!ID.test(value)) return fail("BAD_ID");
        id = value;
        break;
      case "name": {
        const v = unquote(value);
        if (v === null || v.trim() === "" || v.length > 200)
          return fail("BAD_NAME");
        name = v;
        break;
      }
      case "status":
        if (value !== "draft" && value !== "approved")
          return fail("BAD_STATUS");
        status = value;
        break;
      case "roll": {
        const v = unquote(value);
        const p = v === null ? null : parseExpr(v);
        if (!p?.ok) return fail("BAD_ROLL");
        roll = canonicalExpr(p.expr);
        break;
      }
      case "tie":
        if (!isMember(TIE_RULES, value)) return fail("BAD_TIE");
        tie = value;
        break;
      case "bands":
        if (value !== "") return fail("BAD_BAND");
        block = "bands";
        break;
      case "effects":
        if (value !== "") return fail("BAD_EFFECT");
        block = "effects";
        break;
      case "modifiers": {
        const r = parseModifierRange(value);
        if (r === null) return fail("BAD_MODIFIERS");
        modifiers = r;
        break;
      }
      case "approved_hash":
        if (!HASH.test(value)) return fail("BAD_HASH");
        approvedHash = value;
        break;
      case "natural_top":
      case "natural_bottom":
        if (!/^\d{1,4}$/.test(value)) return fail("BAD_NATURAL");
        naturals[key === "natural_top" ? "top" : "bottom"] = Number(value);
        break;
      default:
        return fail("UNKNOWN_KEY");
    }
  }
  if (!id) return { ok: false, issue: "MISSING_ID" };
  if (roll === null) return { ok: false, issue: "MISSING_ROLL" };
  const parsed = parseExpr(roll);
  if (!parsed.ok) return { ok: false, issue: "BAD_ROLL" };
  if (bands.length > 0) {
    const issue = bandIssues(bands, parsed.expr, modifiers);
    if (issue) return { ok: false, issue };
  }
  if (naturalIssue(parsed.expr, bands, naturals) !== null)
    return { ok: false, issue: "BAD_NATURAL" };
  const effectIssue = effectsIssue(
    effects,
    bands.map((b) => b.label),
  );
  if (effectIssue !== null) {
    const at =
      effectIssue === "EFFECT_BAND"
        ? effects.findIndex(
            (e) => e.band !== "cost" && !bands.some((b) => b.label === e.band),
          )
        : -1;
    const line = effectLines[at];
    return {
      ok: false,
      issue: effectIssue,
      ...(line === undefined ? {} : { line }),
    };
  }
  return {
    ok: true,
    rule: {
      id,
      name,
      status: status ?? "draft",
      roll,
      expr: parsed.expr,
      tie,
      bands,
      naturals,
      effects,
      modifiers,
      approvedHash,
      body: h.lines.slice(h.end + 1).join("\n"),
    },
  };
}

/** A new draft rule file. */
export function serializeRule(
  r: Pick<Rule, "id" | "roll" | "tie" | "bands"> & {
    readonly naturals?: Naturals;
    readonly effects?: readonly Effect[];
    readonly modifiers?: ModifierRange | null;
  },
  body: string,
): string {
  const n = r.naturals ?? NO_NATURALS;
  const effects = r.effects ?? [];
  return [
    "---",
    "bardo: rule",
    `id: ${r.id}`,
    "status: draft",
    `roll: ${r.roll}`,
    ...(n.top === null ? [] : [`natural_top: ${n.top}`]),
    ...(n.bottom === null ? [] : [`natural_bottom: ${n.bottom}`]),
    ...(r.tie ? [`tie: ${r.tie}`] : []),
    ...(r.modifiers ? [`modifiers: ${modifierRangeText(r.modifiers)}`] : []),
    ...(r.bands.length
      ? ["bands:", ...r.bands.map((b) => `  - ${bandText(b)}`)]
      : []),
    ...(effects.length
      ? ["effects:", ...effects.map((e) => `  - ${effectText(e)}`)]
      : []),
    "---",
    body,
  ].join("\n");
}

export type Approval = "draft" | "approved" | "changed";

/**
 * Where a rule stands. Approved only when its status says so and its approved_hash is the hash
 * of the file as it is now, recorded by `bardo rules approve` (`recorded`, from the event log;
 * pass null to skip that part). Anything else marked approved has changed since approval.
 */
export function ruleApproval(
  rule: Rule,
  text: string,
  recorded: ReadonlySet<string> | null,
): Approval {
  if (rule.status === "draft") return "draft";
  const hash = ruleHash(text);
  if (rule.approvedHash !== hash) return "changed";
  if (recorded !== null && !recorded.has(`${rule.id}:${hash}`))
    return "changed";
  return "approved";
}

/**
 * The file with status approved and its hash: only those two lines change (or are added), so
 * the hash of the result is the hash of the input.
 */
export function approveRuleText(text: string): string {
  const h = header(text);
  if (!h) return text;
  const hash = ruleHash(text);
  const cr = h.lines[0]?.endsWith("\r") ? "\r" : "";
  const lines = [...h.lines];
  const statusAt = lines.findIndex(
    (l, i) => i > 0 && i < h.end && STATUS_LINE.test(l),
  );
  const hashAt = lines.findIndex(
    (l, i) => i > 0 && i < h.end && HASH_LINE.test(l),
  );
  if (hashAt >= 0) lines[hashAt] = `approved_hash: ${hash}${cr}`;
  else lines.splice(h.end, 0, `approved_hash: ${hash}${cr}`);
  if (statusAt >= 0) lines[statusAt] = `status: approved${cr}`;
  else lines.splice(1, 0, `status: approved${cr}`);
  return lines.join("\n");
}
