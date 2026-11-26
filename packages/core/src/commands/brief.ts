/**
 * The agent's brief and search: the campaign's memory handed out in small, relevant pieces, so a
 * long campaign need not fit in the agent's context. Both are read-only, and both are built from
 * what the view sees alone: a player view's brief and search never read, match or rank by text
 * the view may not see.
 */

/** About how many words a brief holds: short, and with --long. */
export const BRIEF_WORDS = 400;
export const LONG_BRIEF_WORDS = 1500;

/** One section of a brief: its title, its lines in order, and how soon it gives way (0 never). */
export interface BriefSection {
  readonly title: string;
  readonly lines: readonly string[];
  /** Lower comes first and is kept first; 0 is never left out (the limits). */
  readonly priority: number;
}

export interface Brief {
  readonly view: string;
  readonly wordCap: number;
  readonly briefWords: number;
  readonly briefSections: readonly {
    readonly briefSection: string;
    readonly briefLines: readonly string[];
  }[];
  /** How many lines the cap left out. */
  readonly omittedLines: number;
}

export const wordCount = (s: string) =>
  s.split(/\s+/).filter((w) => w !== "").length;

/**
 * The sections, highest priority first, cut to about `cap` words: whole lines only, a section's
 * first lines before its last, and a section of priority 0 (the limits) always whole. A section
 * none of whose lines fit is left out.
 */
export function composeBrief(
  view: string,
  sections: readonly BriefSection[],
  cap: number,
): Brief {
  const ordered = [...sections]
    .filter((s) => s.lines.length > 0)
    .sort((a, b) => a.priority - b.priority);
  let words = 0;
  let omitted = 0;
  const out: { briefSection: string; briefLines: string[] }[] = [];
  for (const s of ordered) {
    const kept: string[] = [];
    let full = false;
    for (const line of s.lines) {
      const n = wordCount(line);
      if (s.priority > 0 && (full || words + n > cap)) {
        full = true;
        omitted++;
        continue;
      }
      kept.push(line);
      words += n;
    }
    if (kept.length) out.push({ briefSection: s.title, briefLines: kept });
  }
  return {
    view,
    wordCap: cap,
    briefWords: words,
    briefSections: out,
    omittedLines: omitted,
  };
}

export const briefText = (b: Brief) =>
  [
    ...b.briefSections.flatMap((s) => [
      `## ${s.briefSection}`,
      ...s.briefLines.map((l) => `- ${l}`),
      "",
    ]),
    ...(b.omittedLines
      ? [
          `(${b.omittedLines} line${b.omittedLines === 1 ? "" : "s"} left out to keep it near ${b.wordCap} words: bardo brief --long, or bardo search <words>.)`,
        ]
      : []),
  ]
    .join("\n")
    .trim();

export const SEARCH_KINDS = [
  "entity",
  "history",
  "knowledge",
  "quest",
  "thread",
  "clue",
  "table",
  "rule",
  "session",
  "clock",
] as const;
export type SearchKind = (typeof SEARCH_KINDS)[number];
export const MAX_SEARCH_RESULTS = 50;
export const DEFAULT_SEARCH_RESULTS = 10;
export const MAX_SEARCH_TEXT = 200;
const MAX_TERMS = 8;
const SNIPPET = 120;

/** One searchable piece of text the view may see: what it is, its title and its text. */
export interface SearchDoc {
  readonly kind: SearchKind;
  /** The id the view may name it by; absent for one it may not (a hidden name's entity). */
  readonly id?: string;
  readonly title: string;
  readonly text: string;
}

/** One result. Its keys are compounds, so none is a word a secret value may hold (PROTOCOL_WORDS). */
export interface SearchHit {
  readonly kind: SearchKind;
  readonly id?: string;
  readonly hitTitle: string;
  readonly hitSnippet: string;
  /** Why it matched: in its title, its text or both, and how many times. */
  readonly hitMatched: string;
}

const fold = (s: string) =>
  s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

/** The words a search looks for: at most 8, each matched as the start of a word. */
export const searchTerms = (text: string): string[] => [
  ...new Set(
    [...fold(text).matchAll(/[\p{L}\p{N}]+/gu)]
      .map((m) => m[0])
      .slice(0, MAX_TERMS),
  ),
];

const occurrences = (hay: string, term: string) => {
  let n = 0;
  const re = new RegExp(
    `(?<![\\p{L}\\p{N}])${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`,
    "gu",
  );
  for (const _ of hay.matchAll(re)) n++;
  return n;
};

/**
 * The docs in which every term starts a word, best first: more occurrences in the title, then
 * more in the text, then by kind and the order given. One pass over each doc's text: linear in the text the
 * view may see, with no index.
 */
export function search(
  docs: readonly SearchDoc[],
  text: string,
  opts: { readonly kind?: SearchKind; readonly limit?: number } = {},
): SearchHit[] {
  const terms = searchTerms(text);
  if (terms.length === 0) return [];
  const limit = Math.max(
    1,
    Math.min(opts.limit ?? DEFAULT_SEARCH_RESULTS, MAX_SEARCH_RESULTS),
  );
  const scored: {
    doc: SearchDoc;
    inTitle: number;
    inText: number;
    at: number;
  }[] = [];
  for (const [at, doc] of docs.entries()) {
    if (opts.kind && doc.kind !== opts.kind) continue;
    const title = fold(doc.title);
    const body = fold(doc.text);
    let inTitle = 0;
    let inText = 0;
    let all = true;
    for (const t of terms) {
      const a = occurrences(title, t);
      const b = occurrences(body, t);
      if (a + b === 0) {
        all = false;
        break;
      }
      inTitle += a;
      inText += b;
    }
    if (all) scored.push({ doc, inTitle, inText, at });
  }
  const rank = (k: SearchKind) => SEARCH_KINDS.indexOf(k);
  return scored
    .sort(
      (x, y) =>
        y.inTitle - x.inTitle ||
        y.inText - x.inText ||
        rank(x.doc.kind) - rank(y.doc.kind) ||
        // then the order the view reads them in, never an id an event number made
        x.at - y.at,
    )
    .slice(0, limit)
    .map(({ doc, inTitle, inText }) => ({
      kind: doc.kind,
      ...(doc.id === undefined ? {} : { id: doc.id }),
      hitTitle: doc.title,
      hitSnippet: snippetOf(doc.text || doc.title, terms[0] ?? ""),
      // "name", not "title": a fixed word player text prints is a reserved one (PROTOCOL_WORDS)
      hitMatched: [
        ...(inTitle ? [`name ×${inTitle}`] : []),
        ...(inText ? [`text ×${inText}`] : []),
      ].join(", "),
    }));
}

/** About SNIPPET characters of `text` around the first place `term` starts a word, cut at spaces. */
function snippetOf(text: string, term: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const at = Math.max(
    0,
    fold(flat).search(
      new RegExp(
        `(?<![\\p{L}\\p{N}])${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`,
        "u",
      ),
    ),
  );
  if (flat.length <= SNIPPET) return flat;
  let start = Math.max(0, at - SNIPPET / 3);
  let end = Math.min(flat.length, start + SNIPPET);
  if (start > 0) start = flat.indexOf(" ", start) + 1 || start;
  const space = flat.lastIndexOf(" ", end);
  if (end < flat.length && space > start) end = space;
  return `${start > 0 ? "…" : ""}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`;
}
