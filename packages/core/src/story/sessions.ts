import { groupAt } from "../guards.ts";
import { COMMENT_MARK, PROSE_CONTROL, utf8Length } from "../text.ts";
import { validStoryText } from "./threads.ts";

/**
 * Play sessions: the numbered chapters of play, from `bardo session start` to `bardo session
 * end`, each with the recap the agent wrote (player-facing) and, if it wants, a GM recap. One file
 * each, story/sessions/s<n>.md. They are not the real-date session logs (sessions/<date>.md),
 * which keep every record of one day at the table: a play session may cross midnight, and one
 * day may hold two. Session zero is not a play session: play sessions count from 1.
 */
export const PLAY_SESSIONS_DIR = "story/sessions";
export const playSessionPath = (no: number) => `${PLAY_SESSIONS_DIR}/s${no}.md`;
export const MAX_PLAY_SESSION_BYTES = 32 * 1024;
export const MAX_RECAP = 4000;
export const MAX_PLAY_SESSIONS = 2000;

export interface PlaySession {
  readonly no: number;
  readonly title: string | null;
  /** The event that started it, and the clock then. */
  readonly start: number;
  readonly startAt: number;
  /** The event that ended it, and the clock then; null while it runs. */
  readonly end: number | null;
  readonly endAt: number | null;
  readonly recap: string | null;
  readonly gmRecap: string | null;
}

/** Recap text Bardo can store and read back: prose, no heading lines, no HTML comments. */
export const validRecap = (s: string) =>
  s.trim().length > 0 &&
  s.length <= MAX_RECAP &&
  !PROSE_CONTROL.test(s.replace(/\r\n?/g, "\n")) &&
  !COMMENT_MARK.test(s) &&
  !/^\s*#/m.test(s);

const tidy = (s: string) =>
  s
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

export function serializePlaySession(p: PlaySession): string {
  const marker = [
    `no:${p.no}`,
    `start:${p.start}`,
    `at:${p.startAt}`,
    ...(p.end === null ? [] : [`end:${p.end}`, `endat:${p.endAt ?? 0}`]),
  ].join(" ");
  return [
    `# Session ${p.no}`,
    `<!-- bardo:session v1 ${marker} -->`,
    "",
    ...(p.title === null ? [] : [`Title: ${p.title}`, ""]),
    ...(p.recap === null ? [] : ["## Recap", "", tidy(p.recap), ""]),
    ...(p.gmRecap === null ? [] : ["## GM only", "", tidy(p.gmRecap), ""]),
  ].join("\n");
}

export type PlaySessionParse =
  | { readonly ok: true; readonly value: PlaySession }
  | { readonly ok: false; readonly issues: readonly string[] };

const nat = (s: string | undefined) =>
  s !== undefined && /^\d{1,15}$/.test(s) ? Number(s) : null;

export function parsePlaySession(text: string): PlaySessionParse {
  if (utf8Length(text) > MAX_PLAY_SESSION_BYTES)
    return { ok: false, issues: ["TOO_LARGE"] };
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const at = lines.findIndex((l) => l.trim().startsWith("<!-- bardo:session"));
  const m =
    at < 0
      ? null
      : /^<!-- bardo:session v1 ((?:\S+ )*\S+) -->$/.exec(
          lines[at]?.trim() ?? "",
        );
  if (!m) return { ok: false, issues: ["BAD_HEADER"] };
  const f = new Map<string, string>();
  for (const tok of groupAt(m, 1).split(" ")) {
    const i = tok.indexOf(":");
    if (i < 1 || f.has(tok.slice(0, i)))
      return { ok: false, issues: ["BAD_HEADER"] };
    f.set(tok.slice(0, i), tok.slice(i + 1));
  }
  const no = nat(f.get("no"));
  const start = nat(f.get("start"));
  const startAt = nat(f.get("at"));
  const end = f.has("end") ? nat(f.get("end")) : null;
  const endAt = f.has("endat") ? nat(f.get("endat")) : null;
  if (
    no === null ||
    no < 1 ||
    start === null ||
    startAt === null ||
    f.has("end") !== f.has("endat") ||
    (f.has("end") && (end === null || endAt === null)) ||
    [...f.keys()].some(
      (k) => !["no", "start", "at", "end", "endat"].includes(k),
    )
  )
    return { ok: false, issues: ["BAD_HEADER"] };
  let title: string | null = null;
  const sections: Record<"recap" | "gm", string[]> = { recap: [], gm: [] };
  let section: "recap" | "gm" | null = null;
  const issues: string[] = [];
  const seen = new Set<string>();
  for (const raw of lines.slice(at + 1)) {
    const line = raw.trim();
    if (line === "## Recap" || line.toLowerCase() === "## gm only") {
      section = line === "## Recap" ? "recap" : "gm";
      if (seen.has(section)) issues.push("UNKNOWN_LINE");
      seen.add(section);
      continue;
    }
    if (section !== null) {
      sections[section].push(raw);
      continue;
    }
    if (line === "") continue;
    const t = /^Title: (.+)$/.exec(line);
    if (t && title === null && validStoryText(groupAt(t, 1).trim()))
      title = groupAt(t, 1).trim();
    else issues.push("UNKNOWN_LINE");
  }
  const body = (k: "recap" | "gm") =>
    seen.has(k) ? tidy(sections[k].join("\n")) : null;
  const recap = body("recap");
  const gmRecap = body("gm");
  for (const r of [recap, gmRecap])
    if (r !== null && !validRecap(r)) issues.push("BAD_TEXT");
  if (issues.length) return { ok: false, issues: [...new Set(issues)].sort() };
  return {
    ok: true,
    value: { no, title, start, startAt, end, endAt, recap, gmRecap },
  };
}

/** The session that is running: the latest, when it has not ended. */
export const runningSession = (sessions: readonly PlaySession[]) => {
  const last = [...sessions].sort((a, b) => a.no - b.no).at(-1);
  return last && last.end === null ? last : null;
};

/** The latest session that ended with a recap. */
export const lastRecapped = (sessions: readonly PlaySession[]) =>
  [...sessions]
    .sort((a, b) => a.no - b.no)
    .filter((s) => s.end !== null && s.recap !== null)
    .at(-1) ?? null;
