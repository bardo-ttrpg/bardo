import type { CampaignConfig } from "../campaign/config.ts";
import { isRefusal, madeIdTaken, type Refusal, refuse } from "../errors.ts";
import type { Claim } from "../knowledge/knowledge.ts";
import type { EngineState } from "../state.ts";
import {
  type Clue,
  MAX_CLUES,
  MAX_QUEST_TEXT,
  MAX_QUESTS,
  MAX_STEPS,
  nextStep,
  openMainQuest,
  QUEST_KINDS,
  QUESTS_PATH,
  type Quest,
  type QuestKind,
  type QuestStatus,
  questId,
  serializeQuests,
  validQuestText,
} from "../story/quests.ts";
import type { StoryClue } from "../story/threads.ts";
import { type CalendarDef, minutesPerDay } from "../time/calendar.ts";
import { type ClockView, clockView } from "../time/clock.ts";
import { formatDuration } from "../time/duration.ts";
import { type Lens, redactStrings, type Shown } from "../views/lens.ts";
import type { CommitContext, Entity } from "../world.ts";
import { engineOf, type Plan, plan } from "./plan.ts";
import { decideSchedule } from "./time.ts";

/** What every quest event stores: enough for history to tell who may see it, never its text. */
const eventData = (
  q: Quest,
  action: string,
  extra: Record<string, unknown> = {},
) => ({
  action,
  quest: q.id,
  kind: q.kind,
  secret: q.kind === "secret",
  owner: q.owner,
  ...extra,
});

/** What a changing quest command answers: for a secret quest, only its id and what changed. */
export interface QuestChangeOutput {
  readonly questId: string;
  readonly kind: QuestKind;
  readonly action: string;
  readonly status: QuestStatus;
  readonly questTitle?: string;
  readonly text?: string;
  readonly stepNo?: number;
  readonly nextStep?: string | null;
  readonly questDeadline?: string;
}

const changed = (
  q: Quest,
  action: string,
  more: Omit<QuestChangeOutput, "questId" | "kind" | "action" | "status"> = {},
): QuestChangeOutput =>
  q.kind === "secret"
    ? {
        questId: q.id,
        kind: q.kind,
        action,
        status: q.status,
        ...(more.stepNo === undefined ? {} : { stepNo: more.stepNo }),
        ...(more.questDeadline === undefined
          ? {}
          : { questDeadline: more.questDeadline }),
      }
    : {
        questId: q.id,
        kind: q.kind,
        action,
        status: q.status,
        questTitle: q.title,
        nextStep: nextStep(q)?.text ?? null,
        ...more,
      };

const textRefusal = (what: string) =>
  refuse(
    "BAD_TEXT",
    `${what} must be one line of up to ${MAX_QUEST_TEXT} characters, without control characters or HTML comment markers, not starting with #.`,
  );

const unknownQuest = (id: string) =>
  refuse(
    "UNKNOWN_QUEST",
    `No quest has the id “${id}”.`,
    "bardo quest list shows the quests.",
  );

const write = (quests: readonly Quest[]) => ({
  path: QUESTS_PATH,
  content: serializeQuests(quests),
});

const replace = (quests: readonly Quest[], q: Quest) =>
  quests.map((x) => (x.id === q.id ? q : x));

const findOpen = (quests: readonly Quest[], id: string): Quest | Refusal => {
  const q = quests.find((x) => x.id === id);
  if (!q) return unknownQuest(id);
  if (q.status !== "open")
    return refuse(
      "QUEST_CLOSED",
      `Quest ${id} is closed (${q.status}).`,
      "A closed quest stays as it ended: add a new quest for what comes next.",
    );
  return q;
};

const moved = (q: Quest, ctx: CommitContext): Quest => ({
  ...q,
  moved: ctx.seq,
  movedAt: engineOf(ctx).clock,
});

