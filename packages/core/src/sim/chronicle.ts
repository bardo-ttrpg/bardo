import { hasControl } from "../text.ts";
import { RESULT_ID, type TickResult } from "./results.ts";

/**
 * The world's chronicle (module simulation): the notable things the world did on its own, a line
 * each, with the day and date, written as they happen. The GM's: no player view reads it.
 */
export const CHRONICLE_PATH = "rules/world/chronicle.md";
export const CHRONICLE_VERSION = 1;
/** The most lines it keeps; the oldest go first. */
export const MAX_CHRONICLE_LINES = 2000;
export const MAX_CHRONICLE_BYTES = 1024 * 1024;

export interface ChronicleLine {
  readonly id: string;
  readonly day: number;
  readonly date: string;
  readonly text: string;
}

const HEAD = [
  "# World chronicle",
  `<!-- bardo:chronicle v${CHRONICLE_VERSION} -->`,
  "",
  "What the world did on its own (module simulation), one line per notable result, the GM's alone. `bardo overrule <id>` takes one back.",
  "",
  "## Events",
];

const LINE = /^- (w\d+-\d+) \| day (\d+) \| ([^|]*) \| (.+)$/;

/** The chronicle's lines; null when the text is not one Bardo wrote. */
export function parseChronicle(text: string): ChronicleLine[] | null {
  const lines = text.split("\n");
  if (lines[1] !== HEAD[1]) return null;
  const out: ChronicleLine[] = [];
  for (const l of lines.slice(HEAD.length)) {
    if (l.trim() === "") continue;
    const m = LINE.exec(l);
    if (!m || m[1] === undefined || !RESULT_ID.test(m[1])) return null;
    out.push({
      id: m[1],
      day: Number(m[2]),
      date: (m[3] ?? "").trim(),
      text: m[4] ?? "",
    });
  }
  return out;
}

export const serializeChronicle = (lines: readonly ChronicleLine[]) =>
  [
    ...HEAD,
    ...lines
      .slice(-MAX_CHRONICLE_LINES)
      .map((l) => `- ${l.id} | day ${l.day} | ${l.date} | ${l.text}`),
    "",
  ].join("\n");

const oneLine = (s: string) =>
  hasControl(s) ? s.replace(/\p{Cc}/gu, " ") : s.replace(/\|/g, "/");

/**
 * The chronicle with the notable ones of `results` added, each dated by `dateOf` its day; null
 * when it would not change, or when the chronicle there does not read.
 */
export function chronicleWith(
  text: string | null,
  results: readonly TickResult[],
  dateOf: (day: number) => string,
): string | null {
  const notable = results.filter((r) => r.notable);
  if (notable.length === 0) return null;
  const lines = text === null ? [] : parseChronicle(text);
  // one that does not read (a hand edit) is kept as it is: Bardo never writes over what it
  // cannot read, and the world log still holds every result (review m16 P3)
  if (lines === null) return null;
  return serializeChronicle([
    ...lines,
    ...notable.map((r) => ({
      id: r.id,
      day: r.day + 1,
      date: oneLine(dateOf(r.day)),
      text: oneLine(r.text),
    })),
  ]);
}

/** The chronicle without the line of result `id`; null when it has none. */
export function chronicleWithout(text: string | null, id: string) {
  const lines = text === null ? null : parseChronicle(text);
  if (!lines?.some((l) => l.id === id)) return null;
  return serializeChronicle(lines.filter((l) => l.id !== id));
}
