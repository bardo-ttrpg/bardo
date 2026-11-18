// GM-only material and how it is kept out of player views.
//
// A file marks GM-only prose with a heading whose text starts with "GM only" (any level, any
// case, "GM-only" too). The span runs to the next heading of the same or a higher level that
// is outside a code fence. Every rule here fails closed: anything unclear (a GM heading inside
// a fence, an unclosed fence, a setext "GM only" heading, a heading-like line indented by a
// tab) hides more, never less. An entity's `secret:` header block is GM-only too.

const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const SETEXT = /^ {0,3}(=+|-+)[ \t]*$/;

const isGmText = (text: string) =>
  /^gm[\s-]*only\b/i.test(
    text
      .replace(/[ \t]+#+[ \t]*$/, "")
      .replace(/^#+$/, "")
      .trim(),
  );

/** The heading level when `line` is an ATX heading, else 0. */
const atxLevel = (line: string) => {
  const m = ATX.exec(line);
  return m ? (m[1] as string).length : 0;
};
const atxGm = (line: string) => {
  const m = ATX.exec(line);
  return m !== null && isGmText(m[2] ?? "");
};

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
    // A GM heading starts a span wherever it stands, even inside a fence (fail closed).
    const gmAtx = atxGm(line);
    const gmSetext =
      !gmAtx && isGmText(line) && line.trim() !== "" && SETEXT.test(next);
    if (gmAtx || gmSetext) {
      const level = gmAtx
        ? atxLevel(line)
        : next.trim().startsWith("=")
          ? 1
          : 2;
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
    const f = FENCE.exec(line);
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
