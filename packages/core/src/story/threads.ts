import { isValidId } from "../campaign/path.ts";
import { groupAt } from "../guards.ts";
import { utf8Length } from "../text.ts";
import { isQuestId, MAX_QUEST_TEXT, validQuestText } from "./quests.ts";

/**
 * Threads and clues: the story's open questions, promises and foreshadowing that are not quests,
 * and the evidence the party may find. One file each, under story/threads/ and story/clues/,
 * written by Bardo alone. The text is one line, as a quest's is.
 */
export const THREADS_DIR = "story/threads";
export const CLUES_DIR = "story/clues";
export const threadPath = (id: string) => `${THREADS_DIR}/${id}.md`;
export const cluePath = (id: string) => `${CLUES_DIR}/${id}.md`;
/** How a party view names the file of a GM-only thread or clue. */
export const GM_STORY = "a GM-only story file";
export const MAX_THREAD_FILE_BYTES = 8 * 1024;
export const MAX_CLUE_FILE_BYTES = 8 * 1024;
/** How many threads, and how many clues, a campaign keeps. */
export const MAX_THREADS = 500;
export const MAX_STORY_CLUES = 1000;
/** How many entities one thread is about. */
export const MAX_THREAD_ABOUT = 8;
/** How many characters may have found one clue. */
export const MAX_FINDERS = 32;
export const MAX_STORY_TEXT = MAX_QUEST_TEXT;

export type ThreadStatus = "open" | "closed";

export interface Thread {
  readonly id: string;
  readonly text: string;
  readonly status: ThreadStatus;
  /** Foreshadowing only the GM knows: no player view shows it. */
  readonly gm: boolean;
  /** The entities it is about. */
  readonly about: readonly string[];
  readonly quest: string | null;
  readonly outcome: string | null;
  /** The event that made it. */
  readonly made: number;
  /** The event that last moved it (made, closed, reopened), and the clock then. */
  readonly moved: number;
  readonly movedAt: number;
}

/** What a clue is evidence of: a thread, a quest, an entity or one fact of an entity. */
export type ClueTarget =
  | { readonly kind: "thread"; readonly id: string }
  | { readonly kind: "quest"; readonly id: string }
  | { readonly kind: "entity"; readonly id: string }
  | { readonly kind: "fact"; readonly id: string; readonly key: string };

export interface Finder {
  readonly who: string;
  /** The event in which they found it. */
  readonly at: number;
}

export interface StoryClue {
  readonly id: string;
  readonly text: string;
  /** A clue whose link is the GM's alone: the party may find it, never what it points to. */
  readonly gm: boolean;
  readonly points: ClueTarget | null;
  /** Where it can be found: a place, a thing or an NPC. */
  readonly at: string | null;
  readonly made: number;
  readonly found: readonly Finder[];
}

const THREAD_ID = /^th\d{1,15}(?:-\d{1,3})?$/;
const CLUE_ID = /^cl\d{1,15}(?:-\d{1,3})?$/;
export const isThreadId = (s: string) => THREAD_ID.test(s);
export const isClueId = (s: string) => CLUE_ID.test(s);

const nextId = (base: string, taken: ReadonlySet<string>) => {
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
};
/** A thread's id: `th` and the number of the event that made it, as a quest's is. */
export const threadId = (seq: number, taken: ReadonlySet<string> = new Set()) =>
  nextId(`th${seq}`, taken);
/** A clue's id: `cl` and the number of the event that made it. */
export const clueId = (seq: number, taken: ReadonlySet<string> = new Set()) =>
  nextId(`cl${seq}`, taken);

export const validStoryText = (s: string) => validQuestText(s, MAX_STORY_TEXT);

const nat = (s: string | undefined) =>
  s !== undefined && /^\d{1,15}$/.test(s) ? Number(s) : null;

