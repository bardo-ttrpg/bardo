// A named check: rules/<id>.md. The front matter states the check as data, the body is the
// human-readable rule (it may hold `## GM only`). Approval lives in the file itself:
//
//   ---
//   bardo: rule
//   id: notice
//   status: approved          # draft | approved
//   roll: 2d6+WITS            # named stats come from the roller's facts or counters
//   tie: defender             # optional: who wins a tie in an opposed check (--vs)
//   bands:                    # optional, highest first
//     - 10+: success
//     - 7-9: partial
//     - -6: miss
//   approved_hash: <hex>      # written by `bardo rules approve`, never by hand
//   ---
//
// The hash covers the whole file except its status and approved_hash lines, so any edit after
// approval (the roll, a band, a word of the prose) shows: the check is refused (CHECK_CHANGED)
// until the player approves it again. Replaces the old approval store and its HMAC seals.
import { canonicalExpr, type Expr, parseExpr } from "../dice/expr.ts";
import { sha256Hex } from "../hash.ts";
import { utf8Length } from "../text.ts";
import { type Band, bandIssues, bandText, parseBand } from "./bands.ts";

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
  readonly roll: string; // canonical
  readonly expr: Expr;
  readonly tie: TieRule | null;
  readonly bands: readonly Band[];
  readonly approvedHash: string | null;
  readonly body: string;
}

export type RuleParse =
  | { readonly ok: true; readonly rule: Rule }
  // A Markdown note without a `bardo: rule` header: prose, not a check.
  | { readonly ok: true; readonly rule: null }
  | { readonly ok: false; readonly issue: string; readonly line?: number };

const ID = /^[a-z][a-z0-9_-]{0,63}$/;
const HASH = /^[0-9a-f]{64}$/;
const STATUS_LINE = /^status:/;
const HASH_LINE = /^approved_hash:/;

/** The front matter lines and where the header ends, or null when there is none. */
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
  const bands: Band[] = [];
  let inBands = false;
  for (const [i, raw] of head.entries()) {
    const line = i + 2;
    const fail = (issue: string) => ({ ok: false as const, issue, line });
    if (raw.trim() === "" || raw.trimStart().startsWith("#")) continue;
    if (inBands && raw.startsWith("  ")) {
      const m = /^ {2}- (.*)$/.exec(raw);
      const b = m ? parseBand((m[1] as string).trim()) : null;
      if (!b) return fail("BAD_BAND");
      bands.push(b);
      continue;
    }
    inBands = false;
    const m = /^([a-z_]+):(?: (.*))?$/.exec(raw);
    if (!m) return fail("BAD_LINE");
    const key = m[1] as string;
    const given = (m[2] ?? "").trim();
    // A trailing "# comment" is allowed after a bare value, not inside quotes.
    const value = given.startsWith('"')
      ? given
      : given.replace(/\s+#.*$/, "").trim();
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
        if (!TIE_RULES.includes(value as TieRule)) return fail("BAD_TIE");
        tie = value as TieRule;
        break;
      case "bands":
        if (value !== "") return fail("BAD_BAND");
        inBands = true;
        break;
      case "approved_hash":
        if (!HASH.test(value)) return fail("BAD_HASH");
        approvedHash = value;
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
    const issue = bandIssues(bands, parsed.expr);
    if (issue) return { ok: false, issue };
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
      approvedHash,
      body: h.lines.slice(h.end + 1).join("\n"),
    },
  };
}

/** A new draft rule file. */
export function serializeRule(
  r: Pick<Rule, "id" | "roll" | "tie" | "bands">,
  body: string,
): string {
  return [
    "---",
    "bardo: rule",
    `id: ${r.id}`,
    "status: draft",
    `roll: ${r.roll}`,
    ...(r.tie ? [`tie: ${r.tie}`] : []),
    ...(r.bands.length
      ? ["bands:", ...r.bands.map((b) => `  - ${bandText(b)}`)]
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
