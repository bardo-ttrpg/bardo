import { elementAt } from "./guards.ts";

const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;
const LOOSE_ATX = /^[ \t>]*(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;
const EMPHASIS_GM = /^[ \t>]*(?:\*\*|__|\*|_)[ \t]*gm[\s-]*only\b/i;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const LOOSE_FENCE = /^[ \t>]*(`{3,}|~{3,})/;
const SETEXT = /^[ \t>]*(=+|-+)[ \t]*$/;

const isGmText = (text: string) =>
  /^gm[\s-]*only\b/i.test(
    text
      .replace(/[ \t]+#+[ \t]*$/, "")
      .replace(/^#+$/, "")
      .trim(),
  );

/** A heading's depth: 1 for `#` to 6 for `######`. */
type HeadingLevel = number;

const atxLevel = (line: string): HeadingLevel | null => {
  const m = ATX.exec(line);
  return m ? elementAt(m, 1).length : null;
};
const gmMarkerLevel = (line: string): HeadingLevel | null => {
  const m = LOOSE_ATX.exec(line);
  if (m && isGmText(m[2] ?? "")) return elementAt(m, 1).length;
  return EMPHASIS_GM.test(line) ? 1 : null;
};
const setextText = (line: string) => line.replace(/^[ \t>]*/, "");

interface Span {
  readonly line: number;
  readonly gm: boolean;
  readonly head?: true;
}

function classify(lines: readonly string[]): Span[] {
  const out: Span[] = [];
  let gmLevel: HeadingLevel | null = null;
  let fence: { char: string; len: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? "").replace(/\r$/, "");
    const next = (lines[i + 1] ?? "").replace(/\r$/, "");
    const gmAtx = gmMarkerLevel(line);
    const gmSetext =
      gmAtx === null &&
      isGmText(setextText(line)) &&
      line.trim() !== "" &&
      SETEXT.test(next);
    if (gmAtx !== null || gmSetext) {
      const level = gmAtx ?? (setextText(next).trim().startsWith("=") ? 1 : 2);
      gmLevel = gmLevel === null ? level : Math.min(gmLevel, level);
      out.push({ line: i, gm: true, head: true });
      if (gmSetext) out.push({ line: ++i, gm: true, head: true });
      continue;
    }
    if (fence) {
      const m = FENCE.exec(line);
      const run = m ? elementAt(m, 1) : "";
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
    const f = (gmLevel !== null ? LOOSE_FENCE : FENCE).exec(line);
    if (f) {
      const run = elementAt(f, 1);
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
