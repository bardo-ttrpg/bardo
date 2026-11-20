// bardo history.
import { historyView } from "@bardo/core";
import { Effect } from "effect";
import { Command, Flag } from "effect/cli";
import { viewLens } from "../lens.ts";
import type { Success } from "../output.ts";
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
        const spec = yield* viewSpec(input);
        const store = yield* open;
        const { events, dice } = yield* store.logs;
        const st = yield* store.state;
        const limit = Math.max(1, Math.min(input.limit, 1000));
        const { lens } = yield* viewLens(store, spec, "fail-closed", {
          gm: "config",
        });
        const { data: v, warnings: flagged } = historyView(
          events.lines,
          dice.lines,
          { limit, rolls: input.rolls, lens },
        );
        type HistoryData = typeof v;
        const bodyOf = (v: HistoryData) =>
          "rolls" in v
            ? v.rolls
                .map(
                  (r) =>
                    `${r.id} ${r.who ?? "GM"} ${r.expr} = ${r.total}${r.reason ? ` (${r.reason})` : " (no reason)"}${r.voided ? " [voided]" : ""}${r.rerollOf ? ` [re-roll of ${r.rerollOf}]` : ""}`,
                )
                .join("\n") || "No rolls yet."
            : v.events
                .map(
                  (e) =>
                    `${e.seq} ${e.command}: ${e.summary}${e.undone ? " [undone]" : ""}${e.rerollOf ? ` [REROLL of ${e.rerollOf}]` : ""}`,
                )
                .join("\n") || "No events yet.";
        // A line that does not parse is reported, never silently left out.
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
          data: v,
          warnings,
          text: "",
          render: (d) => gmMark(v.view, bodyOf(d as HistoryData)),
        } satisfies Success;
      }),
      { gm: input.gm },
    ),
).pipe(
  Command.withDescription(
    "Show what happened, newest last, as the party knows it; --as <character>, --gm; --rolls lists the dice log",
  ),
);
