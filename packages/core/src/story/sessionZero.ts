import { groupAt } from "../guards.ts";
import {
  COMMENT_MARK,
  LINE_CONTROL,
  PROSE_CONTROL,
  utf8Length,
} from "../text.ts";

export const SESSION_ZERO_PATH = "story/session-zero.md";
export const MAX_SESSION_ZERO_BYTES = 64 * 1024;
export const MAX_ANSWER = 2000;
export const MAX_QUESTION = 200;
export const MAX_OWN_QUESTIONS = 20;

/** One of Bardo's setup questions: what it asks, why, a way to ask it, and what "you decide" means. */
export interface SetupQuestion {
  readonly id: string;
  readonly title: string;
  readonly why: string;
  readonly ask: string;
  readonly youDecide: string;
}

/**
 * Questions added after session zero first shipped: a file written before one was added lacks
 * it, and reads with it open rather than as damaged.
 */
const LATER_QUESTIONS: ReadonlySet<string> = new Set(["modules"]);

/** The setup questions of ADR 0002 and 0004, in the order session zero asks them. */
export const SETUP_QUESTIONS: readonly SetupQuestion[] = [
  {
    id: "game",
    title: "The game and its rules",
    why: "Which game system you play decides the dice, the checks and how characters are built.",
    ask: "What game do you want to play: a system you know (and its rulebook, if you have it), or simple rules we make up together?",
    youDecide:
      "The GM picks a light system that fits the setting and drafts its checks for the player to approve.",
  },
  {
    id: "setting",
    title: "Setting and genre",
    why: "The world, its era and its genre shape every place, person and name.",
    ask: "Where and when does the story take place, and what kind of story is it: fantasy, science fiction, horror, mystery, something else?",
    youDecide: "The GM invents a setting and describes it before play begins.",
  },
  {
    id: "modules",
    title: "Modules",
    why: "Bardo has a core every game gets and optional modules (bardo setup lists each with what it is good for). The game needs the ones that fit it, and no more.",
    ask: "Bardo can also run a generated world, a calendar of the setting's own, fights with a turn order, an oracle, or the world's factions and their schemes. From the game we chose, I suggest these: (your suggestion). Shall I switch those on?",
    youDecide:
      "The GM picks the modules the game and its rulebook need, switches them on and tells the player which.",
  },
  {
    id: "tone",
    title: "Tone",
    why: "Tone sets how light or grim, how funny or serious, the story feels.",
    ask: "What should the game feel like: light and funny, heroic, gritty, dark, cozy, tense?",
    youDecide: "The GM sets a tone that suits the setting and says it.",
  },
  {
    id: "limits",
    title: "Limits: lines and veils",
    why: "Lines are things that never appear in the story; veils happen only off-screen. The GM respects them every session.",
    ask: "Is there anything that must never appear in our story (lines), or that may happen only off-screen (veils)? 'None' is a fine answer.",
    youDecide:
      "The GM keeps to common limits: no sexual content, no harm to children, no cruelty in detail.",
  },
  {
    id: "party",
    title: "The party",
    why: "Who plays, how many characters and how they know each other.",
    ask: "How many characters will you play, and how do they know each other?",
    youDecide:
      "The GM suggests a small party with a reason to travel together.",
  },
  {
    id: "characters",
    title: "Character creation",
    why: "Characters can be built by the player, together with the GM, or made by the GM.",
    ask: "Do you want to build your characters yourself, build them with me step by step, or have me make them for you?",
    youDecide:
      "The GM makes the characters from the other answers and shows them before play.",
  },
  {
    id: "danger",
    title: "Difficulty and danger",
    why: "How hard the game is, and whether characters can die.",
    ask: "How dangerous should it be: forgiving, fair but risky, or deadly? Can characters die?",
    youDecide:
      "The GM plays it fair but risky: death is possible but never cheap.",
  },
  {
    id: "dice",
    title: "Dice visibility",
    why: "Whether the player sees every roll, or the GM rolls some in secret.",
    ask: "Do you want to see every roll, or may I roll some things in secret (what an NPC notices, a hidden trap)?",
    youDecide:
      "The GM shows the player's rolls and keeps rolls about hidden things secret.",
  },
  {
    id: "goal",
    title: "Length and goal",
    why: "How long the campaign runs and what the story drives toward: this becomes the main quest.",
    ask: "How long should the campaign be (one evening, a few sessions, an open-ended saga), and what should the story be about: a goal, a threat, a mystery?",
    youDecide:
      "The GM sets a goal that fits the setting, tells the player, and makes it the main quest.",
  },
  {
    id: "narration",
    title: "Narration style",
    why: "How the GM tells the story: long or short descriptions, which person and tense, how much dialogue.",
    ask: "How should I narrate: short and punchy or rich and descriptive, lots of dialogue or more description?",
    youDecide:
      "The GM narrates concisely in the second person and the present tense.",
  },
  {
    id: "opening",
    title: "The opening scene",
    why: "Where and how the first scene begins.",
    ask: "How should the story begin: in the middle of action, at a quiet start, or somewhere you have in mind?",
    youDecide:
      "The GM opens with a scene that puts the main quest in front of the party.",
  },
];