export interface QuestAddInput {
  readonly title: string;
  readonly kind: string;
  readonly goal: string | null;
  readonly stakes: string | null;
  readonly giver: string | null;
  readonly owner: string | null;
  readonly steps: readonly string[];
}

export function decideQuestAdd(
  input: QuestAddInput,
  world: {
    readonly quests: readonly Quest[];
    readonly entities: ReadonlyMap<string, Entity>;
  },
  ctx: CommitContext,
): Plan<QuestChangeOutput> | Refusal {
  const kind = QUEST_KINDS.find((k) => k === input.kind);
  if (!kind) return refuse("USAGE", `--kind takes ${QUEST_KINDS.join(", ")}.`);
  if (!validQuestText(input.title)) return textRefusal("A quest's title");
  if (input.goal === null)
    return refuse(
      "USAGE",
      'A quest needs --goal "<what the story drives toward>".',
    );
  if (!validQuestText(input.goal)) return textRefusal("--goal");
  if (input.stakes !== null && !validQuestText(input.stakes))
    return textRefusal("--stakes");
  for (const s of input.steps)
    if (!validQuestText(s)) return textRefusal("A step");
  if (input.steps.length > MAX_STEPS)
    return refuse("TOO_LARGE", `A quest has at most ${MAX_STEPS} steps.`);
  if (world.quests.length >= MAX_QUESTS)
    return refuse(
      "TOO_LARGE",
      `A campaign keeps at most ${MAX_QUESTS} quests.`,
    );
  if (input.giver !== null && !world.entities.has(input.giver))
    return refuse("UNKNOWN_ENTITY", `Nothing has the id “${input.giver}”.`);
  if ((kind === "personal") !== (input.owner !== null))
    return refuse(
      "USAGE",
      "A personal quest needs --owner <character>; only a personal quest takes one.",
    );
  if (input.owner !== null) {
    const o = world.entities.get(input.owner);
    if (!o)
      return refuse(
        "UNKNOWN_ENTITY",
        `No character has the id “${input.owner}”.`,
      );
    if (o.header.kind !== "character")
      return refuse(
        "NOT_A_CHARACTER",
        `“${input.owner}” is not a player character.`,
      );
  }
  const main = openMainQuest(world.quests);
  if (kind === "main" && main)
    return refuse(
      "MAIN_QUEST_EXISTS",
      `Quest ${main.id} is the open main quest; there is one at a time.`,
      "Close it first (bardo quest close <id> --done|--failed|--abandoned), or add this one as a side quest.",
    );
  const id = questId(ctx.seq);
  if (world.quests.some((x) => x.id === id)) return madeIdTaken(id);
  const q: Quest = {
    id,
    title: input.title,
    kind,
    status: "open",
    goal: input.goal,
    stakes: input.stakes,
    giver: input.giver,
    owner: input.owner,
    steps: input.steps.map((text) => ({ text, done: false })),
    outcome: null,
    clues: [],
    deadline: null,
    made: ctx.seq,
    moved: ctx.seq,
    movedAt: engineOf(ctx).clock,
  };
  return plan({
    command: "quest",
    summary: `New ${kind} quest ${q.id}: ${q.title} (goal: ${q.goal})`,
    data: eventData(q, "add"),
    changes: [write([...world.quests, q])],
    output: changed(q, "add", { text: q.goal }),
  });
}

