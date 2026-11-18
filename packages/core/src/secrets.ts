// GM-only material and how it is kept out of player views.
//
// A file marks GM-only prose with a heading whose text starts with "GM only" (any level, any
// case, "GM-only" too). The span runs to the next heading of the same or a higher level that
// is outside a code fence. Every rule here fails closed: anything unclear hides more, never
// less.
//   - A GM marker is recognised leniently: an ATX or setext "GM only" heading with any leading
//     whitespace (spaces or tabs), inside a blockquote, or a line that is only emphasis
//     ("**GM only**", taken as level 1), and even inside a code fence.
//   - What ends a span is recognised strictly: an ATX heading indented by at most three spaces
//     and no tab. An indented heading-like line is text, so the span goes on.
//   - Inside a span, a fence opens whatever its indentation, and closes only strictly.
// An entity's `secret:` header block is GM-only too.

const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;
// A GM marker: any leading whitespace or blockquote markers.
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

/** The heading level when `line` is an ATX heading that can end a span, else 0. */
const atxLevel = (line: string) => {
  const m = ATX.exec(line);
  return m ? (m[1] as string).length : 0;
};
/** The level of a GM marker on `line` (heading-like, any indentation), else 0. */
const gmMarkerLevel = (line: string) => {
  const m = LOOSE_ATX.exec(line);
  if (m && isGmText(m[2] ?? "")) return (m[1] as string).length;
  return EMPHASIS_GM.test(line) ? 1 : 0;
};
const setextText = (line: string) => line.replace(/^[ \t>]*/, "");

interface Span {
  readonly line: number;
  readonly gm: boolean;
  readonly head?: true; // the "GM only" heading itself
}

/** Marks each line of `text` as GM-only or not. Lines keep their `\r`, if any. */
function classify(lines: readonly string[]): Span[] {
  const out: Span[] = [];
  let gmLevel = 0; // 0: not in a GM span
  let fence: { char: string; len: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] as string).replace(/\r$/, "");
    const next = (lines[i + 1] ?? "").replace(/\r$/, "");
    // A GM marker starts a span wherever it stands, even inside a fence (fail closed).
    const gmAtx = gmMarkerLevel(line);
    const gmSetext =
      gmAtx === 0 &&
      isGmText(setextText(line)) &&
      line.trim() !== "" &&
      SETEXT.test(next);
    if (gmAtx > 0 || gmSetext) {
      const level =
        gmAtx > 0 ? gmAtx : setextText(next).trim().startsWith("=") ? 1 : 2;
      gmLevel = gmLevel === 0 ? level : Math.min(gmLevel, level);
      out.push({ line: i, gm: true, head: true });
      if (gmSetext) out.push({ line: ++i, gm: true, head: true });
      continue;
    }
    if (fence) {
      const m = FENCE.exec(line);
      if (
        m &&
        (m[1] as string)[0] === fence.char &&
        (m[1] as string).length >= fence.len &&
        line
          .slice(line.indexOf(m[1] as string) + (m[1] as string).length)
          .trim() === ""
      )
        fence = null;
      out.push({ line: i, gm: gmLevel > 0 });
      continue;
    }
    // Outside a span a fence only matters for where headings are; inside one, any fence-like
    // line opens a fence (so headings in it cannot end the span).
    const f = (gmLevel > 0 ? LOOSE_FENCE : FENCE).exec(line);
    if (f) {
      fence = {
        char: (f[1] as string)[0] as string,
        len: (f[1] as string).length,
      };
      out.push({ line: i, gm: gmLevel > 0 });
      continue;
    }
    const level = atxLevel(line);
    if (gmLevel > 0 && level > 0 && level <= gmLevel) gmLevel = 0;
    out.push({ line: i, gm: gmLevel > 0 });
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
    if (closed < 0) return ""; // an unterminated header: nothing is known to be safe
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