const BUILT_IN = new Map(SETUP_QUESTIONS.map((q) => [q.id, q]));
const OWN_ID = /^ask-([1-9]\d{0,3})$/;

export type AnswerState = "open" | "answered" | "you-decide";

/**
 * One question and the player's answer to it. `text` is the answer for `answered`, and for
 * `you-decide` what the GM chose when Bardo keeps that (the modules), else null.
 */
export interface Answer {
  readonly id: string;
  readonly title: string;
  readonly state: AnswerState;
  readonly text: string | null;
  /** A question the GM added (`bardo setup ask`). */
  readonly own: boolean;
}

export interface SessionZero {
  readonly status: "setup" | "done";
  readonly answers: readonly Answer[];
}

/** A new campaign's session zero: in setup, every question open. */
export const newSessionZero = (): SessionZero => ({
  status: "setup",
  answers: SETUP_QUESTIONS.map((q) => ({
    id: q.id,
    title: q.title,
    state: "open",
    text: null,
    own: false,
  })),
});

/** The session zero of a campaign that has no file: made before setup existed, so it is set up. */
export const setUpSessionZero = (): SessionZero => ({
  ...newSessionZero(),
  status: "done",
});

export const builtInQuestion = (id: string) => BUILT_IN.get(id);

/** A player's answer Bardo can store and read back: prose, no headings and no HTML comments. */
export const validAnswer = (s: string) =>
  s.trim().length > 0 &&
  s.length <= MAX_ANSWER &&
  s === s.trim() &&
  !PROSE_CONTROL.test(s) &&
  !COMMENT_MARK.test(s) &&
  !s.split("\n").some((l) => l.trimStart().startsWith("#"));

export const validQuestion = (s: string) =>
  s.length > 0 &&
  s.length <= MAX_QUESTION &&
  s === s.trim() &&
  !LINE_CONTROL.test(s) &&
  !COMMENT_MARK.test(s) &&
  !s.startsWith("#");

export const normalAnswer = (s: string) =>
  s
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

const YOU_DECIDE_LINE = "_The player left this to the GM._";
const MARKER = /^<!-- bardo:session-zero v1 status:(setup|done) -->$/;
const Q_MARKER =
  /^<!-- q:([a-z][a-z0-9-]{0,15}) (open|answered|you-decide)( own)? -->$/;

/** The canonical order: Bardo's questions first, in their order, then the GM's own by number. */
const ordered = (answers: readonly Answer[]) => {
  const rank = (a: Answer) => {
    const i = SETUP_QUESTIONS.findIndex((q) => q.id === a.id);
    return i >= 0 ? i : 1000 + Number(OWN_ID.exec(a.id)?.[1] ?? 0);
  };
  return [...answers].sort((a, b) => rank(a) - rank(b));
};

export function serializeSessionZero(sz: SessionZero): string {
  const out = [
    "# Session zero",
    `<!-- bardo:session-zero v1 status:${sz.status} -->`,
    "",
    "The player's answers before the first game, in their own words. The GM reads them every session and keeps to the limits always.",
  ];
  for (const a of ordered(sz.answers)) {
    out.push(
      "",
      `## ${a.title}`,
      `<!-- q:${a.id} ${a.state}${a.own ? " own" : ""} -->`,
    );
    if (a.state === "answered" && a.text !== null) out.push(a.text);
    if (a.state === "you-decide")
      out.push(YOU_DECIDE_LINE, ...(a.text === null ? [] : ["", a.text]));
  }
  out.push("");
  return out.join("\n");
}

