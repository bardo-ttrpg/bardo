import { type CampaignConfig, serializeConfig } from "../campaign/config.ts";
import { isRefusal, type Refusal, refuse, type Warning } from "../errors.ts";
import { type EventLine, undoneSeqs } from "../log/events.ts";
import { EVENT_SPECS, eventSpecOf } from "../log/registry.ts";
import {
  isModuleOn,
  MODULE_IDS,
  modulesOn,
  withModules,
} from "../modules/enabled.ts";
import { PLAYERS } from "../players/players.ts";
import {
  LIMITS_PATH,
  type Limit,
  type Limits,
  limitsWithAnswer,
  MAX_LIMITS,
  serializeLimits,
} from "../safety/limits.ts";
import {
  type Answer,
  answerOf,
  builtInQuestion,
  MAX_ANSWER,
  MAX_OWN_QUESTIONS,
  MAX_QUESTION,
  newSessionZero,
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
import {
  checkModuleIds,
  copiedTables,
  type ModuleLine,
  moduleLines,
  ratesKept,
  refuseMidFight,
  type SwitchWorld,
  switchedOnFiles,
} from "./module.ts";
import { type Noop, type Plan, plan } from "./plan.ts";

/**
 * The commands (as an event names them) that may run while a campaign is in setup: those with a
 * kind of class `build` in the event registry (building the world, its rules and its story, and
 * keeping the files sound). Every other command plays and waits for session zero, except
 * character creation (isCreation). A command plays until the registry says otherwise.
 */
export const SETUP_COMMANDS: ReadonlySet<string> = new Set(
  EVENT_SPECS.filter((k) => k.gate === "build").map((k) => k.command),
);

/**
 * Where a campaign stands, from the event log, never from a file the agent can edit:
 * - `legacy`: made before session zero (its init event did not start setup), so it is set up;
 * - `setup`: its init event started setup and no `setup done` stands (none, or it was undone);
 * - `done`: a `setup done` stands.
 * A log without an init event (the example, never committed to) whose session-zero file says
 * `status:setup` is in setup too, so a planted file cannot be read as set up either.
 */
export type SetupPhase = "legacy" | "setup" | "done";

export function setupPhase(
  events: readonly EventLine[],
  sessionZeroText: string | null,
): SetupPhase {
  const init = events.find((e) => e.command === "init");
  const started =
    init !== undefined
      ? init.data.setup === true
      : sessionZeroText !== null &&
        (() => {
          const p = parseSessionZero(sessionZeroText);
          return p.ok && p.value.status === "setup";
        })();
  if (!started) return "legacy";
  const undone = undoneSeqs(events);
  const done = events.some(
    (e) =>
      e.command === "setup" &&
      e.data.action === "done" &&
      e.undoes === null &&
      !undone.has(e.seq),
  );
  return done ? "done" : "setup";
}

/** The session-zero hint: the file is the readable copy of the answers; never remove it. */
const SESSION_ZERO_HINT =
  "Fix story/session-zero.md by hand so it reads again (bardo setup --all lists the questions), then run bardo check. Removing it does not finish session zero.";

/**
 * The campaign's session zero: its answers from the file, its status from the log. A campaign
 * still in setup whose file is missing starts its answers again; one that cannot be read is BAD_FILE.
 */
export function readSessionZero(
  text: string | null,
  phase: SetupPhase,
): SessionZero | Refusal {
  const status = phase === "setup" ? "setup" : "done";
  if (text === null)
    return phase === "setup" ? newSessionZero() : setUpSessionZero();
  const p = parseSessionZero(text);
  if (p.ok) return { ...p.value, status };
  return refuse(
    "BAD_FILE",
    `${SESSION_ZERO_PATH} cannot be read (${p.issues.join(", ")}).`,
    SESSION_ZERO_HINT,
  );
}

/**
 * Character creation in setup: an event whose kind is of class `creation` and whose own test
 * passes (a plain roll of raw dice by nobody or a party character; a counter set or a condition
 * on a party character). Anything else a building command could do to an NPC or by dice plays,
 * and waits.
 */
export function isCreation(
  command: string,
  data: Readonly<Record<string, unknown>>,
  party: readonly string[],
): boolean {
  const kind = eventSpecOf({ command, data });
  const parsed = kind?.parse(data) ?? null;
  return (
    kind?.gate === "creation" &&
    parsed !== null &&
    kind.creation?.(parsed, party) === true
  );
}

const questionLine = (a: Answer) => `${a.id} (${a.title})`;

/** What the gate knows of the campaign: its phase, its session-zero text and its party. */
export interface GateWorld {
  /** The phase the gate uses (gatePhase: the log's, or setup when the state's mirror disagrees). */
  readonly phase: SetupPhase;
  readonly sessionZeroText: string | null;
  readonly party: readonly string[];
}

/**
 * Whether a command may run now: null when it may; SETUP_PENDING, naming the next question,
 * when the campaign is in setup and the command plays. The phase comes from the log, so a
 * deleted, renamed or edited file keeps play waiting. Character creation (isCreation) runs in
 * setup while the file can be read; a quest deadline waits like time schedule, since both
 * schedule what the world will do.
 */
export function setupGate(
  command: string,
  world: GateWorld,
  data: Readonly<Record<string, unknown>> = {},
): Refusal | null {
  if (world.phase !== "setup") return null;
  if (eventSpecOf({ command, data })?.gate === "build") return null;
  const sz = readSessionZero(world.sessionZeroText, "setup");
  if ("_tag" in sz) return sz;
  if (isCreation(command, data, world.party)) return null;
  const next = nextQuestion(sz);
  const missing =
    world.sessionZeroText === null
      ? ` ${SESSION_ZERO_PATH} is missing, so its answers start again.`
      : "";
  return refuse(
    "SETUP_PENDING",
    `Session zero is not finished, so play waits.${missing} ${next ? `Next question: ${questionLine(next)}.` : "Every question is answered: finish it with bardo setup done."}`,
    "Run bardo setup, ask the player that one question, record the answer with bardo setup answer, and finish with bardo setup done.",
  );
}

export interface SetupAnswerOutput {
  readonly questionId: string;
  readonly questionText: string;
  readonly answerState: Answer["state"];
  readonly answerText: string | null;
  readonly nextQuestion: {
    readonly questionId: string;
    readonly questionText: string;
  } | null;
  readonly status: SessionZero["status"];
  /** The limits answer, as it joined the list. */
  readonly limitAdded?: Limit;
  /** The line the earlier limits answer had put in the list, which this one replaced or took out. */
  readonly limitReplaced?: Limit;
}

const nextOf = (sz: SessionZero) => {
  const n = nextQuestion(sz);
  return n ? { questionId: n.id, questionText: n.title } : null;
};

/** The question whose answer joins the limits list. */
export const LIMITS_QUESTION = "limits";

/** The question whose answer may say how many people play (`--players`). */
export const PARTY_QUESTION = "party";

export function decideSetupAnswer(
  input: {
    readonly id: string;
    readonly answer: string | null;
    readonly youDecide: boolean;
    /** How many people play, said with the party answer: more than one switches the players module on. */
    readonly players?: number | null;
  },
  sz: SessionZero,
  config: CampaignConfig | null = null,
  /** The limits as they stand, for the limits answer to join (a refusal: the file is unreadable). */
  limits: Limits | Refusal | null = null,
): Plan<SetupAnswerOutput> | Noop<SetupAnswerOutput> | Refusal {
  const players = input.players ?? null;
  if (players !== null && input.id !== PARTY_QUESTION)
    return refuse(
      "USAGE",
      `--players goes with the ${PARTY_QUESTION} answer: how many people play.`,
    );
  if (
    players !== null &&
    (!Number.isSafeInteger(players) || players < 1 || players > 12)
  )
    return refuse("USAGE", "--players is how many people play: 1 to 12.");
  // more than one person plays: the players module comes on with the answer (ADR 0004)
  const seated =
    players !== null &&
    players > 1 &&
    config !== null &&
    !isModuleOn(config, PLAYERS)
      ? withModules(config, [...modulesOn(config), PLAYERS])
      : null;
  if (input.youDecide === (input.answer !== null))
    return refuse(
      "USAGE",
      "Give the player's answer in quotes, or --you-decide when they left it to the GM, not both.",
    );
  if (input.id === MODULES_QUESTION)
    return refuse(
      "USAGE",
      `The modules answer names modules: bardo setup answer ${MODULES_QUESTION} <ids...|none>.`,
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
    questionId: q.id,
    questionText: q.title,
    answerState: answer.state,
    answerText: text,
    nextQuestion: nextOf(after),
    status: sz.status,
  };
  if (q.state === answer.state && q.text === answer.text && seated === null)
    return { noop: true, output };
  // the limits answer joins the list, which every view shows first
  const joined =
    q.id === LIMITS_QUESTION && limits !== null && !isRefusal(limits)
      ? limitsWithAnswer(limits, answer, q.state === "open" ? null : q)
      : null;
  // a full list refuses the answer whole: it is never recorded without showing where limits go
  if (joined?.full)
    return refuse(
      "TOO_LARGE",
      `The list holds ${MAX_LIMITS} limits, so the answer cannot join it.`,
      "Remove one with the player (bardo limits remove <id>), then record the answer again.",
    );
  const warnings: Warning[] =
    q.id === LIMITS_QUESTION && limits !== null && isRefusal(limits)
      ? [
          {
            code: "LIMITS_UNREADABLE",
            message: `${LIMITS_PATH} cannot be read, so the answer is not in the list: run bardo check, fix the file as it says, then bardo setup answer limits again.`,
          },
        ]
      : [];
  const limitAdded = joined?.added ?? null;
  const limitReplaced = joined?.replaced ?? null;
  const listChanged = limitAdded !== null || limitReplaced !== null;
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
      ...(players === null ? {} : { players }),
      ...(seated === null ? {} : { modules: modulesOn(seated) }),
      ...(limitAdded === null ? {} : { limit: limitAdded }),
      ...(limitReplaced === null ? {} : { limitReplaced }),
    },
    changes: [
      { path: SESSION_ZERO_PATH, content: serializeSessionZero(after) },
      ...(seated === null
        ? []
        : [{ path: "bardo.json", content: serializeConfig(seated) }]),
      ...(!listChanged || joined === null
        ? []
        : [{ path: LIMITS_PATH, content: serializeLimits(joined.list) }]),
    ],
    warnings,
    output: {
      ...output,
      ...(limitAdded === null ? {} : { limitAdded }),
      ...(limitReplaced === null ? {} : { limitReplaced }),
    },
  });
}

