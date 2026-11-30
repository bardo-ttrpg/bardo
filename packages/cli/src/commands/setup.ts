import {
  decideModulesAnswer,
  decideSetupAnswer,
  decideSetupAsk,
  decideSetupDone,
  isRefusal,
  LIMITS_QUESTION,
  limitText,
  MODULES_QUESTION,
  moduleLines,
  readSessionZero,
  SESSION_ZERO_PATH,
  type SetupView,
  setupView,
} from "@bardo/core";
import { Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { bardoError, fromRefusal } from "../errors.ts";
import { erased, type Success } from "../output.ts";
import type { Store } from "../store.ts";
import { creationHintOf, creationRuleIds } from "./growth.ts";
import {
  guideForce,
  guideKeptBy,
  guideKeptLine,
  moduleLinesText,
  tablesCopiedLine,
} from "./module.ts";
import { hasOpenMainQuest } from "./quest.ts";
import { limitsRead, limitsShown } from "./safety.ts";
import { open, run } from "./shared.ts";
import { tableFiles } from "./table.ts";
import { economySwitch } from "./worldLines.ts";

/** Session zero as the commands see it: its status from the log, its answers from the file (read for the stale check). */
const sessionZero = (store: Store) =>
  Effect.gen(function* () {
    yield* store.read(SESSION_ZERO_PATH);
    const { phase, sessionZeroText } = yield* store.setupWorld;
    const sz = readSessionZero(sessionZeroText, phase);
    if (isRefusal(sz)) return yield* fromRefusal(sz);
    return { sz, phase };
  });

const stateLabel = {
  open: "open",
  answered: "answered",
  "you-decide": "you decide",
};

const finishLine = (main: boolean) =>
  main
    ? "Every question has an answer and the main quest is open: run bardo setup done."
    : 'Every question has an answer. Make the main quest from the length-and-goal answer (bardo quest add "<title>" --kind main --goal "<goal>"), then run bardo setup done.';

export function setupText(v: SetupView): string {
  const out: string[] = [];
  out.push(
    !v.onRecord
      ? "This campaign was made before session zero, so it counts as set up. You may still ask the player these questions and record the answers."
      : v.status === "done"
        ? `Session zero is done (${v.answeredCount} of ${v.questionCount} questions answered).`
        : `Session zero: ${v.answeredCount} of ${v.questionCount} questions answered. Play waits until it is done.`,
  );
  if (v.limitsText !== null)
    out.push(`Limits (lines and veils, always): ${v.limitsText}`);
  const n = v.nextQuestion;
  if (n) {
    out.push(
      "",
      `Next question: ${n.questionId} (${n.questionText})`,
      ...(n.whyAsk ? [`Why: ${n.whyAsk}`] : []),
      `Ask it in your own words, for example: "${n.askAs}"`,
      `If the player says "you decide": ${n.ifYouDecide}`,
      ...("creationHint" in n && typeof n.creationHint === "string"
        ? [n.creationHint]
        : []),
      ...("moduleChoices" in n && n.moduleChoices
        ? [
            "The modules (the core is always on):",
            ...moduleLinesText(n.moduleChoices),
            `Record it: bardo setup answer ${n.questionId} <ids...> (or none), with --you-decide when the player left it to you. It switches those modules on and the others off.`,
          ]
        : [
            `Record it: bardo setup answer ${n.questionId} "<the player's answer>" (or --you-decide).`,
          ]),
    );
  } else if (v.status === "setup") out.push("", finishLine(v.mainQuest));
  for (const a of v.everyQuestion ?? []) {
    out.push(
      "",
      `## ${a.questionText} [${a.questionId}${a.gmOwn ? ", your own" : ""}] ${stateLabel[a.answerState]}`,
    );
    if (a.answerText !== null) out.push(a.answerText);
  }
  return out.join("\n");
}

const setupShow = (all: boolean) =>
  run(
    Effect.gen(function* () {
      const store = yield* open;
      const { sz, phase } = yield* sessionZero(store);
      const main = yield* hasOpenMainQuest(store);
      const modules = moduleLines(yield* store.config);
      return {
        command: "setup",
        revision: (yield* store.state).revision,
        warnings: [],
        ...erased(
          {
            ...setupView(
              sz,
              all,
              phase !== "legacy",
              main,
              modules,
              creationHintOf(yield* creationRuleIds(store)),
            ),
            limitsText: yield* limitsShown(store),
          },
          setupText,
        ),
      } satisfies Success;
    }),
  );

const setupAnswer = Command.make(
  "answer",
  {
    id: Argument.String("question").pipe(
      Argument.withDescription("The question's id, as bardo setup shows it"),
    ),
    answer: Argument.String("answer").pipe(
      Argument.withDescription(
        "The player's answer, in their words, in quotes (for modules: the module ids, or none)",
      ),
      Argument.atLeast(0),
    ),
    youDecide: Flag.Boolean("you-decide").pipe(
      Flag.withDescription("The player left this question to the GM"),
      Flag.withDefault(false),
    ),
    players: Flag.Int("players").pipe(
      Flag.withDescription(
        "With the party answer: how many people play (more than one switches the players module on)",
      ),
      Flag.optional,
    ),
    force: guideForce,
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const store = yield* open;
        const { sz } = yield* sessionZero(store);
        const main = yield* hasOpenMainQuest(store);
        if (input.id !== MODULES_QUESTION && input.answer.length > 1)
          return yield* bardoError(
            "USAGE",
            `Put the answer in quotes: bardo setup answer ${input.id} "<the player's answer>".`,
          );
        const r = yield* store.commit((ctx) =>
          input.id === MODULES_QUESTION
            ? Effect.gen(function* () {
                return decideModulesAnswer(
                  {
                    ids: input.answer.flatMap((a) => a.split(/[\s,]+/)),
                    youDecide: input.youDecide,
                    force: input.force,
                  },
                  sz,
                  yield* store.config,
                  {
                    fighting: (ctx.state?.fight ?? null) !== null,
                    ...(yield* economySwitch(store, ctx)),
                    tables: yield* tableFiles(store),
                  },
                );
              })
            : Effect.gen(function* () {
                return decideSetupAnswer(
                  {
                    id: input.id,
                    answer: input.answer[0] ?? null,
                    youDecide: input.youDecide,
                    players: Option.getOrNull(input.players),
                  },
                  sz,
                  yield* store.config,
                  input.id === LIMITS_QUESTION
                    ? yield* limitsRead(store)
                    : null,
                );
              }),
        );
        const o = {
          ...("noop" in r ? r.output : r.plan.output),
          guideKept: guideKeptBy(r),
        };
        const text = (d: typeof o) =>
          [
            "noop" in r
              ? `Unchanged: ${d.questionId} already holds this answer.`
              : `Recorded ${d.questionId} (${d.questionText}): ${d.answerState === "you-decide" ? `left to the GM${d.answerText === null ? "" : `, who chose: ${d.answerText}`}` : d.answerText}`,
            ...("tablesCopied" in d && Array.isArray(d.tablesCopied)
              ? tablesCopiedLine(d.tablesCopied)
              : []),
            ...("limitAdded" in d && d.limitAdded
              ? [
                  `The limits list now holds it whole as ${d.limitAdded.kind} ${d.limitAdded.id}${"limitReplaced" in d && d.limitReplaced ? ", in place of the earlier answer" : ""}, and every session shows the list first. If it names more than one, split it with the player: bardo limits add line|veil "<a few words>" for each, then bardo limits remove ${d.limitAdded.id}.`,
                ]
              : "limitReplaced" in d && d.limitReplaced
                ? [
                    `The earlier answer's limit is out of the list (${limitText(d.limitReplaced)}); the rest of the list stands.`,
                  ]
                : []),
            ...guideKeptLine(d.guideKept),
            d.nextQuestion
              ? `Next question: ${d.nextQuestion.questionId} (${d.nextQuestion.questionText}). Run bardo setup for its help.`
              : d.status === "setup"
                ? finishLine(main)
                : "",
          ]
            .filter(Boolean)
            .join("\n");
        return {
          command: "setup",
          revision: r.seq,
          warnings: "noop" in r ? r.warnings : r.plan.warnings,
          ...erased(o, text),
        } satisfies Success;
      }),
    ),
).pipe(
  Command.withDescription(
    "Record the player's answer to one setup question (again to replace it); --you-decide when they leave it to the GM",
  ),
);

