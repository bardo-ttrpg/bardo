/**
 * The table's limits: lines, which never appear in the story, and veils, which happen only
 * off-screen. They are public to the table, may change at any time (in setup and in play, while
 * paused too), and every session shows them first.
 */

import { type Plan, plan } from "../commands/plan.ts";
import { readAs, STOP } from "../commands/recap.ts";
import { type Refusal, refuse, type Warning } from "../errors.ts";
import {
  type Answer,
  builtInQuestion,
  type SessionZero,
} from "../story/sessionZero.ts";
import { COMMENT_MARK, LINE_CONTROL, utf8Length } from "../text.ts";

export const LIMITS_PATH = "story/limits.md";
export const MAX_LIMITS = 50;
export const MAX_LIMIT_TEXT = 200;
export const MAX_LIMITS_FILE_BYTES = 32 * 1024;

export type LimitKind = "line" | "veil";
export const LIMIT_KINDS: readonly LimitKind[] = ["line", "veil"];

export interface Limit {
  readonly id: number;
  readonly kind: LimitKind;
  readonly text: string;
}

/**
 * The limits as a campaign has them. `fromAnswer`: the campaign has no limits file (it was made
 * before limits were a list), so its session-zero answer is read as one line.
 */
export interface Limits {
  readonly limits: readonly Limit[];
  readonly fromAnswer: boolean;
}

const MARKER = "<!-- bardo:limits v1 -->";
const ITEM = /^- (line|veil) ([1-9]\d{0,3}): (.+)$/;
const INTRO =
  "The table's limits. A line never appears in the story; a veil happens only off-screen. Anyone at the table may add one at any time.";

export const validLimitText = (s: string) =>
  s.length > 0 &&
  s.length <= MAX_LIMIT_TEXT &&
  s === s.trim() &&
  !LINE_CONTROL.test(s) &&
  !COMMENT_MARK.test(s);

export function serializeLimits(limits: readonly Limit[]): string {
  return [
    "# Limits",
    MARKER,
    "",
    INTRO,
    "",
    ...limits.map((l) => `- ${l.kind} ${l.id}: ${l.text}`),
    "",
  ].join("\n");
}

export type LimitsParse =
  | { readonly ok: true; readonly limits: readonly Limit[] }
  | { readonly ok: false; readonly issues: readonly string[] };

export function parseLimits(text: string): LimitsParse {
  if (utf8Length(text) > MAX_LIMITS_FILE_BYTES)
    return { ok: false, issues: ["TOO_LARGE"] };
  const issues = new Set<string>();
  const limits: Limit[] = [];
  let marked = false;
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trim();
    if (line === MARKER) {
      if (marked) issues.add("BAD_HEADER");
      marked = true;
      continue;
    }
    if (!line.startsWith("- ")) {
      if (COMMENT_MARK.test(line)) issues.add("UNKNOWN_LINE");
      continue;
    }
    const m = ITEM.exec(line);
    const text = m?.[3]?.trim() ?? "";
    if (!m || !validLimitText(text)) {
      issues.add("BAD_LIMIT");
      continue;
    }
    const id = Number(m[2]);
    if (limits.some((l) => l.id === id)) issues.add("DUPLICATE_LIMIT");
    limits.push({ id, kind: m[1] === "veil" ? "veil" : "line", text });
  }
  if (!marked) issues.add("BAD_HEADER");
  if (limits.length > MAX_LIMITS) issues.add("TOO_MANY_LIMITS");
  return issues.size
    ? { ok: false, issues: [...issues].sort() }
    : { ok: true, limits };
}

/** The session-zero limits answer read as one line; null while it is open. */
export function answerAsLine(a: Answer | null): Limit | null {
  if (a === null || a.state === "open") return null;
  const text =
    a.state === "you-decide"
      ? (builtInQuestion("limits")?.youDecide ?? "")
      : (a.text ?? "");
  const one = text.replace(/\s+/g, " ").trim().slice(0, MAX_LIMIT_TEXT).trim();
  return one === "" ? null : { id: 1, kind: "line", text: one };
}

/**
 * The campaign's limits: its limits file, or, when it has none (made before limits were a list),
 * its session-zero answer as one line. Null text with a file present cannot happen: an unreadable
 * file is a refusal.
 */
export function limitsNow(
  fileText: string | null,
  sz: SessionZero | null,
): Limits | Refusal {
  if (fileText === null) {
    const one = answerAsLine(
      sz?.answers.find((a) => a.id === "limits") ?? null,
    );
    return { limits: one ? [one] : [], fromAnswer: one !== null };
  }
  const p = parseLimits(fileText);
  if (!p.ok)
    return refuse(
      "BAD_FILE",
      `${LIMITS_PATH} cannot be read (${p.issues.join(", ")}).`,
      "Fix it by hand (each limit is a line such as - line 1: <text> or - veil 2: <text>), then run bardo check --accept.",
    );
  return { limits: p.limits, fromAnswer: false };
}

/** A limit as one line of text: `line 1: spiders`. */
export const limitText = (l: Limit) => `${l.kind} ${l.id}: ${l.text}`;

/** The limits as every session shows them, first: null when there are none. */
export const limitsLine = (limits: readonly Limit[]): string | null =>
  limits.length === 0 ? null : limits.map(limitText).join("; ");

