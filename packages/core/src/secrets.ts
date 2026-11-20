import { groupAt } from "./guards.ts";
import { atxHeading, isGmHeadingText } from "./headings.ts";
import { foldLookalikes, skeleton } from "./skeleton.ts";
import { stripControl } from "./text.ts";

const EMPHASIS_GM = /^[ \t>]*(?:\*\*|__|\*|_)[ \t]*gm[\s-]*only(?:\b|(?=_))/i;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const LOOSE_FENCE = /^[ \t>]*(`{3,}|~{3,})/;
const SETEXT = /^[ \t>]*(=+|-+)[ \t]*$/;

const isGmText = isGmHeadingText;

/** A heading's depth: 1 for `#` to 6 for `######`. */
type HeadingLevel = number;

const atxLevel = (line: string): HeadingLevel | null =>
  atxHeading(line, "tight")?.level ?? null;
const gmMarkerLevel = (line: string): HeadingLevel | null => {
  const h = atxHeading(line, "loose");
  if (h && isGmText(h.text)) return h.level;
  return EMPHASIS_GM.test(line) ? 1 : null;
};
const setextText = (line: string) => line.replace(/^[ \t>]*/, "");

interface Span {
  readonly line: number;
  readonly gm: boolean;
  readonly head?: true;
}

/**
 * The ways a line can read. The viewer reads it with control and format characters stripped, a
 * compatibility form (a fullwidth `＃＃`) may be read as its plain twin, and a character that
 * renders as nothing (a variation selector, a combining mark) or as another letter's lookalike (a
 * Cyrillic `М`) may go unnoticed, so a GM marker or a fence counts if any of the four reads as
 * one. Anything that ends a span uses the raw line only: both choices can only make a span longer.
 */
const PLAIN = /^[\t -~]*$/;

const readings = (line: string): readonly string[] => {
  if (PLAIN.test(line))
    return line.includes("I") ? [line, foldLookalikes(line)] : [line];
  const seen = stripControl(line);
  const folded = stripControl(seen.normalize("NFKC"));
  return [...new Set([line, seen, folded, skeleton(line)])];
};

const fenceRun = (re: RegExp, rs: readonly string[]): string | null => {
  let longest: string | null = null;
  for (const r of rs) {
    const m = re.exec(r);
    const run = m ? groupAt(m, 1) : null;
    if (run !== null && (longest === null || run.length > longest.length))
      longest = run;
  }
  return longest;
};

function classify(lines: readonly string[]): Span[] {
  const out: Span[] = [];
  let gmLevel: HeadingLevel | null = null;
  let fence: { char: string; len: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? "").replace(/\r$/, "");
    const next = (lines[i + 1] ?? "").replace(/\r$/, "");
    const reads = readings(line);
    let gmAtx: HeadingLevel | null = null;
    for (const r of reads) {
      const l = gmMarkerLevel(r);
      if (l !== null) gmAtx = gmAtx === null ? l : Math.min(gmAtx, l);
    }
    const underlines =
      gmAtx === null &&
      line.trim() !== "" &&
      reads.some((r) => isGmText(setextText(r)))
        ? readings(next).filter((r) => SETEXT.test(r))
        : [];
    const gmSetext = underlines.length > 0;
    if (gmAtx !== null || gmSetext) {
      const level =
        gmAtx ??
        (underlines.some((r) => setextText(r).trim().startsWith("=")) ? 1 : 2);
      gmLevel = gmLevel === null ? level : Math.min(gmLevel, level);
      out.push({ line: i, gm: true, head: true });
      if (gmSetext) out.push({ line: ++i, gm: true, head: true });
      continue;
    }
    if (fence) {
      const m = FENCE.exec(line);
      const run = m ? groupAt(m, 1) : "";
      if (
        run !== "" &&
        run.charAt(0) === fence.char &&
        run.length >= fence.len &&
        line.slice(line.indexOf(run) + run.length).trim() === ""
      )
        fence = null;
      out.push({ line: i, gm: gmLevel !== null });
      continue;
    }
    const run = fenceRun(gmLevel !== null ? LOOSE_FENCE : FENCE, reads);
    if (run !== null) {
      fence = { char: run.charAt(0), len: run.length };
      out.push({ line: i, gm: gmLevel !== null });
      continue;
    }
    const level = atxLevel(line);
    if (gmLevel !== null && level !== null && level <= gmLevel) gmLevel = null;
    out.push({ line: i, gm: gmLevel !== null });
  }
  return out;
}

/** The GM-only prose of `text` without its "GM only" headings (for the GM view). */
export function gmOnlyProse(text: string): string {
  const lines = text.split("\n");
  return classify(lines)
    .filter((s) => s.gm && !s.head)
    .map((s) => lines[s.line])
    .join("\n")
    .trim();
}

/** For each line of `text` (split on "\n"), whether it is GM-only. */
export const gmOnlyLines = (text: string): boolean[] =>
  classify(text.split("\n")).map((s) => s.gm);

/**
 * Prose to place under a "## GM only" heading. A heading line inside it would end the span and
 * expose what follows, so every heading-like line is escaped (`\## Rumours` shows as text).
 */
export const gmSection = (text: string) =>
  text.replace(/^( {0,3})#/gm, "$1\\#");

/** The text without its GM-only spans. */
export function stripGmOnly(text: string): string {
  const lines = text.split("\n");
  return classify(lines)
    .filter((s) => !s.gm)
    .map((s) => lines[s.line])
    .join("\n");
}

/** Only the GM-only spans (for the GM view and the secret-in-prose check). */
export function gmOnlyText(text: string): string {
  const lines = text.split("\n");
  return classify(lines)
    .filter((s) => s.gm)
    .map((s) => lines[s.line])
    .join("\n");
}

/**
 * The player-safe form of a whole campaign file: the `secret:` block of its front matter and
 * every GM-only span of its body are removed.
 */
export function stripForPlayer(fileText: string): string {
  const normalized = fileText.replace(/\r\n/g, "\n");
  let head = "";
  let body = normalized;
  if (normalized.startsWith("---\n")) {
    const end = normalized.indexOf("\n---\n", 3);
    const closed =
      end >= 0
        ? end
        : normalized.endsWith("\n---")
          ? normalized.length - 4
          : -1;
    if (closed < 0) return "";
    const headLines = normalized.slice(4, closed).split("\n");
    const kept: string[] = [];
    let inSecret = false;
    for (const l of headLines) {
      if (/^secret:/.test(l)) {
        inSecret = true;
        continue;
      }
      if (
        inSecret &&
        (l.startsWith(" ") || l.startsWith("\t") || l.trim() === "")
      )
        continue;
      inSecret = false;
      kept.push(l);
    }
    head = `---\n${kept.join("\n")}\n---\n`;
    body = normalized.slice(Math.min(closed + 5, normalized.length));
  }
  return head + stripGmOnly(body);
}
