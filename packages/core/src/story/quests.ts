import { isValidId } from "../campaign/path.ts";
import { groupAt, isMember } from "../guards.ts";
import { CONSEQUENCE_ID } from "../state.ts";
import { COMMENT_MARK, LINE_CONTROL, utf8Length } from "../text.ts";

export const QUESTS_PATH = "story/quests.md";
export const MAX_QUESTS_BYTES = 256 * 1024;
export const MAX_QUESTS = 200;
export const MAX_STEPS = 40;
export const MAX_CLUES = 40;
export const MAX_QUEST_TEXT = 300;

export const QUEST_KINDS = ["main", "side", "secret", "personal"] as const;
export type QuestKind = (typeof QUEST_KINDS)[number];
export const QUEST_STATUSES = ["open", "done", "failed", "abandoned"] as const;
export type QuestStatus = (typeof QUEST_STATUSES)[number];

export interface Step {
  readonly text: string;
  readonly done: boolean;
}

/** A clue tied to a quest: a line of the GM's, GM-only or not, or a claim a character holds. */
export type Clue =
  | { readonly kind: "text"; readonly text: string; readonly gm: boolean }
  | { readonly kind: "claim"; readonly claim: string };

export interface Quest {
  readonly id: string;
  readonly title: string;
  readonly kind: QuestKind;
  readonly status: QuestStatus;
  readonly goal: string;
  readonly stakes: string | null;
  /** The entity that gave the quest. */
  readonly giver: string | null;
  /** The character a personal quest belongs to. */
  readonly owner: string | null;
  readonly steps: readonly Step[];
  readonly outcome: string | null;
  readonly clues: readonly Clue[];
  /** The scheduled consequence (`c<n>`) that fires when the quest runs out of time. */
  readonly deadline: string | null;
  /** The event that made it. */
  readonly made: number;
  /** The event of its latest progress (made, a step, a clue, a deadline), and the clock then. */
  readonly moved: number;
  readonly movedAt: number;
}

/**
 * A quest's id: `q` and the number of the event that made it, so an id never says how many
 * quests exist. A hand-written file may already hold that id (the example's `q0` cannot clash,
 * but any other can): then `-2`, `-3` and so on.
 */
export const questId = (
  seq: number,
  taken: ReadonlySet<string> = new Set(),
) => {
  const base = `q${seq}`;
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
};
const QUEST_ID = /^q\d{1,15}(?:-\d{1,3})?$/;
export const isQuestId = (s: string) => QUEST_ID.test(s);

/** One line of quest text Bardo can store and read back. */
export const validQuestText = (s: string, max = MAX_QUEST_TEXT) =>
  s.length > 0 &&
  s.length <= max &&
  s === s.trim() &&
  !LINE_CONTROL.test(s) &&
  !COMMENT_MARK.test(s) &&
  !s.startsWith("#");

const CLAIM_ID = /^[A-Za-z0-9_.-]{1,64}$/;

const markerOf = (q: Quest) =>
  [
    `quest:${q.id}`,
    q.kind,
    q.status,
    `made:${q.made}`,
    `moved:${q.moved}`,
    `at:${q.movedAt}`,
    ...(q.giver ? [`giver:${q.giver}`] : []),
    ...(q.owner ? [`owner:${q.owner}`] : []),
    ...(q.deadline ? [`deadline:${q.deadline}`] : []),
  ].join(" ");

export function serializeQuests(quests: readonly Quest[]): string {
  const out = [
    "# Quests",
    "<!-- bardo:quests v1 -->",
    "",
    "What the story drives toward. Bardo keeps this file; change it with bardo quest. Secret quests are for the GM alone.",
  ];
  for (const q of quests) {
    out.push("", `## ${q.title}`, `<!-- ${markerOf(q)} -->`, `Goal: ${q.goal}`);
    if (q.stakes !== null) out.push(`Stakes: ${q.stakes}`);
    if (q.outcome !== null) out.push(`Outcome: ${q.outcome}`);
    for (const s of q.steps) out.push(`- [${s.done ? "x" : " "}] ${s.text}`);
    for (const c of q.clues)
      out.push(
        c.kind === "claim"
          ? `Clue claim: ${c.claim}`
          : `Clue${c.gm ? " (GM only)" : ""}: ${c.text}`,
      );
  }
  out.push("");
  return out.join("\n");
}

export type QuestsParse =
  | { readonly ok: true; readonly quests: readonly Quest[] }
  | { readonly ok: false; readonly issues: readonly string[] };

const nat = (s: string) => (/^\d{1,15}$/.test(s) ? Number(s) : null);

function parseMarker(
  line: string,
): Omit<
  Quest,
  "title" | "goal" | "stakes" | "steps" | "outcome" | "clues"