/** The tokens of a `<!-- bardo:<kind> v1 … -->` marker, or null when the line is not one. */
function markerTokens(line: string, kind: string): string[] | null {
  const m = new RegExp(`^<!-- bardo:${kind} v1 ((?:\\S+ )*\\S+) -->$`).exec(
    line,
  );
  return m ? groupAt(m, 1).split(" ") : null;
}

function fieldsOf(
  tokens: readonly string[],
  flags: readonly string[],
): { fields: Map<string, string>; flags: Set<string> } | null {
  const fields = new Map<string, string>();
  const seen = new Set<string>();
  for (const tok of tokens) {
    const i = tok.indexOf(":");
    if (i < 0) {
      if (!flags.includes(tok) || seen.has(tok)) return null;
      seen.add(tok);
      continue;
    }
    const k = tok.slice(0, i);
    if (i < 1 || fields.has(k)) return null;
    fields.set(k, tok.slice(i + 1));
  }
  return { fields, flags: seen };
}

const lines = (text: string) =>
  text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("# "));

export function serializeThread(t: Thread): string {
  const marker = [
    `id:${t.id}`,
    t.status,
    `made:${t.made}`,
    `moved:${t.moved}`,
    `at:${t.movedAt}`,
    ...(t.about.length ? [`about:${t.about.join(",")}`] : []),
    ...(t.quest ? [`quest:${t.quest}`] : []),
    ...(t.gm ? ["gm"] : []),
  ].join(" ");
  return [
    `# Thread ${t.id}`,
    `<!-- bardo:thread v1 ${marker} -->`,
    "",
    `Text: ${t.text}`,
    ...(t.outcome === null ? [] : [`Outcome: ${t.outcome}`]),
    "",
  ].join("\n");
}

export type StoryParse<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly issues: readonly string[] };

const fail = <T>(...issues: string[]): StoryParse<T> => ({
  ok: false,
  issues: [...new Set(issues)].sort(),
});

export function parseThread(text: string): StoryParse<Thread> {
  if (utf8Length(text) > MAX_THREAD_FILE_BYTES) return fail("TOO_LARGE");
  const [head, ...rest] = lines(text);
  const tokens = head === undefined ? null : markerTokens(head, "thread");
  const f = tokens && fieldsOf(tokens, ["open", "closed", "gm"]);
  if (!f) return fail("BAD_HEADER");
  const id = f.fields.get("id") ?? "";
  const made = nat(f.fields.get("made"));
  const moved = nat(f.fields.get("moved"));
  const movedAt = nat(f.fields.get("at"));
  const about = f.fields.get("about")?.split(",") ?? [];
  const quest = f.fields.get("quest") ?? null;
  const open = f.flags.has("open");
  if (
    !isThreadId(id) ||
    made === null ||
    moved === null ||
    movedAt === null ||
    open === f.flags.has("closed") ||
    about.length > MAX_THREAD_ABOUT ||
    !about.every(isValidId) ||
    new Set(about).size !== about.length ||
    (quest !== null && !isQuestId(quest)) ||
    [...f.fields.keys()].some(
      (k) => !["id", "made", "moved", "at", "about", "quest"].includes(k),
    )
  )
    return fail("BAD_HEADER");
  let body: string | null = null;
  let outcome: string | null = null;
  const issues: string[] = [];
  for (const line of rest) {
    const m = /^(Text|Outcome): (.+)$/.exec(line);
    if (!m) {
      issues.push("UNKNOWN_LINE");
      continue;
    }
    const v = groupAt(m, 2).trim();
    if (!validStoryText(v)) issues.push("BAD_TEXT");
    if (groupAt(m, 1) === "Text") {
      if (body !== null) issues.push("UNKNOWN_LINE");
      body = v;
    } else {
      if (outcome !== null) issues.push("UNKNOWN_LINE");
      outcome = v;
    }
  }
  if (body === null) issues.push("BAD_TEXT");
  if (!open && outcome === null) issues.push("BAD_TEXT");
  if (issues.length || body === null) return fail(...issues);
  return {
    ok: true,
    value: {
      id,
      text: body,
      status: open ? "open" : "closed",
      gm: f.flags.has("gm"),
      about,
      quest,
      outcome,
      made,
      moved,
      movedAt,
    },
  };
}