/** The question whose answer switches modules on and off. */
export const MODULES_QUESTION = "modules";

export interface ModulesAnswerOutput extends SetupAnswerOutput {
  readonly moduleList: readonly ModuleLine[];
  /** The starter tables a module switched on brought into tables/. */
  readonly tablesCopied: readonly string[];
}

/**
 * `bardo setup answer modules <ids...|none>`: records the answer and, in the same event, switches
 * those modules on and every other one off. With --you-decide the answer is the GM's choice, and
 * still names the modules: the agent picks them and tells the player.
 */
export function decideModulesAnswer(
  input: {
    readonly ids: readonly string[];
    readonly youDecide: boolean;
    /** Write AGENTS.md again over hand edits, keeping a copy (EventSpec.guide "switch"). */
    readonly force?: boolean;
  },
  sz: SessionZero,
  config: CampaignConfig,
  world: SwitchWorld,
): Plan<ModulesAnswerOutput> | Noop<ModulesAnswerOutput> | Refusal {
  const ids = [...new Set(input.ids.map((s) => s.trim().toLowerCase()))];
  const none = ids.length === 1 && ids[0] === "none";
  if (ids.length === 0 || (ids.includes("none") && !none))
    return refuse(
      "USAGE",
      `Name the modules the game needs (${MODULE_IDS.join(", ")}), or none for the core alone${input.youDecide ? "; with --you-decide you still name the ones you chose" : ""}.`,
      "bardo setup lists each module with what it is good for.",
    );
  const chosen = none ? [] : ids;
  const bad = checkModuleIds(chosen);
  if (bad) return bad;
  const q = answerOf(sz, MODULES_QUESTION);
  if (q === null)
    return refuse(
      "UNKNOWN_QUESTION",
      `Session zero has no question “${MODULES_QUESTION}”.`,
    );
  const ordered = MODULE_IDS.filter((id) => chosen.includes(id));
  const text = ordered.length ? ordered.join(", ") : "none";
  const answer: Answer = {
    ...q,
    state: input.youDecide ? "you-decide" : "answered",
    text,
  };
  const after: SessionZero = {
    ...sz,
    answers: sz.answers.map((a) => (a.id === q.id ? answer : a)),
  };
  const next = withModules(config, ordered);
  const midFight = refuseMidFight(config, next, world.fighting);
  if (midFight) return midFight;
  const copies = switchedOnFiles(config, next, world.tables);
  const configChanges =
    serializeConfig(next) === serializeConfig(config)
      ? []
      : [{ path: "bardo.json", content: serializeConfig(next) }, ...copies];
  const output: ModulesAnswerOutput = {
    questionId: q.id,
    questionText: q.title,
    answerState: answer.state,
    answerText: text,
    nextQuestion: nextOf(after),
    status: sz.status,
    moduleList: moduleLines(next),
    tablesCopied: copiedTables(copies),
  };
  if (
    q.state === answer.state &&
    q.text === answer.text &&
    configChanges.length === 0
  )
    return { noop: true, output };
  return plan({
    command: "setup",
    summary: input.youDecide
      ? `Session zero: the player left “${q.title}” to the GM, who chose: ${text}`
      : `Session zero: ${q.title}: ${text}`,
    data: {
      action: "answer",
      question: q.id,
      state: answer.state,
      replaced: q.state !== "open",
      modules: ordered,
      ...(input.force ? { force: true } : {}),
    },
    changes: [
      { path: SESSION_ZERO_PATH, content: serializeSessionZero(after) },
      ...configChanges,
    ],
    ...(() => {
      const kept = ratesKept(config, next, world);
      return kept === null ? {} : { state: kept };
    })(),
    output,
  });
}

