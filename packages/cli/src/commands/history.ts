import { historyView } from "@bardo/core";
import { Effect } from "effect";
import { Command, Flag } from "effect/cli";
import { bardoError } from "../errors.ts";
import { viewLens } from "../lens.ts";
import { erased, type Success } from "../output.ts";
import { asFlag, gmFlag, gmMark, open, run, viewSpec } from "./shared.ts";

export const history = Command.make(
  "history",
  {
    limit: Flag.Int("limit").pipe(
      Flag.withAlias("n"),
      Flag.withDescription("How many entries (default 20)"),
      Flag.withDefault(20),
    ),
    rolls: Flag.Boolean("rolls").pipe(
      Flag.withDescription("List rolls instead of events"),
      Flag.withDefault(false),
    ),
    as: asFlag,
    gm: gmFlag,
  },
  (input) =>
    run(
      Effect.gen(function* () {
        // 0 or a negative count showed one entry without a word (#75)
        if (input.limit < 1)
          return yield* bardoError(
            "USAGE",
            "--limit counts entries: give 1 or more (up to 1000).",
          );
        const spec = yield* viewSpec(input);
        const store = yield* open;
        const { events, dice } = yield* store.logs;
        const st = yield* store.state;
        const limit = Math.min(input.limit, 1000);
        const { lens, claims } = yield* viewLens(store, spec, "fail-closed", {
          gm: "config",
        });
        const { data: v, warnings: flagged } = historyView(
          events.lines,
          dice.lines,
          { limit, rolls: input.rolls, lens, claims },
        );
        type HistoryData = typeof v;
        const bodyOf = (v: HistoryData) =>
          "rolls" in v
            ? v.rolls
                .map(
                  (r) =>
                    `${r.id} ${r.who ?? "GM"} ${r.expr}${"target" in r && r.target ? ` about ${r.target}` : ""}${"modReason" in r && r.mod !== undefined ? ` ${r.mod >= 0 ? "+" : ""}${r.mod} (${r.modReason})` : ""} = ${r.total}${"label" in r && r.label ? ` — ${r.label}` : ""}${"forced" in r && r.forced ? " [forced]" : r.reason ? ` (${r.reason})` : " (no reason)"}${"effect" in r ? ` [effect of ${r.check}: ${r.effect}]` : ""}${r.voided ? " [voided]" : ""}${r.rerollOf ? ` [re-roll of ${r.rerollOf}]` : ""}`,
                )
                .join("\n") || "No rolls yet."
            : v.events
                .map(
                  (e) =>
                    `${e.seq} ${e.command}: ${e.summary}${e.undone ? " [undone]" : ""}${e.rerollOf ? ` [REROLL of ${e.rerollOf}]` : ""}`,
                )
                .join("\n") || "No events yet.";
        const badLines = (
          bad: readonly number[],
          path: string,
          what: string,
        ) =>
          bad.length
            ? [
                {
                  code: "BAD_LOG",
                  message: `Line(s) ${bad.join(", ")} of the ${what} log do not parse and are not shown. Run bardo check (check --fix repairs a torn last line).`,
                  path,
                },
              ]
            : [];
        const warnings = [
          ...flagged,
          ...badLines(events.bad, ".bardo/events.jsonl", "event"),
          ...badLines(dice.bad, ".bardo/dice.jsonl", "dice"),
        ];
        return {
          command: "history",
          revision: st.revision,
          warnings,
          ...erased(v, (d) => gmMark(v.view, bodyOf(d))),
        } satisfies Success;
      }),
      { gm: input.gm },
    ),
).pipe(
  Command.withDescription(
    "Show what happened, newest last, as the party knows it; --as <character>, --gm; --rolls lists the dice log",
  ),
);
