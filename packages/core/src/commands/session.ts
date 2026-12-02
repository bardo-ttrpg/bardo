export const sessionPath = (today: string) => `sessions/${today}.md`;

/**
 * One part of a day's session log: the first is `sessions/<date>.md`, a later one
 * `sessions/<date>-<n>.md`. A day's log goes on in a new part once its part holds
 * SESSION_PART_BYTES, so no write ever makes a file its readers refuse (review m16 round 3 F-1).
 */
export const sessionPartPath = (today: string, part: number) =>
  part <= 1 ? sessionPath(today) : `sessions/${today}-${part}.md`;
export const SESSION_PART_BYTES = 1024 * 1024;
/** The most one part may hold, under the 16 MB its readers take: a write past it is refused. */
export const MAX_SESSION_LOG_BYTES = 8 * 1024 * 1024;

const GM_HEADING = "## GM only";

/**
 * Today's session log with many lines added at once: the file is split once, whatever the number
 * of lines (review m16 round 3 F-1: one line at a time split it again for each). Public lines go
 * before `## GM only`, GM lines after; the text reads exactly as appending them one by one.
 */
export function appendSessionLines(
  existing: string | null,
  today: string,
  lines: readonly { readonly text: string; readonly gm: boolean }[],
): string | null {
  if (lines.length === 0) return existing;
  const open = lines.filter((l) => !l.gm).map((l) => l.text);
  const gm = lines.filter((l) => l.gm).map((l) => l.text);
  let text = existing;
  // the public ones in one append (they go together before the GM heading), then the GM ones
  if (open.length)
    text = appendSessionLine(text, today, open.join("\n"), false);
  if (gm.length) text = appendSessionLine(text, today, gm.join("\n"), true);
  return text;
}

export function appendSessionLine(
  existing: string | null,
  today: string,
  line: string,
  gm: boolean,
): string {
  const base = existing ?? `# Session ${today}\n`;
  const text = base.endsWith("\n") ? base : `${base}\n`;
  const lines = text.slice(0, -1).split("\n");
  const gmAt = lines.findIndex(
    (l) => l.trim().toLowerCase() === GM_HEADING.toLowerCase(),
  );
  if (gm) {
    if (gmAt < 0) return `${text}\n${GM_HEADING}\n\n${line}\n`;
    return `${text}${line}\n`;
  }
  if (gmAt < 0) {
    const last = lines[lines.length - 1] ?? "";
    return last.startsWith("- ") ? `${text}${line}\n` : `${text}\n${line}\n`;
  }
  const head = lines.slice(0, gmAt);
  while (head.length && head[head.length - 1] === "") head.pop();
  const last = head[head.length - 1] ?? "";
  const sep = last.startsWith("- ") ? [] : [""];
  return `${[...head, ...sep, line, "", ...lines.slice(gmAt)].join("\n")}\n`;
}
