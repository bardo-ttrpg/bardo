import { type Refusal, refuse } from "../errors.ts";
import {
  type Answer,
  answerOf,
  builtInQuestion,
  MAX_ANSWER,
  MAX_OWN_QUESTIONS,
  MAX_QUESTION,
  nextOwnId,
  nextQuestion,
  normalAnswer,
  parseSessionZero,
  SESSION_ZERO_PATH,
  type SessionZero,
  serializeSessionZero,
  setUpSessionZero,
  validAnswer,
  validQuestion,
} from "../story/sessionZero.ts";
import { type Noop, type Plan, plan } from "./plan.ts";

/**
 * The commands (as an event names them) that may run while a campaign is in setup: building the
 * world, its rules and its story, and keeping the files sound. Every other command plays, and waits
 * for session zero. A new command plays until it is named here.
 */
export const SETUP_COMMANDS: ReadonlySet<string> = new Set([
  "init",
  "setup",
  "quest",
  "add",
  "rules",
  "world",
  "counter",
  "condition",
  "undo",
  "accept",
  "repair",
]);

/**
 * A plain roll (dice, no named check, nobody opposed) may run in setup: character creation
 * rolls stats with it. A check plays, so it waits.
 */
export const isCreationRoll = (
  command: string,
  data: Readonly<Record<string, unknown>>,
) =>
  command === "roll" &&
  (data.check === undefined || data.check === null) &&
  (data.vs === undefined || data.vs === null);

/** The campaign's session zero from its file: none (a campaign made before setup) is set up. */
export function readSessionZero(text: string | null): SessionZero | Refusal {
  if (text === null) return setUpSessionZero();
  const p = parseSessionZero(text);
  if (p.ok) return p.value;
  return refuse(
    "BAD_FILE",
    `${SESSION_ZERO_PATH} cannot be read (${p.issues.join(", ")}).`,
    "Fix it by hand, then run bardo check.",
  );
}

const questionLine = (a: Answer) => `${a.id} (${a.title})`;

/**
 * Whether a command may run now: null when it may; SETUP_PENDING, naming the next question,
 * when the campaign is in setup and the command plays. A session-zero file Bardo cannot read
 * keeps play waiting too.
 */
export function setupGate(
  command: string,
  sessionZeroText: string | null,
  data: Readonly<Record<string, unknown>> = {},
): Refusal | null {
  if (SETUP_COMMANDS.has(command) || isCreationRoll(command, data)) return null;
  const sz = readSessionZero(sessionZeroText);
  if ("_tag" in sz) return sz;
  if (sz.status === "done") return null;
  const next = nextQuestion(sz);
  return refuse(
    "SETUP_PENDING",
    `Session zero is not finished, so play waits. ${next ? `Next question: ${questionLine(next)}.` : "Every question is answered: finish it with bardo setup done."}`,
    "Run bardo setup, ask the player that one question, record the answer with bardo setup answer, and finish with bardo setup done.",
  );
}

export interface SetupAnswerOutput {
  readonly question: string;
  readonly title: string;
  readonly state: Answer["state"];
  readonly answer: string | null;
  readonly next: { readonly id: string; readonly title: string } | null;
  readonly status: SessionZero["status"];
}

const nextOf = (sz: SessionZero) => {
  const n = nextQuestion(sz);
  return n ? { id: n.id, title: n.title } : null;
};

export function decideSetupAnswer(
  input: {
    readonly id: string;
    readonly answer: string | null;
    readonly youDecide: boolean;
  },
  sz: SessionZero,
): Plan<SetupAnswerOutput> | Noop<SetupAnswerOutput> | Refusal {
  if (input.youDecide === (input.answer !== null))
    return refuse(
      "USAGE",
      "Give the player's answer in quotes, or --you-decide when they left it to the GM, not both.",
    );
  const q = answerOf(sz, input.id);
  if (q === null)
    return refuse(
      "UNKNOWN_QUESTION",
      `Session zero has no question “${input.id}”.`,
      "bardo setup --all lists the questions and their ids.",
    );
  const text = input.answer === null ? null : normalAnswer(input.answer);
  if (text !== null && !validAnswer(text))
    return refuse(
      "BAD_TEXT",
      `An answer is up to ${MAX_ANSWER} characters, without control characters, HTML comment markers or lines starting with #.`,
    );
  const answer: Answer = {
    ...q,
    state: text === null ? "you-decide" : "answered",
    text,
  };
  const after: SessionZero = {
    ...sz,
    answers: sz.answers.map((a) => (a.id === q.id ? answer : a)),
  };
  const output: SetupAnswerOutput = {
    question: q.id,
    title: q.title,
    state: answer.state,
    answer: text,
    next: nextOf(after),
    status: sz.status,
  };
  if (q.state === answer.state && q.text === answer.text)
    return { noop: true, output };
  return plan({
    command: "setup",
    summary:
      text === null
        ? `Session zero: the player left “${q.title}” to the GM`
        : `Session zero: ${q.title}: ${text.replace(/\s+/g, " ")}`,
    data: {
      action: "answer",
      question: q.id,
      state: answer.state,
      replaced: q.state !== "open",
    },
    changes: [
      { path: SESSION_ZERO_PATH, content: serializeSessionZero(after) },
    ],
    output,
  });
}

