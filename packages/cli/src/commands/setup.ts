import {
  decideSetupAnswer,
  decideSetupAsk,
  decideSetupDone,
  isRefusal,
  readSessionZero,
  SESSION_ZERO_PATH,
  type SetupView,
  setupView,
} from "@bardo/core";
import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { fromRefusal } from "../errors.ts";
import { erased, type Success } from "../output.ts";
import type { Store } from "../store.ts";
import { hasOpenMainQuest } from "./quest.ts";
import { open, opt, run } from "./shared.ts";

const sessionZero = (store: Store) =>
  Effect.gen(function* () {
    const sz = readSessionZero(yield* store.read(SESSION_ZERO_PATH));
    if (isRefusal(sz)) return yield* fromRefusal(sz);
    return sz;
  });

const stateLabel = {
  open: "open",
  answered: "answered",
  "you-decide": "you decide",
};

export function setupText(v: SetupView): string {
  const out: string[] = [];
  out.push(
    !v.recorded
      ? "This campaign was made before session zero, so it counts as set up. You may still ask the player these questions and record the answers."
      : v.status === "done"
        ? `Session zero is done (${v.answered} of ${v.questions} questions answered).`
        : `Session zero: ${v.answered} of ${v.questions} questions answered. Play waits until it is done.`,
  );
  if (v.limits !== null)
    out.push(`Limits (lines and veils, always): ${v.limits}`);
  if (v.next) {
    out.push(
      "",
      `Next question: ${v.next.id} (${v.next.title})`,
      ...(v.next.why ? [`Why: ${v.next.why}`] : []),
      `Ask it in your own words, for example: "${v.next.ask}"`,
      `If the player says "you decide": ${v.next.youDecide}`,
      `Record it: bardo setup answer ${v.next.id} "<the player's answer>" (or --you-decide).`,
    );
  } else if (v.status === "setup")
    out.push(
      "",
      "Every question has an answer. Make the main quest from the length-and-goal answer, then run bardo setup done.",
    );
  for (const a of v.all ?? []) {
    out.push(
      "",
      `## ${a.title} [${a.id}${a.own ? ", your own" : ""}] ${stateLabel[a.state]}`,
    );
    if (a.answer !== null) out.push(a.answer);
  }
  return out.join("\n");
}

const setupShow = (all: boolean) =>
  run(
    Effect.gen(function* () {
      const store = yield* open;
      const text = yield* store.read(SESSION_ZERO_PATH);
      const sz = yield* sessionZero(store);
      return {
        command: "setup",
        revision: (yield* store.state).revision,
        warnings: [],
        ...erased(setupView(sz, all, text !== null), setupText),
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
      Argument.withDescription("The player's answer, in their words"),
      Argument.optional,
    ),
    youDecide: Flag.Boolean("you-decide").pipe(
      Flag.withDescription("The player left this question to the GM"),
      Flag.withDefault(false),
    ),
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const store = yield* open;
        const sz = yield* sessionZero(store);
        const r = yield* store.commit(() =>
          decideSetupAnswer(
            {
              id: input.id,
              answer: opt(input.answer),
              youDecide: input.youDecide,
            },
            sz,
          ),
        );
        const o = "noop" in r ? r.output : r.plan.output;
        const text = (d: typeof o) =>
          [
            "noop" in r
              ? `Unchanged: ${d.question} already holds this answer.`
              : `Recorded ${d.question} (${d.title}): ${d.state === "you-decide" ? "left to the GM" : d.answer}`,
            d.next
              ? `Next question: ${d.next.id} (${d.next.title}). Run bardo setup for its help.`
              : d.status === "setup"
                ? "Every question has an answer. Make the main quest, then run bardo setup done."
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
        const sz = yield* sessionZero(store);
        const r = yield* store.commit(() => decideSetupAsk(input.question, sz));
        return {
          command: "setup",
          revision: r.seq,
          warnings: r.plan.warnings,
          ...erased(
            r.plan.output,
            (d) =>
              `Added question ${d.question}: ${d.title}\nAsk the player, then bardo setup answer ${d.question} "<answer>".`,
          ),
        } satisfies Success;
      }),
    ),
).pipe(Command.withDescription("Add a setup question of your own"));

const setupDone = Command.make("done", {}, () =>
  run(
    Effect.gen(function* () {
      const store = yield* open;
      const sz = yield* sessionZero(store);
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