export function decideQuestStep(
  input: {
    readonly id: string;
    readonly text: string | null;
    readonly done: number | null;
  },
  quests: readonly Quest[],
  ctx: CommitContext,
): Plan<QuestChangeOutput> | Refusal {
  if ((input.text === null) === (input.done === null))
    return refuse(
      "USAGE",
      'Add a step with "<text>", or mark one with --done <n>, not both.',
    );
  const found = findOpen(quests, input.id);
  if (isRefusal(found)) return found;
  let q: Quest;
  let n: number;
  if (input.text !== null) {
    if (!validQuestText(input.text)) return textRefusal("A step");
    if (found.steps.length >= MAX_STEPS)
      return refuse("TOO_LARGE", `A quest has at most ${MAX_STEPS} steps.`);
    q = {
      ...found,
      steps: [...found.steps, { text: input.text, done: false }],
    };
    n = q.steps.length;
  } else {
    n = input.done ?? 0;
    const step = found.steps[n - 1];
    if (!Number.isSafeInteger(n) || n < 1 || step === undefined)
      return refuse(
        "UNKNOWN_STEP",
        `Quest ${found.id} has no step ${n}.`,
        "bardo quest show <id> numbers its steps.",
      );
    if (step.done)
      return refuse(
        "UNKNOWN_STEP",
        `Step ${n} of quest ${found.id} is already done.`,
      );
    q = {
      ...found,
      steps: found.steps.map((s, i) =>
        i === n - 1 ? { ...s, done: true } : s,
      ),
    };
  }
  q = moved(q, ctx);
  const text = q.steps[n - 1]?.text ?? "";
  return plan({
    command: "quest",
    summary:
      input.text !== null
        ? `Quest ${q.id}: new step ${n}: ${text}`
        : `Quest ${q.id}: step ${n} done: ${text}`,
    data: eventData(q, input.text !== null ? "step" : "done-step", { step: n }),
    changes: [write(replace(quests, q))],
    output: changed(q, input.text !== null ? "step" : "done-step", {
      stepNo: n,
      text,
    }),
  });
}

export function decideQuestClue(
  input: { readonly id: string; readonly clue: string; readonly gm: boolean },
  quests: readonly Quest[],
  /** The claims a party character holds, by id: a clue naming one is tied to that claim. */
  partyClaims: ReadonlySet<string>,
  ctx: CommitContext,
): Plan<QuestChangeOutput> | Refusal {
  const found = findOpen(quests, input.id);
  if (isRefusal(found)) return found;
  if (!validQuestText(input.clue)) return textRefusal("A clue");
  if (found.clues.length >= MAX_CLUES)
    return refuse("TOO_LARGE", `A quest has at most ${MAX_CLUES} clues.`);
  const clue: Clue =
    partyClaims.has(input.clue) && !input.gm
      ? { kind: "claim", claim: input.clue }
      : { kind: "text", text: input.clue, gm: input.gm };
  // a GM-only clue moves the quest in no file a player view reads its stall from
  const withClue = { ...found, clues: [...found.clues, clue] };
  const q = input.gm ? withClue : moved(withClue, ctx);
  return plan({
    command: "quest",
    summary: `Quest ${q.id}: clue${clue.kind === "claim" ? ` (claim ${clue.claim})` : input.gm ? " (GM only)" : `: ${input.clue}`}`,
    data: eventData(q, "clue", { gm: input.gm, claim: clue.kind === "claim" }),
    changes: [write(replace(quests, q))],
    output: changed(
      q,
      "clue",
      input.gm || q.kind === "secret" ? {} : { text: input.clue },
    ),
  });
}

/**
 * A deadline: a consequence scheduled on the world clock that fires whether or not the party
 * arrives. A secret quest's deadline is GM-only, so its text never reaches a player view. A new
 * deadline replaces the quest's pending one.
 */