const setupAsk = Command.make(
  "ask",
  {
    question: Argument.String("question").pipe(
      Argument.withDescription("Your own setup question, in one line"),
    ),
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const store = yield* open;
        const { sz } = yield* sessionZero(store);
        const r = yield* store.commit(() => decideSetupAsk(input.question, sz));
        return {
          command: "setup",
          revision: r.seq,
          warnings: r.plan.warnings,
          ...erased(
            r.plan.output,
            (d) =>
              `Added question ${d.questionId}: ${d.questionText}\nAsk the player, then bardo setup answer ${d.questionId} "<answer>".`,
          ),
        } satisfies Success;
      }),
    ),
).pipe(Command.withDescription("Add a setup question of your own"));

const setupDone = Command.make("done", {}, () =>
  run(
    Effect.gen(function* () {
      const store = yield* open;
      const { sz } = yield* sessionZero(store);
      const main = yield* hasOpenMainQuest(store);
      const r = yield* store.commit(() => decideSetupDone(sz, main));
      return {
        command: "setup",
        revision: r.seq,
        warnings: "noop" in r ? r.warnings : r.plan.warnings,
        text:
          "noop" in r
            ? "Session zero was already done."
            : "Session zero is done: play can begin. Start the first scene from the opening answer.",
        data: "noop" in r ? r.output : r.plan.output,
      } satisfies Success;
    }),
  ),
).pipe(
  Command.withDescription(
    "Finish session zero: every question answered and an open main quest",
  ),
);

export const setup = Command.make(
  "setup",
  {
    all: Flag.Boolean("all").pipe(
      Flag.withDescription("List every question, its status and the answer"),
      Flag.withDefault(false),
    ),
  },
  (input) => setupShow(input.all),
).pipe(
  Command.withDescription(
    "Session zero: the next setup question to ask the player; --all lists every question and answer",
  ),
  Command.withSubcommands([setupAnswer, setupAsk, setupDone]),
);
