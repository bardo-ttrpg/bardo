/**
 * The table's limits: lines, which never appear in the story, and veils, which happen only
 * off-screen. They are public to the table, may change at any time (in setup and in play, while
 * paused too), and every session shows them first.
 */

import { isForeignFile, notBardosFileText } from "../campaign/path.ts";
import { type Plan, plan } from "../commands/plan.ts";
import { readAs, STOP } from "../commands/recap.ts";
import { isRefusal, type Refusal, refuse, type Warning } from "../errors.ts";
import {
  type Answer,
  builtInQuestion,
  MAX_ANSWER,
  type SessionZero,
} from "../story/sessionZero.ts";
import { COMMENT_MARK, LINE_CONTROL, utf8Length } from "../text.ts";

export const LIMITS_PATH = "story/limits.md";
export const MAX_LIMITS = 50;
/** As long as any session-zero answer, which joins the list whole: no word of it is ever cut. */
export const MAX_LIMIT_TEXT = MAX_ANSWER;
/** The largest list always fits: every limit at its longest, in four-byte characters. */
export const MAX_LIMITS_FILE_BYTES = 512 * 1024;
/** What the limits file holds, for the notice of a file Bardo did not write. */
export const LIMITS_WHAT = "the table's limits";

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
  | {
      readonly ok: false;
      readonly issues: readonly string[];
      /** The limits that still read: what a view shows beside the notice that the file does not. */
      readonly limits: readonly Limit[];
      /** No marker line (a hand edit dropped it, or Bardo never wrote the file: isForeignFile). */
      readonly unmarked: boolean;
    };

export function parseLimits(text: string): LimitsParse {
  if (utf8Length(text) > MAX_LIMITS_FILE_BYTES)
    return { ok: false, issues: ["TOO_LARGE"], limits: [], unmarked: false };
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
    ? { ok: false, issues: [...issues].sort(), limits, unmarked: !marked }
    : { ok: true, limits };
}

const ISSUE_FIX: Readonly<Record<string, string>> = {
  BAD_HEADER:
    "its marker line (the bardo:limits v1 comment under # Limits) is gone or there twice: put it back, once. If notes of your own took the list's place, move them to another file (notes.md, beside bardo.json) and write the limits back, one per line",
  BAD_LIMIT:
    "each limit is one line, - line <n>: <text> or - veil <n>: <text>, with a number for n: fix or delete each line that is not",
  DUPLICATE_LIMIT: "two limits have the same number: renumber one",
  TOO_MANY_LIMITS: `it holds more than ${MAX_LIMITS} limits: remove some`,
  TOO_LARGE: `it is larger than ${MAX_LIMITS_FILE_BYTES / 1024} KB: shorten it`,
  UNKNOWN_LINE:
    "a line holds an HTML comment marker that is not Bardo's: delete it",
};

/** What is wrong with an unreadable limits file, and exactly how to fix it by hand. */
export const limitsIssueText = (p: {
  issues: readonly string[];
  foreign: boolean;
}) =>
  p.foreign
    ? notBardosFileText(LIMITS_PATH, LIMITS_WHAT)
    : `${LIMITS_PATH} cannot be read (${p.issues.join(", ")}): ${p.issues.map((i) => ISSUE_FIX[i] ?? i).join("; ")}.`;

/**
 * What a view shows where the limits go when the file cannot be read: never nothing. The limits
 * that still read, and the session-zero answer when they do not hold it.
 */
export const limitsUnreadableLine = (
  readable: readonly Limit[],
  answer: Limit | null = null,
) =>
  [
    ...readable.map(limitText),
    ...(answer !== null && !readable.some((l) => l.text === answer.text)
      ? [`the session-zero answer: ${answer.text}`]
      : []),
    `${LIMITS_PATH} cannot be read, so these may not be all the limits: keep to every limit the table named, and run bardo check.`,
  ].join("; ");

/** The session-zero limits answer read as one line; null while it is open. */
export function answerAsLine(a: Answer | null): Limit | null {
  if (a === null || a.state === "open") return null;
  const text =
    a.state === "you-decide"
      ? (builtInQuestion("limits")?.youDecide ?? "")
      : (a.text ?? "");
  // whitespace runs (line breaks too) read as one space; no word is ever cut
  const one = text.replace(/\s+/g, " ").trim();
  return one === "" ? null : { id: 1, kind: "line", text: one };
}