export function decideQuestDeadline(
  input: {
    readonly id: string;
    readonly text: string;
    readonly in: string;
    readonly at: string | null;
  },
  world: {
    readonly quests: readonly Quest[];
    readonly entities: ReadonlyMap<string, Entity>;
    readonly calendar: CalendarDef | null;
  },
  ctx: CommitContext,
): Plan<QuestChangeOutput> | Refusal {
  const found = findOpen(world.quests, input.id);
  if (isRefusal(found)) return found;
  const engine = engineOf(ctx);
  const without: EngineState = {
    ...engine,
    schedule: {
      ...engine.schedule,
      pending: engine.schedule.pending.filter((c) => c.id !== found.deadline),
    },
  };
  const scheduled = decideSchedule(
    {
      text: input.text,
      in: input.in,
      at: input.at,
      gm: found.kind === "secret",
    },
    world,
    { ...ctx, state: without },
  );
  if (isRefusal(scheduled)) return scheduled;
  const id = scheduled.output.id;
  const q = moved({ ...found, deadline: id }, ctx);
  return plan({
    command: "quest",
    summary: `Quest ${q.id}: deadline ${id} for ${scheduled.output.due.text}${q.kind === "secret" ? "" : `: ${input.text}`}`,
    data: eventData(q, "deadline", {
      consequence: id,
      due: scheduled.output.due.minute,
      replaced: found.deadline,
    }),
    changes: [write(replace(world.quests, q))],
    ...(scheduled.state ? { state: scheduled.state } : {}),
    output: changed(q, "deadline", {
      questDeadline: id,
      ...(q.kind === "secret"
        ? {}
        : { text: `${scheduled.output.in}: ${input.text}` }),
    }),
  });
}

/**
 * Closes a quest with its outcome. Its pending deadline is cancelled in the same event: the
 * quest is over, so what it was racing against no longer fires (undo restores both).
 */
export function decideQuestClose(
  input: {
    readonly id: string;
    readonly status: string;
    readonly outcome: string | null;
  },
  quests: readonly Quest[],
  ctx: CommitContext,
): Plan<QuestChangeOutput> | Refusal {
  const status = (["done", "failed", "abandoned"] as const).find(
    (s) => s === input.status,
  );
  if (!status)
    return refuse(
      "USAGE",
      "Close a quest with exactly one of --done, --failed or --abandoned.",
    );
  const found = findOpen(quests, input.id);
  if (isRefusal(found)) return found;
  if (input.outcome === null)
    return refuse(
      "USAGE",
      'Say how it ended: bardo quest close <id> --done "<outcome>".',
    );
  if (!validQuestText(input.outcome)) return textRefusal("The outcome");
  const engine = engineOf(ctx);
  const pending = engine.schedule.pending.find((c) => c.id === found.deadline);
  const q: Quest = {
    ...found,
    status,
    outcome: input.outcome,
    ...(pending ? { deadline: null } : {}),
  };
  return plan({
    command: "quest",
    summary: `Quest ${q.id} ${questStatusLabel(status)}: ${input.outcome}${pending ? ` (deadline ${pending.id} cancelled)` : ""}`,
    data: eventData(q, "close", {
      status,
      ...(pending ? { cancelled: pending.id } : {}),
    }),
    changes: [write(replace(quests, q))],
    ...(pending
      ? {
          state: {
            ...engine,
            schedule: {
              ...engine.schedule,
              pending: engine.schedule.pending.filter(
                (c) => c.id !== pending.id,
              ),
            },
          },
        }
      : {}),
    output: changed(q, "close", {
      text: input.outcome,
      ...(pending ? { questDeadline: pending.id } : {}),
    }),
  });
}

/** Whether `lens` may see quest `q`: GM all; main and side every player view; personal its owner; secret those who learned of it. */
export function questVisible(
  q: Quest,
  lens: Lens,
  claims: readonly Claim[],
): boolean {
  if (lens.kind === "gm") return true;
  if (q.kind === "main" || q.kind === "side") return true;
  if (q.kind === "personal")
    return q.owner !== null && lens.viewers.includes(q.owner);
  return learnedQuest(claims, lens.viewers, q.id);
}

/** Whether one of `viewers` holds a live claim that they learned of quest `id`. */
export const learnedQuest = (
  claims: readonly Claim[],
  viewers: readonly string[],
  id: string,
) =>
  claims.some(
    (c) =>
      viewers.includes(c.holder) &&
      c.about.kind === "quest" &&
      c.about.id === id &&
      c.aware &&
      c.state !== "forgotten" &&
      !c.gmOnly,
  );