export type SessionZeroParse =
  | { readonly ok: true; readonly value: SessionZero }
  | { readonly ok: false; readonly issues: readonly string[] };

export function parseSessionZero(text: string): SessionZeroParse {
  if (utf8Length(text) > MAX_SESSION_ZERO_BYTES)
    return { ok: false, issues: ["TOO_LARGE"] };
  const issues = new Set<string>();
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let status: SessionZero["status"] | null = null;
  const answers: Answer[] = [];
  let title: string | null = null;
  let current: { id: string; state: AnswerState; own: boolean } | null = null;
  let body: string[] = [];
  const close = () => {
    if (title === null) return;
    if (current === null) {
      issues.add("BAD_QUESTION");
      return;
    }
    const prose = normalAnswer(body.join("\n"));
    const builtIn = BUILT_IN.get(current.id);
    if (current.own !== (builtIn === undefined)) issues.add("BAD_QUESTION");
    if (current.own && (!OWN_ID.test(current.id) || !validQuestion(title)))
      issues.add("BAD_QUESTION");
    if (current.state === "answered" && !validAnswer(prose))
      issues.add("BAD_ANSWER");
    if (current.state === "open" && prose !== "") issues.add("BAD_ANSWER");
    const chosen =
      current.state === "you-decide" &&
      prose.startsWith(`${YOU_DECIDE_LINE}\n\n`)
        ? prose.slice(YOU_DECIDE_LINE.length + 2)
        : null;
    if (
      current.state === "you-decide" &&
      prose !== "" &&
      prose !== YOU_DECIDE_LINE &&
      (chosen === null || !validAnswer(chosen))
    )
      issues.add("BAD_ANSWER");
    if (answers.some((a) => a.id === current?.id))
      issues.add("DUPLICATE_QUESTION");
    answers.push({
      id: current.id,
      title: builtIn?.title ?? title,
      state: current.state,
      text: current.state === "answered" ? prose : chosen,
      own: current.own,
    });
  };
  for (const raw of lines) {
    const line = raw.trim();
    const heading = /^## (.+)$/.exec(line);
    if (heading) {
      close();
      title = groupAt(heading, 1).trim();
      current = null;
      body = [];
      continue;
    }
    if (title === null) {
      const m = MARKER.exec(line);
      if (m) {
        if (status !== null) issues.add("BAD_HEADER");
        status = groupAt(m, 1) === "done" ? "done" : "setup";
      } else if (COMMENT_MARK.test(line)) issues.add("UNKNOWN_LINE");
      continue;
    }
    if (current === null && body.every((l) => l.trim() === "")) {
      if (line === "") continue;
      const q = Q_MARKER.exec(line);
      if (q) {
        const state = groupAt(q, 2);
        current = {
          id: groupAt(q, 1),
          state:
            state === "answered" || state === "you-decide" ? state : "open",
          own: q[3] !== undefined,
        };
        continue;
      }
      issues.add("BAD_QUESTION");
      continue;
    }
    if (line.startsWith("#") || COMMENT_MARK.test(line))
      issues.add("UNKNOWN_LINE");
    body.push(raw);
  }
  close();
  if (status === null) issues.add("BAD_HEADER");
  for (const q of SETUP_QUESTIONS)
    if (!answers.some((a) => a.id === q.id)) {
      if (!LATER_QUESTIONS.has(q.id)) issues.add("MISSING_QUESTION");
      else
        answers.push({
          id: q.id,
          title: q.title,
          state: "open",
          text: null,
          own: false,
        });
    }
  if (answers.filter((a) => a.own).length > MAX_OWN_QUESTIONS)
    issues.add("TOO_MANY_QUESTIONS");
  return issues.size > 0 || status === null
    ? { ok: false, issues: [...issues].sort() }
    : { ok: true, value: { status, answers: ordered(answers) } };
}

/** The question session zero asks next: the first one without an answer, or null. */
export const nextQuestion = (sz: SessionZero): Answer | null =>
  sz.answers.find((a) => a.state === "open") ?? null;

export const answerOf = (sz: SessionZero, id: string) =>
  sz.answers.find((a) => a.id === id) ?? null;

export const nextOwnId = (sz: SessionZero) =>
  `ask-${Math.max(0, ...sz.answers.map((a) => Number(OWN_ID.exec(a.id)?.[1] ?? 0))) + 1}`;
