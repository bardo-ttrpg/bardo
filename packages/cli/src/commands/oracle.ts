import {
  decideOracle,
  ODDS,
  type OracleOutput,
  rerollBetween,
  rerollOf,
  type Warning,
} from "@bardo/core";
import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import {
  cryptoRng,
  guarded,
  partyRerollOf,
  reasonOf,
  requireModule,
  type Shown,
  waitsForSetup,
} from "./shared.ts";
import { tableFiles } from "./table.ts";

export const oracle = Command.make(
  "oracle",
  {
    question: Argument.String("question").pipe(
      Argument.withDescription(
        "A yes-or-no question nobody at the table knows the answer to",
      ),
    ),
    odds: Flag.String("odds").pipe(
      Flag.withDescription(
        `How likely a yes is, judged honestly from the fiction: ${ODDS.join(", ")}`,
      ),
    ),
    gm: Flag.Boolean("gm").pipe(
      Flag.withDescription(
        "A GM-only question: no player view shows it or its answer",
      ),
      Flag.withDefault(false),
    ),
  },
  (input) =>
    guarded(input.gm, (view) =>
      Effect.gen(function* () {
        const { store } = yield* view;
        yield* requireModule(store, "oracle");
        yield* waitsForSetup(store, "oracle");
        const before = yield* store.logs;
        const r = yield* store.commit((ctx) =>
          Effect.gen(function* () {
            return decideOracle(
              { question: input.question, odds: input.odds, gm: input.gm },
              { files: yield* tableFiles(store) },
              ctx,
              cryptoRng,
            );
          }),
        );
        const warnings: Warning[] = [];
        const first = r.plan.rolls[0];
        // a GM-only roll as the GM's own output reads it; else as the party reads its sight log
        // with this roll in it (ADR 0007)
        const of =
          first === undefined
            ? null
            : first.gm === true
              ? rerollOf(
                  before.dice.lines,
                  before.events.lines,
                  { ...first, seq: r.seq },
                  () => true,
                )
              : yield* partyRerollOf(store, first.id, (earlier) => [
                  first.reason,
                  reasonOf(before.dice.lines, earlier),
                ]);
        if (of && first)
          warnings.push({
            code: "REROLL",
            message: `${first.id} asks the oracle the same question as ${of.of} ${rerollBetween(of)}. Never ask again for a better answer: narrate the first.`,
          });
        return {
          command: r.plan.command,
          revision: r.seq,
          data: r.plan.output,
          warnings: [...r.plan.warnings, ...warnings],
          text: (o) =>
            `${o.oracleRoll}: ${o.oracleQuestion} (${o.oracleOdds}) ${o.oracleAnswer.replace(/^./, (c) => c.toUpperCase())}. (d100 ${o.oracleTotal})${o.twistWords ? `\nA twist: ${o.twistWords.join(" / ")}.` : ""}`,
        } satisfies Shown<OracleOutput>;
      }),
    ),
).pipe(
  Command.withDescription(
    "Ask the oracle a yes-or-no question at chosen odds (module oracle); logged like a roll",
  ),
);
