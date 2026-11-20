/** An ATX heading: its depth (1 for `#` to 6 for `######`) and its text without closing blanks. */
export interface AtxHeading {
  readonly level: number;
  readonly text: string;
}

const isBlank = (c: string | undefined) => c === " " || c === "\t";
const isLineEnd = (c: string) =>
  c === "\n" || c === "\r" || c === " " || c === " ";

/**
 * `line` as an ATX heading, or null. `tight` allows up to three spaces before the hashes;
 * `loose` allows any run of spaces, tabs and `>`. One pass over the line, so a crafted line cannot
 * make it slow. A line break character anywhere after the hashes makes the line no heading.
 */
export function atxHeading(
  line: string,
  indent: "tight" | "loose",
): AtxHeading | null {
  let i = 0;
  if (indent === "loose")
    while (i < line.length && (isBlank(line[i]) || line[i] === ">")) i++;
  else while (i < 3 && line[i] === " ") i++;
  let j = i;
  while (line[j] === "#") j++;
  const level = j - i;
  if (level < 1 || level > 6) return null;
  for (let k = j; k < line.length; k++)
    if (isLineEnd(line.charAt(k))) return null;
  if (j === line.length) return { level, text: "" };
  if (!isBlank(line[j])) return null;
  let from = j;
  let to = line.length;
  while (from < to && isBlank(line[from])) from++;
  while (to > from && isBlank(line[to - 1])) to--;
  return { level, text: line.slice(from, to) };
}

/** `text` without a closing run of hashes (` ##`) at its end. */
const withoutClosingHashes = (text: string) => {
  let end = text.length;
  while (end > 0 && isBlank(text[end - 1])) end--;
  let hashes = end;
  while (hashes > 0 && text[hashes - 1] === "#") hashes--;
  if (hashes === end || hashes === 0 || !isBlank(text[hashes - 1])) return text;
  let blanks = hashes;
  while (blanks > 0 && isBlank(text[blanks - 1])) blanks--;
  return text.slice(0, blanks);
};

const GM_WORDS = /^[*_]*[ \t]*gm[\s-]*only(?:\b|(?=_))/i;

/** Whether a heading's text says "GM only" (`gm only`, `GM-only: notes`, `**GM only**`). */
export const isGmHeadingText = (text: string) =>
  GM_WORDS.test(withoutClosingHashes(text).trim());