/**
 * One quest as a view sees it. Its keys are compounds (questGoal, nextStep), not plain words,
 * so none of them is a word a secret value may hold (PROTOCOL_WORDS).
 */
export interface QuestView {
  readonly id: string;
  readonly questTitle: string;
  readonly kind: QuestKind;
  readonly status: QuestStatus;
  readonly questGoal: string;
  readonly questStakes: string | null;
  readonly givenBy: Shown | null;
  readonly ownedBy: Shown | null;
  readonly questSteps: readonly {
    readonly stepNo: number;
    readonly text: string;
    readonly isDone: boolean;
  }[];
  readonly nextStep: string | null;
  readonly questOutcome: string | null;
  readonly questClues: readonly string[];
  readonly questDeadline: {
    readonly id: string;
    readonly due: ClockView;
    readonly in: string;
    readonly text: string;
  } | null;
}

export interface QuestWorld {
  readonly claims: readonly Claim[];
  readonly engine: EngineState;
  readonly calendar: CalendarDef | null;
  /** The campaign's clues (story/clues/): those that point to a quest are its clues too. */
  readonly clues?: readonly StoryClue[];
}

/**
 * The clue lines a quest view adds to the quest file's own: the clues that point to the quest,
 * for the GM all of them, for a player view those one of its viewers found whose link is not
 * the GM's alone.
 */
export function questClueLines(
  questId: string,
  lens: Lens,
  clues: readonly StoryClue[],
): string[] {
  const gm = lens.kind === "gm";
  return clues
    .filter((c) => c.points?.kind === "quest" && c.points.id === questId)
    .flatMap((c) =>
      gm
        ? [
            `${c.text} (${c.id}${c.gm ? ", GM only" : ""}${c.found.length ? `, found by ${c.found.map((f) => f.who).join(", ")}` : ", not found"})`,
          ]
        : !c.gm && c.found.some((f) => lens.viewers.includes(f.who))
          ? [c.text]
          : [],
    );
}

/** One quest as `lens` sees it; null when the view may not see it at all. */
export function questView(
  q: Quest,
  lens: Lens,
  world: QuestWorld,
): QuestView | null {
  if (!questVisible(q, lens, world.claims)) return null;
  const gm = lens.kind === "gm";
  const held = (claim: string) =>
    world.claims.find(
      (c) =>
        c.id === claim &&
        (gm || lens.viewers.includes(c.holder)) &&
        c.state !== "forgotten" &&
        (gm || !c.gmOnly),
    );
  const clues = q.clues.flatMap((c) => {
    if (c.kind === "text")
      return gm || !c.gm ? [c.gm ? `${c.text} (GM only)` : c.text] : [];
    const claim = held(c.claim);
    return claim?.asserts ? [claim.asserts] : gm ? [`claim ${c.claim}`] : [];
  });
  const pending = world.engine.schedule.pending.find(
    (c) => c.id === q.deadline,
  );
  const deadline =
    pending && (gm || !pending.gm)
      ? {
          id: pending.id,
          due: clockView(pending.due, world.calendar),
          in: formatDuration(
            Math.max(0, pending.due - world.engine.clock),
            minutesPerDay(world.calendar),
          ),
          text: pending.text,
        }
      : null;
  const view: QuestView = {
    id: q.id,
    questTitle: q.title,
    kind: q.kind,
    status: q.status,
    questGoal: q.goal,
    questStakes: q.stakes,
    givenBy: q.giver === null ? null : lens.display(q.giver),
    ownedBy: q.owner === null ? null : lens.display(q.owner),
    questSteps: q.steps.map((s, i) => ({
      stepNo: i + 1,
      text: s.text,
      isDone: s.done,
    })),
    nextStep: nextStep(q)?.text ?? null,
    questOutcome: q.outcome,
    questClues: [...clues, ...questClueLines(q.id, lens, world.clues ?? [])],
    questDeadline: deadline,
  };
  return redactStrings(lens, view);
}