/** An answer that names no limit ("None"): it adds nothing to the list. */
const NO_LIMITS = /^(none|no|nothing|no limits|none at all|n\/a)[.!]?$/i;

/**
 * The list after a session-zero limits answer: the answer joins it as one line, so the player's
 * words always show where the limits do (review m12 P1-2). A list that was an older campaign's
 * answer is replaced by the new one; words the list holds already, or an answer of "none", add
 * nothing. `full`: the list holds the most it may, so the answer could not join it.
 */
export function limitsWithAnswer(
  now: Limits,
  a: Answer,
  previous: Answer | null = null,
): {
  readonly list: readonly Limit[];
  readonly added: Limit | null;
  /** The line the previous answer put in the list, which this one replaced or took out. */
  readonly replaced: Limit | null;
  readonly full: boolean;
} {
  const named = answerAsLine(a);
  const line = named === null || NO_LIMITS.test(named.text) ? null : named;
  const base = now.fromAnswer ? [] : now.limits;
  // answered again: the line the earlier answer put in the list is this answer's now
  const old = previous === null ? null : answerAsLine(previous);
  const seeded =
    old === null || line?.text === old.text
      ? undefined
      : base.find((l) => l.kind === "line" && l.text === old.text);
  if (seeded !== undefined) {
    // a new answer of "none", or words the list holds already, take the old line out
    const held =
      line !== null && base.some((l) => l !== seeded && l.text === line.text);
    const added = line === null || held ? null : { ...seeded, text: line.text };
    return {
      list:
        added === null
          ? base.filter((l) => l !== seeded)
          : base.map((l) => (l === seeded ? added : l)),
      added,
      replaced: seeded,
      full: false,
    };
  }
  if (line === null || base.some((l) => l.text === line.text))
    return { list: base, added: null, replaced: null, full: false };
  if (base.length >= MAX_LIMITS)
    return { list: base, added: null, replaced: null, full: true };
  const added: Limit = {
    ...line,
    id: Math.max(0, ...base.map((l) => l.id)) + 1,
  };
  return { list: [...base, added], added, replaced: null, full: false };
}

/**
 * The campaign's limits: its limits file, or, when it has none (made before limits were a list),
 * its session-zero answer as one line. Null text with a file present cannot happen: an unreadable
 * file is a refusal.
 */
export function limitsNow(
  fileText: string | null,
  sz: SessionZero | null,
  /** Bardo's record says it wrote the file (log/events.ts bardoWrote). */
  bardoWrote: boolean,
): Limits | Refusal {
  if (fileText === null) {
    const one = answerAsLine(
      sz?.answers.find((a) => a.id === "limits") ?? null,
    );
    return { limits: one ? [one] : [], fromAnswer: one !== null };
  }
  const p = parseLimits(fileText);
  if (!p.ok) {
    const foreign = isForeignFile(p.unmarked, bardoWrote);
    return refuse(
      "BAD_FILE",
      limitsIssueText({ issues: p.issues, foreign }),
      foreign
        ? "Until then bardo scene shows the session-zero answer beside a notice."
        : "Fix it by hand as this says, then run bardo check --accept.",
    );
  }
  return { limits: p.limits, fromAnswer: false };
}

/**
 * The limits as every view shows them first: null for none; when the file cannot be read, the
 * limits that still read and a notice that it does not, never nothing (review m12 P2-1).
 */
export function limitsShownText(
  fileText: string | null,
  sz: SessionZero | null,
  bardoWrote: boolean,
): string | null {
  const now = limitsNow(fileText, sz, bardoWrote);
  if (!isRefusal(now)) return limitsLine(now.limits);
  const p = fileText === null ? null : parseLimits(fileText);
  // every limit line that still reads, whoever wrote the file: showing it only errs safe
  const answer = answerAsLine(
    sz?.answers.find((a) => a.id === "limits") ?? null,
  );
  return limitsUnreadableLine(
    p !== null && !p.ok ? p.limits : [],
    answer === null || NO_LIMITS.test(answer.text) ? null : answer,
  );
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