/** A target as it is typed and stored: `th3`, `q2`, an entity id, or `<entity>#<key>`. */
export const targetText = (t: ClueTarget) =>
  t.kind === "fact" ? `${t.id}#${t.key}` : t.id;

const FACT_KEY = /^[a-z0-9_][a-z0-9_-]{0,63}$/;

/** What a typed target names, by its form alone (whether it exists is the caller's to check). */
export function parseTarget(s: string): ClueTarget | null {
  if (isThreadId(s)) return { kind: "thread", id: s };
  if (isQuestId(s)) return { kind: "quest", id: s };
  const hash = s.indexOf("#");
  if (hash >= 0) {
    const id = s.slice(0, hash);
    const key = s.slice(hash + 1).toLowerCase();
    return isValidId(id) && FACT_KEY.test(key)
      ? { kind: "fact", id, key }
      : null;
  }
  return isValidId(s) ? { kind: "entity", id: s } : null;
}

export function serializeClue(c: StoryClue): string {
  const marker = [
    `id:${c.id}`,
    `made:${c.made}`,
    ...(c.points ? [`points:${targetText(c.points)}`] : []),
    ...(c.at ? [`at:${c.at}`] : []),
    ...(c.gm ? ["gm"] : []),
  ].join(" ");
  return [
    `# Clue ${c.id}`,
    `<!-- bardo:clue v1 ${marker} -->`,
    "",
    `Text: ${c.text}`,
    ...c.found.map((f) => `Found: ${f.who} ev:${f.at}`),
    "",
  ].join("\n");
}

export function parseClue(text: string): StoryParse<StoryClue> {
  if (utf8Length(text) > MAX_CLUE_FILE_BYTES) return fail("TOO_LARGE");
  const [head, ...rest] = lines(text);
  const tokens = head === undefined ? null : markerTokens(head, "clue");
  const f = tokens && fieldsOf(tokens, ["gm"]);
  if (!f) return fail("BAD_HEADER");
  const id = f.fields.get("id") ?? "";
  const made = nat(f.fields.get("made"));
  const pointsText = f.fields.get("points");
  const points = pointsText === undefined ? null : parseTarget(pointsText);
  const at = f.fields.get("at") ?? null;
  if (
    !isClueId(id) ||
    made === null ||
    (pointsText !== undefined && points === null) ||
    (at !== null && !isValidId(at)) ||
    [...f.fields.keys()].some(
      (k) => !["id", "made", "points", "at"].includes(k),
    )
  )
    return fail("BAD_HEADER");
  let body: string | null = null;
  const found: Finder[] = [];
  const issues: string[] = [];
  for (const line of rest) {
    const t = /^Text: (.+)$/.exec(line);
    const fd = /^Found: (\S+) ev:(\d{1,15})$/.exec(line);
    if (t) {
      const v = groupAt(t, 1).trim();
      if (!validStoryText(v)) issues.push("BAD_TEXT");
      if (body !== null) issues.push("UNKNOWN_LINE");
      body = v;
    } else if (fd) {
      const who = groupAt(fd, 1);
      if (!isValidId(who) || found.some((x) => x.who === who))
        issues.push("BAD_FINDER");
      found.push({ who, at: Number(groupAt(fd, 2)) });
    } else issues.push("UNKNOWN_LINE");
  }
  if (body === null) issues.push("BAD_TEXT");
  if (found.length > MAX_FINDERS) issues.push("TOO_MANY");
  if (issues.length || body === null) return fail(...issues);
  return {
    ok: true,
    value: { id, text: body, gm: f.flags.has("gm"), points, at, made, found },
  };
}