/** The quests `lens` may see, open ones first (the main quest leading). */
export function questList(
  quests: readonly Quest[],
  lens: Lens,
  world: QuestWorld,
  opts: { readonly open?: boolean } = {},
): QuestView[] {
  const rank = (q: Quest) =>
    (q.status === "open" ? 0 : 10) + QUEST_KINDS.indexOf(q.kind);
  return [...quests]
    .filter((q) => !opts.open || q.status === "open")
    .sort((a, b) => rank(a) - rank(b) || a.made - b.made)
    .flatMap((q) => {
      const v = questView(q, lens, world);
      return v ? [v] : [];
    });
}

/**
 * A quest's status as player text prints it: a reserved word (PROTOCOL_WORDS), so a secret value
 * never turns it into [hidden]. "done" stays a hideable value: a done quest reads "completed".
 */
export const questStatusLabel = (s: QuestStatus): string =>
  s === "done" ? "completed" : s;

/** The quest line a scene shows: one line, with the next step. */
export const questLine = (v: QuestView) =>
  `${v.kind === "main" ? "Main quest" : `${v.kind[0]?.toUpperCase()}${v.kind.slice(1)} quest`} ${v.id}: ${v.questTitle}${v.nextStep ? ` (next: ${v.nextStep})` : " (no next step)"}${v.questDeadline ? ` [deadline in ${v.questDeadline.in}]` : ""}`;

/**
 * How many events came after event `seq` that a view `sees`: the GM's every one, a player view's
 * those it shows (rerollView), so no hidden event (a secret quest's, an add, a --gm one, an undo
 * of one) moves its count (review m10).
 */
export function seenSince<E extends { readonly seq: number }>(
  events: readonly E[],
  sees: (e: E) => boolean,
): (seq: number) => number {
  const counted = events.filter(sees);
  return (seq) => counted.filter((e) => e.seq > seq).length;
}

/** Where a stall count starts: the touching event, and the clock when it happened. */
export interface Touch {
  readonly seq: number;
  readonly at: number;
}

/** The quest actions that move a quest (those whose decision calls `moved`). */
const QUEST_MOVES = new Set(["add", "step", "done-step", "clue", "deadline"]);

/**
 * The latest event a view `sees` that touched each quest and each thread, no undo having taken it
 * back: where the view's stall count of it starts. A quest is touched by its add, steps, clues and
 * deadline; a thread by its add, close and reopen, and by a found clue that moved it. An event the
 * view does not see touches nothing there, so a --gm clue or a find no party member saw leaves the
 * party's count as it was (review m10-fixes-5 P1-1, P2-2). Null: no event the view sees touched
 * it, and the file's own start stands (a quest written before the log).
 */
export function lastTouches<
  E extends {
    readonly seq: number;
    readonly minute: number;
    readonly command: string;
    readonly data: Readonly<Record<string, unknown>>;
    readonly undoes: number | null;
  },
>(
  events: readonly E[],
  sees: (e: E) => boolean,
): {
  readonly quest: (id: string) => Touch | null;
  readonly thread: (id: string) => Touch | null;
} {
  const undone = new Set(
    events.flatMap((e) => (e.undoes === null ? [] : [e.undoes])),
  );
  const quests = new Map<string, Touch>();
  const threads = new Map<string, Touch>();
  for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
    if (e.undoes !== null || undone.has(e.seq) || !sees(e)) continue;
    const touch = { seq: e.seq, at: e.minute };
    const { action, quest, thread } = e.data;
    if (
      e.command === "quest" &&
      typeof quest === "string" &&
      typeof action === "string" &&
      QUEST_MOVES.has(action)
    )
      quests.set(quest, touch);
    if (
      (e.command === "thread" || e.command === "clue") &&
      typeof thread === "string"
    )
      threads.set(thread, touch);
  }
  return {
    quest: (id) => quests.get(id) ?? null,
    thread: (id) => threads.get(id) ?? null,
  };
}

