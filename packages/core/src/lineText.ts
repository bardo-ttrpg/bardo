const isBlank = (c: string) => /\s/.test(c);
// Built from char codes, because Biome rewrites an escape for an invisible character into the
// character itself.
const LINE_BREAKS = new Set([
  "\n",
  "\r",
  String.fromCharCode(0x2028),
  String.fromCharCode(0x2029),
]);
const isLineBreak = (c: string) => LINE_BREAKS.has(c);

/**
 * `text` without a trailing comment: from the blanks before the first `#` that follows a blank and
 * has no line break after it. One pass, where `/\s+#.*$/` tried every blank of a long run in turn
 * (review m5-sec P2-2).
 */
export function withoutComment(text: string): string {
  let last = text.length - 1;
  while (last >= 0 && !isLineBreak(text.charAt(last))) last--;
  for (
    let hash = text.indexOf("#", last + 1);
    hash >= 0;
    hash = text.indexOf("#", hash + 1)
  ) {
    if (hash === 0 || !isBlank(text.charAt(hash - 1))) continue;
    let from = hash - 1;
    while (from > 0 && isBlank(text.charAt(from - 1))) from--;
    return text.slice(0, from);
  }
  return text;
}

/** `text` with every run of blanks that holds a line break replaced by one space. */
export const joinLines = (text: string): string =>
  text.replace(/\s+/g, (run) => (run.includes("\n") ? " " : run));