export interface LimitOutput {
  readonly limitAction: "add" | "remove";
  readonly limitChanged: Limit;
  readonly limitList: readonly Limit[];
  /** The session-zero answer that was read as one line is now limit 1 of the file. */
  readonly limitAnswerKept: boolean;
}

const limitPlan = (
  action: "add" | "remove",
  limit: Limit,
  now: Limits,
  after: readonly Limit[],
): Plan<LimitOutput> =>
  plan({
    command: "limits",
    summary:
      action === "add"
        ? `Limit added: ${limitText(limit)}`
        : `Limit removed: ${limitText(limit)}`,
    data: {
      action,
      id: limit.id,
      kind: limit.kind,
      text: limit.text,
      ...(now.fromAnswer ? { answerKept: true } : {}),
    },
    changes: [{ path: LIMITS_PATH, content: serializeLimits(after) }],
    output: {
      limitAction: action,
      limitChanged: limit,
      limitList: after,
      limitAnswerKept: now.fromAnswer,
    },
  });

export function decideLimitAdd(
  input: { readonly kind: string; readonly text: string },
  now: Limits,
): Plan<LimitOutput> | Refusal {
  const kind = input.kind.trim().toLowerCase();
  if (kind !== "line" && kind !== "veil")
    return refuse(
      "USAGE",
      'A limit is a line (it never appears) or a veil (it happens only off-screen): bardo limits add line|veil "<text>".',
    );
  const text = input.text.replace(/\s+/g, " ").trim();
  if (!validLimitText(text))
    return refuse(
      "BAD_TEXT",
      `A limit is one line of 1 to ${MAX_LIMIT_TEXT} characters, without control characters or HTML comment markers.`,
    );
  if (now.limits.length >= MAX_LIMITS)
    return refuse(
      "TOO_LARGE",
      `A campaign keeps at most ${MAX_LIMITS} limits.`,
    );
  const id = Math.max(0, ...now.limits.map((l) => l.id)) + 1;
  const limit: Limit = { id, kind, text };
  return limitPlan("add", limit, now, [...now.limits, limit]);
}

export function decideLimitRemove(
  input: { readonly id: string },
  now: Limits,
): Plan<LimitOutput> | Refusal {
  const id = /^[1-9]\d{0,3}$/.test(input.id.trim())
    ? Number(input.id.trim())
    : null;
  const limit = now.limits.find((l) => l.id === id);
  if (limit === undefined)
    return refuse(
      "UNKNOWN_LIMIT",
      `No limit has the id “${input.id}”.`,
      "bardo limits lists them with their ids.",
    );
  return limitPlan(
    "remove",
    limit,
    now,
    now.limits.filter((l) => l !== limit),
  );
}

/** check's notice for a campaign whose limits are still its session-zero answer, as one line. */
export function limitsNotices(now: Limits): Warning[] {
  return now.fromAnswer
    ? [
        {
          code: "LIMITS_ONE_LINE",
          message:
            'The limits are still the session-zero answer, read as one line. Split it with the player: bardo limits add line|veil "<text>" for each, then bardo limits remove 1.',
        },
      ]
    : [];
}

/** A word as the line check compares it: read through look-alikes, lower-cased, a plural's s off. */
const stem = (w: string) =>
  w.length > 4 && w.endsWith("es")
    ? w.slice(0, -2)
    : w.length > 3 && w.endsWith("s")
      ? w.slice(0, -1)
      : w;
const WORD = /\p{L}[\p{L}\p{N}]*/gu;
const wordsOf = (text: string) =>
  [...readAs(text).toLowerCase().matchAll(WORD)].map((m) => stem(m[0]));

/** The content words of a line, as the check compares them: no function word, none under 3 letters. */
export const lineWords = (l: Limit): readonly string[] => [
  ...new Set(wordsOf(l.text).filter((w) => w.length >= 3 && !STOP.has(w))),
];

/** One text check reads against the lines: a record, a recap, a thread, a clue or an entity's prose. */
export interface CheckedText {
  readonly what: string;
  readonly text: string;
  readonly path?: string;
}

/**
 * check's safety net: each text that holds a content word of a line, read through look-alike
 * letters and plurals. It is a net, never a guarantee: a line said in other words passes. It only
 * ever warns; no write is refused for it.
 */
export function lineWarnings(
  limits: readonly Limit[],
  texts: readonly CheckedText[],
): Warning[] {
  const lines = limits
    .filter((l) => l.kind === "line")
    .map((l) => ({ l, words: lineWords(l) }))
    .filter((x) => x.words.length > 0);
  if (lines.length === 0) return [];
  const out: Warning[] = [];
  for (const t of texts) {
    const has = new Set(wordsOf(t.text));
    for (const { l, words } of lines) {
      const hit = words.filter((w) => has.has(w));
      if (hit.length === 0) continue;
      out.push({
        code: "LINE_CROSSED",
        message: `${t.what} holds ${hit.map((w) => `“${w}”`).join(", ")}, a word of line ${l.id} (${l.text}). Read it again: a line never appears in the story.`,
        ...(t.path === undefined ? {} : { path: t.path }),
      });
    }
  }
  return out;
}