> | null {
  const m = /^<!-- (quest:\S+(?: \S+)*) -->$/.exec(line);
  if (!m) return null;
  const [head = "", kind, status, ...rest] = groupAt(m, 1).split(" ");
  const id = head.slice("quest:".length);
  if (
    !isQuestId(id) ||
    !isMember(QUEST_KINDS, kind) ||
    !isMember(QUEST_STATUSES, status)
  )
    return null;
  const f = new Map<string, string>();
  for (const tok of rest) {
    const i = tok.indexOf(":");
    const k = tok.slice(0, i);
    if (i < 1 || f.has(k)) return null;
    f.set(k, tok.slice(i + 1));
  }
  const made = nat(f.get("made") ?? "");
  const moved = nat(f.get("moved") ?? "");
  const movedAt = nat(f.get("at") ?? "");
  const giver = f.get("giver") ?? null;
  const owner = f.get("owner") ?? null;
  const deadline = f.get("deadline") ?? null;
  if (made === null || moved === null || movedAt === null) return null;
  if (giver !== null && !isValidId(giver)) return null;
  if (owner !== null && !isValidId(owner)) return null;
  if ((owner !== null) !== (kind === "personal")) return null;
  if (deadline !== null && !CONSEQUENCE_ID.test(deadline)) return null;
  for (const k of f.keys())
    if (!["made", "moved", "at", "giver", "owner", "deadline"].includes(k))
      return null;
  return { id, kind, status, made, moved, movedAt, giver, owner, deadline };
}

export function parseQuests(text: string): QuestsParse {
  if (utf8Length(text) > MAX_QUESTS_BYTES)
    return { ok: false, issues: ["TOO_LARGE"] };
  const issues = new Set<string>();
  let header = false;
  const quests: Quest[] = [];
  type Draft = {
    title: string;
    head: ReturnType<typeof parseMarker> | undefined;
    goal: string | null;
    stakes: string | null;
    outcome: string | null;
    steps: Step[];
    clues: Clue[];
  };
  let d: Draft | null = null;
  const close = () => {
    if (d === null) return;
    if (!d.head || d.goal === null || !validQuestText(d.title)) {
      issues.add("BAD_QUEST");
      return;
    }
    if (d.steps.length > MAX_STEPS || d.clues.length > MAX_CLUES)
      issues.add("TOO_MANY");
    if (quests.some((q) => q.id === d?.head?.id)) issues.add("DUPLICATE_ID");
    quests.push({
      ...d.head,
      title: d.title,
      goal: d.goal,
      stakes: d.stakes,
      outcome: d.outcome,
      steps: d.steps,
      clues: d.clues,
    });
  };
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trim();
    if (line === "") continue;
    const heading = /^## (.+)$/.exec(line);
    if (heading) {
      close();
      d = {
        title: groupAt(heading, 1).trim(),
        head: undefined,
        goal: null,
        stakes: null,
        outcome: null,
        steps: [],
        clues: [],
      };
      continue;
    }
    if (d === null) {
      if (line === "<!-- bardo:quests v1 -->") {
        if (header) issues.add("BAD_HEADER");
        header = true;
      } else if (COMMENT_MARK.test(line) || line.startsWith("## "))
        issues.add("UNKNOWN_LINE");
      continue;
    }
    if (d.head === undefined) {
      d.head = parseMarker(line);
      if (d.head === null) issues.add("BAD_QUEST");
      continue;
    }
    const field = /^(Goal|Stakes|Outcome): (.+)$/.exec(line);
    const step = /^- \[( |x)\] (.+)$/.exec(line);
    const clue = /^Clue( \(GM only\)| claim)?: (.+)$/.exec(line);
    if (field) {
      const [k, v] = [groupAt(field, 1), groupAt(field, 2).trim()];
      if (!validQuestText(v)) issues.add("BAD_TEXT");
      const key = k === "Goal" ? "goal" : k === "Stakes" ? "stakes" : "outcome";
      if (d[key] !== null) issues.add("BAD_QUEST");
      d[key] = v;
    } else if (step) {
      const t = groupAt(step, 2).trim();
      if (!validQuestText(t)) issues.add("BAD_TEXT");
      d.steps.push({ text: t, done: groupAt(step, 1) === "x" });
    } else if (clue) {
      const t = groupAt(clue, 2).trim();
      const mark = clue[1];
      if (mark === " claim") {
        if (!CLAIM_ID.test(t)) issues.add("BAD_TEXT");
        d.clues.push({ kind: "claim", claim: t });
      } else {
        if (!validQuestText(t)) issues.add("BAD_TEXT");
        d.clues.push({ kind: "text", text: t, gm: mark !== undefined });
      }
    } else issues.add("UNKNOWN_LINE");
  }
  close();
  if (!header) issues.add("BAD_HEADER");
  if (quests.length > MAX_QUESTS) issues.add("TOO_MANY");
  return issues.size
    ? { ok: false, issues: [...issues].sort() }
    : { ok: true, quests };
}

export const openMainQuest = (quests: readonly Quest[]) =>
  quests.find((q) => q.kind === "main" && q.status === "open") ?? null;

/** The first step not yet done. */
export const nextStep = (q: Quest) => q.steps.find((s) => !s.done) ?? null;