export interface SetupAskOutput {
  readonly question: string;
  readonly title: string;
  readonly status: SessionZero["status"];
}

export function decideSetupAsk(
  question: string,
  sz: SessionZero,
): Plan<SetupAskOutput> | Refusal {
  const title = question.trim();
  if (!validQuestion(title))
    return refuse(
      "BAD_TEXT",
      `A question is one line of up to ${MAX_QUESTION} characters, without control characters or HTML comment markers, not starting with #.`,
    );
  if (sz.answers.filter((a) => a.own).length >= MAX_OWN_QUESTIONS)
    return refuse(
      "TOO_LARGE",
      `Session zero holds at most ${MAX_OWN_QUESTIONS} questions of the GM's own.`,
    );
  if (sz.answers.some((a) => a.title.toLowerCase() === title.toLowerCase()))
    return refuse(
      "QUESTION_EXISTS",
      "Session zero already asks this question.",
      "bardo setup --all lists the questions.",
    );
  const id = nextOwnId(sz);
  const after: SessionZero = {
    ...sz,
    answers: [
      ...sz.answers,
      { id, title, state: "open", text: null, own: true },
    ],
  };
  return plan({
    command: "setup",
    summary: `Session zero: the GM asks “${title}”`,
    data: { action: "ask", question: id },
    changes: [
      { path: SESSION_ZERO_PATH, content: serializeSessionZero(after) },
    ],
    output: { question: id, title, status: after.status },
  });
}

export interface SetupDoneOutput {
  readonly status: "done";
  readonly answered: number;
}

/**
 * Finishes session zero: only when every question has an answer and the story has its purpose
 * (an open main quest). Otherwise SETUP_INCOMPLETE, listing what is missing.
 */
export function decideSetupDone(
  sz: SessionZero,
  hasMainQuest: boolean,
): Plan<SetupDoneOutput> | Noop<SetupDoneOutput> | Refusal {
  const output: SetupDoneOutput = {
    status: "done",
    answered: sz.answers.length,
  };
  if (sz.status === "done") return { noop: true, output };
  const open = sz.answers.filter((a) => a.state === "open");
  const missing = [
    ...open.map(questionLine),
    ...(hasMainQuest
      ? []
      : [
          'an open main quest (bardo quest add "<title>" --kind main --goal "<goal>", from the length-and-goal answer)',
        ]),
  ];
  if (missing.length)
    return refuse(
      "SETUP_INCOMPLETE",
      `Session zero is not finished. Missing: ${missing.join("; ")}.`,
      "Ask the player each open question, one at a time, and record the answers with bardo setup answer.",
    );
  const after: SessionZero = { ...sz, status: "done" };
  return plan({
    command: "setup",
    summary: "Session zero is done: play can begin",
    data: { action: "done" },
    changes: [
      { path: SESSION_ZERO_PATH, content: serializeSessionZero(after) },
    ],
    output,
  });
}

/** What `bardo setup` shows: where session zero stands and the next question with its help. */
export function setupView(sz: SessionZero, all: boolean, recorded = true) {
  const next = nextQuestion(sz);
  const help = next ? builtInQuestion(next.id) : undefined;
  const limits = answerOf(sz, "limits");
  return {
    status: sz.status,
    recorded,
    answered: sz.answers.filter((a) => a.state !== "open").length,
    questions: sz.answers.length,
    next: next
      ? {
          id: next.id,
          title: next.title,
          ...(help
            ? { why: help.why, ask: help.ask, youDecide: help.youDecide }
            : {
                why: null,
                ask: next.title,
                youDecide:
                  "The GM decides and tells the player what they chose.",
              }),
        }
      : null,
    limits: limitsOf(limits),
    ...(all
      ? {
          all: sz.answers.map((a) => ({
            id: a.id,
            title: a.title,
            state: a.state,
            answer: a.text,
            own: a.own,
          })),
        }
      : {}),
  };
}
export type SetupView = ReturnType<typeof setupView>;

/** The limits answer as every session shows it; null while it is open. */
export function limitsOf(a: Answer | null): string | null {
  if (a === null || a.state === "open") return null;
  if (a.state === "you-decide") {
    const q = builtInQuestion("limits");
    return `Left to the GM: ${q?.youDecide ?? ""}`.trim();
  }
  return a.text;
}