/** Events or in-game days without progress after which check calls an open quest stalled. */
export const STALL_EVENTS = 40;
export const STALL_DAYS = 7;

export interface QuestIssue {
  readonly code: string;
  readonly message: string;
  readonly path: string;
  /** A secret quest's: shown in the GM view of check alone. */
  readonly secret: boolean;
}

/**
 * What check warns about the story: no open main quest in a set-up campaign; an open quest with
 * no step left to take; one that has not moved for STALL_EVENTS events or STALL_DAYS in-game
 * days; a deadline due within the next in-game day, or one that is no longer pending.
 */
export function questIssues(
  quests: readonly Quest[],
  world: {
    readonly setUp: boolean;
    /** How many events the view shows came after event `seq` (seenSince). */
    readonly eventsSince: (seq: number) => number;
    /** The latest event the view shows that touched a quest (lastTouches); the file's start when absent or null. */
    readonly touched?: (id: string) => Touch | null;
    readonly engine: EngineState;
    readonly calendar: CalendarDef | null;
    readonly config: CampaignConfig;
    readonly entities: ReadonlyMap<string, Entity>;
  },
): QuestIssue[] {
  const out: QuestIssue[] = [];
  const issue = (q: Quest | null, code: string, message: string) =>
    out.push({
      code,
      message,
      path: QUESTS_PATH,
      secret: q?.kind === "secret",
    });
  const day = minutesPerDay(world.calendar);
  const mains = quests.filter((q) => q.kind === "main" && q.status === "open");
  if (world.setUp && mains.length === 0)
    issue(
      null,
      "NO_MAIN_QUEST",
      'No main quest is open: the story has no purpose to drive toward. Agree one with the player and add it (bardo quest add "<title>" --kind main --goal "<goal>").',
    );
  if (mains.length > 1)
    issue(
      null,
      "MAIN_QUEST_EXISTS",
      `${mains.length} main quests are open; keep one.`,
    );
  for (const q of quests) {
    if (q.giver !== null && !world.entities.has(q.giver))
      issue(
        q,
        "UNKNOWN_REFERENCE",
        `Quest ${q.id}'s giver ${q.giver} does not exist.`,
      );
    if (
      q.owner !== null &&
      world.entities.get(q.owner)?.header.kind !== "character"
    )
      issue(
        q,
        "UNKNOWN_REFERENCE",
        `Quest ${q.id}'s owner ${q.owner} is not a character.`,
      );
    if (q.status !== "open") continue;
    if (nextStep(q) === null)
      issue(
        q,
        "QUEST_NO_NEXT_STEP",
        `Quest ${q.id} is open but has no step left to take: add the next step (bardo quest step ${q.id} "<step>") or close it with its outcome.`,
      );
    const start = world.touched?.(q.id) ?? { seq: q.moved, at: q.movedAt };
    const events = world.eventsSince(start.seq);
    const days = Math.floor((world.engine.clock - start.at) / day);
    if (events >= STALL_EVENTS || days >= STALL_DAYS)
      issue(
        q,
        "QUEST_STALLED",
        `Quest ${q.id} has not moved for ${events} events and ${days} in-game day(s): move it forward, reveal something about it, or close it with its outcome.`,
      );
    if (q.deadline !== null) {
      const c = world.engine.schedule.pending.find((p) => p.id === q.deadline);
      if (!c)
        issue(
          q,
          "QUEST_DEADLINE_PASSED",
          `Quest ${q.id}'s deadline ${q.deadline} has fired or was cancelled, and the quest is still open: close it or set a new deadline.`,
        );
      else if (c.due - world.engine.clock <= day)
        issue(
          q,
          "QUEST_DEADLINE_NEAR",
          `Quest ${q.id}'s deadline ${c.id} fires in ${formatDuration(Math.max(0, c.due - world.engine.clock), day)} (${clockView(c.due, world.calendar).text}).`,
        );
    }
  }
  return out;
}