export interface SetupAskOutput {
  readonly questionId: string;
  readonly questionText: string;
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
    output: { questionId: id, questionText: title, status: after.status },
  });
}

export interface SetupDoneOutput {
  readonly status: "done";
  readonly answeredCount: number;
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
    answeredCount: sz.answers.length,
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
/**
 * What `bardo setup` shows: where session zero stands and the next question with its help. Its
 * keys are compounds (questionText, ifYouDecide), so none is a word a secret value may hold.
 */
export function setupView(
  sz: SessionZero,
  all: boolean,
  recorded = true,
  mainQuest = false,
  modules: readonly ModuleLine[] = [],
  /** What the characters question adds when the campaign has a creation rule. */
  creationHint: string | null = null,
) {
  const next = nextQuestion(sz);
  const help = next ? builtInQuestion(next.id) : undefined;
  const limits = answerOf(sz, "limits");
  return {
    status: sz.status,
    onRecord: recorded,
    mainQuest,
    answeredCount: sz.answers.filter((a) => a.state !== "open").length,
    questionCount: sz.answers.length,
    nextQuestion: next
      ? {
          questionId: next.id,
          questionText: next.title,
          ...(help
            ? { whyAsk: help.why, askAs: help.ask, ifYouDecide: help.youDecide }
            : {
                whyAsk: null,
                askAs: next.title,
                ifYouDecide:
                  "The GM decides and tells the player what they chose.",
              }),
          ...(next.id === MODULES_QUESTION ? { moduleChoices: modules } : {}),
          ...(next.id === "characters" && creationHint !== null
            ? { creationHint }
            : {}),
        }
      : null,
    limitsText: limitsOf(limits),
    ...(all
      ? {
          everyQuestion: sz.answers.map((a) => ({
            questionId: a.id,
            questionText: a.title,
            answerState: a.state,
            answerText: a.text,
            gmOwn: a.own,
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

/**
 * What check says about session zero, from the phase the log gives and the file: a pending
 * setup (warning); a file missing while setup is pending, or one whose status the log does not
 * bear out (errors: someone edited it, and editing it never finishes session zero).
 */
export function sessionZeroIssues(
  phase: SetupPhase,
  text: string | null,
  hasMainQuest: boolean,
): {
  readonly errors: readonly { code: string; message: string; path: string }[];
  readonly warnings: readonly { code: string; message: string; path: string }[];
} {
  const path = SESSION_ZERO_PATH;
  if (phase === "legacy") return { errors: [], warnings: [] };
  const parsed = text === null ? null : parseSessionZero(text);
  const errors: { code: string; message: string; path: string }[] = [];
  const warnings: { code: string; message: string; path: string }[] = [];
  if (phase === "setup" && text === null)
    errors.push({
      code: "SESSION_ZERO_MISSING",
      message:
        "Session zero is not finished, but its file is gone: play stays waiting. Answer the questions again with bardo setup answer, which writes the file anew.",
      path,
    });
  if (
    parsed?.ok &&
    parsed.value.status !== (phase === "setup" ? "setup" : "done")
  )
    errors.push({
      code: "SESSION_ZERO_MISMATCH",
      message:
        phase === "setup"
          ? "The file says session zero is done, but no bardo setup done stands in the log: play stays waiting until bardo setup done."
          : "The file says session zero is in setup, but bardo setup done stands in the log.",
      path,
    });
  if (phase === "setup" && (parsed === null || parsed.ok)) {
    const sz = readSessionZero(text, phase);
    const next = "_tag" in sz ? null : nextQuestion(sz);
    warnings.push({
      code: "SETUP_PENDING",
      message: next
        ? "Session zero is not finished, so play waits: run bardo setup and ask the player its next question."
        : hasMainQuest
          ? "Session zero is not finished, so play waits: every question has an answer and a main quest is open, so run bardo setup done."
          : "Session zero is not finished, so play waits: every question has an answer, so add the main quest and run bardo setup done.",
      path,
    });
  }
  return { errors, warnings };
}

/** The key of `.bardo/state.json` that mirrors the setup phase the log gives. */
export const SETUP_STATE_KEY = "setup";

/** The phase state.json mirrors, or null when it holds none (a state written before the mirror). */
export function mirroredPhase(
  state: Readonly<Record<string, unknown>>,
): SetupPhase | null {
  const v = state[SETUP_STATE_KEY];
  return v === "legacy" || v === "setup" || v === "done" ? v : null;
}

/**
 * The phase after one more event, carried from the state's mirror rather than re-read from the
 * log, so an edit to the log never moves the mirror: init starts setup (or not), a setup done
 * ends it, an undo of a setup done starts it again, and anything else keeps the phase.
 */
export function nextMirror(
  mirror: SetupPhase | null,
  logPhase: SetupPhase,
  event: {
    readonly command: string;
    readonly data: Readonly<Record<string, unknown>>;
    readonly undoes: number | null;
  },
  events: readonly EventLine[],
): SetupPhase {
  const base = mirror ?? logPhase;
  if (event.command === "init")
    return event.data.setup === true ? "setup" : "legacy";
  if (event.command === "setup" && event.data.action === "done") return "done";
  if (event.command === "undo" && event.undoes !== null) {
    const target = events.find((e) => e.seq === event.undoes);
    if (target?.command === "setup" && target.data.action === "done")
      return "setup";
  }
  return base;
}

/** The phase the gate uses: the log's, unless the state's mirror disagrees, which keeps setup (fail closed). */
export const gatePhase = (
  logPhase: SetupPhase,
  mirror: SetupPhase | null,
): SetupPhase => (mirror === null || mirror === logPhase ? logPhase : "setup");

/** check's errors when Bardo's own records disagree: the mirror against the log, the state ahead of the log. */
export function setupRecordIssues(
  logPhase: SetupPhase,
  mirror: SetupPhase | null,
  revision: number,
  lastSeq: number,
): { code: string; message: string; path: string }[] {
  const out: { code: string; message: string; path: string }[] = [];
  if (mirror !== null && mirror !== logPhase)
    out.push({
      code: "SETUP_STATE_MISMATCH",
      message: `.bardo/state.json says session zero is ${mirror}, but the event log says ${logPhase}: one of them was edited by hand. Play waits until they agree; restore the event log from a backup.`,
      path: ".bardo/state.json",
    });
  if (revision > lastSeq)
    out.push({
      code: "LOG_BEHIND_STATE",
      message: `.bardo/state.json is at event ${revision}, but the event log ends at ${lastSeq}: events are missing from .bardo/events.jsonl. Restore it from a backup.`,
      path: ".bardo/events.jsonl",
    });
  return out;
}
