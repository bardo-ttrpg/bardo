// sessions/YYYY-MM-DD.md: one file per play day. Player-visible lines first, GM-only lines
// under a final "## GM only" heading, so stripForPlayer hides them.
export const sessionPath = (today: string) => `sessions/${today}.md`;

const GM_HEADING = "## GM only";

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
  // Insert before the GM heading, after the last player line.
  const head = lines.slice(0, gmAt);
  while (head.length && head[head.length - 1] === "") head.pop();
  const last = head[head.length - 1] ?? "";
  const sep = last.startsWith("- ") ? [] : [""];
  return `${[...head, ...sep, line, "", ...lines.slice(gmAt)].join("\n")}\n`;
}
