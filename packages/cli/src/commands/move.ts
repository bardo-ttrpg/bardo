import {
  decideMove,
  decideTravel,
  type MoveView,
  moveView,
  type TravelView,
  travelView,
} from "@bardo/core";
import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import {
  beliefsBefore,
  calendarOf,
  guarded,
  opt,
  type Shown,
  splitList,
  waitsForSetup,
} from "./shared.ts";
import { clockGmFlag, endedLines, firedLines } from "./time.ts";

const moversArg = Argument.String("ids").pipe(
  Argument.withDescription("Who moves: character or NPC ids"),
  Argument.atLeast(1),
);
const toFlag = Flag.String("to").pipe(
  Flag.withDescription("The place they go to (an id)"),
);

export const move = Command.make(
  "move",
  {
    ids: moversArg,
    to: toFlag,
    force: Flag.Boolean("force").pipe(
      Flag.withDescription(
        "Skip the exit check (a teleport, story fiat); needs --reason; takes no time",
      ),
      Flag.withDefault(false),
    ),
    reason: Flag.String("reason").pipe(
      Flag.withDescription("Why (required with --force)"),
      Flag.optional,
    ),
    gm: clockGmFlag,
  },
  (input) =>
    guarded(input.gm, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        yield* waitsForSetup(store, "move");
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const { calendar, warnings } = yield* calendarOf(store);
        const r = yield* store.commitWitnessed(({ ctx, session, knowledge }) =>
          decideMove(
            {
              ids: splitList(input.ids),
              to: input.to,
              force: input.force,
              reason: opt(input.reason),
            },
            {
              config,
              entities: map,
              calendar,
              knowledge,
              session,
              display: (id) => lens.display(id),
            },
            ctx,
          ),
        );
        const { knew } = yield* beliefsBefore(store, lens, r.seq);
        return {
          command: r.plan.command,
          revision: r.seq,
          data: moveView(r.plan.output, lens, knew),
          warnings: [...r.plan.warnings, ...warnings],
          text: (d) =>
            [
              `${d.movers.map((m) => m.name).join(", ")} moved to ${d.to.name}${d.minutes ? ` (${d.minutes} min)` : ""}${d.forced ? ` [forced: ${d.reason}]` : ""}. It is now ${d.clock.text}.`,
              ...firedLines(d),
              ...endedLines(d),
            ].join("\n"),
        } satisfies Shown<MoveView>;
      }),
    ),
).pipe(
  Command.withDescription(
    "Move characters or NPCs along an exit to a place; the clock runs for the leg",
  ),
);

export const travel = Command.make(
  "travel",
  {
    ids: moversArg,
    to: toFlag,
    by: Flag.String("by").pipe(
      Flag.withDescription(
        'A travel mode from bardo.json ("travel": {"modes": {"horse": 0.5}}) that multiplies the minutes',
      ),
      Flag.optional,
    ),
    gm: clockGmFlag,
  },
  (input) =>
    guarded(input.gm, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        yield* waitsForSetup(store, "travel");
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const { calendar, warnings } = yield* calendarOf(store);
        const r = yield* store.commitWitnessed(({ ctx, session, knowledge }) =>
          decideTravel(
            { ids: splitList(input.ids), to: input.to, by: opt(input.by) },
            {
              config,
              entities: map,
              calendar,
              knowledge,
              session,
              display: (id) => lens.display(id),
            },
            ctx,
          ),
        );
        const { knew } = yield* beliefsBefore(store, lens, r.seq);
        return {
          command: r.plan.command,
          revision: r.seq,
          data: travelView(r.plan.output, lens, knew),
          warnings: [...r.plan.warnings, ...warnings],
          text: (d) => {
            const legs = d.legs ?? [];
            return [
              `${d.movers.map((m) => m.name).join(", ")} travelled to ${d.to.name}${d.by ? ` by ${d.by}` : ""}: ${legs.length} leg(s), ${d.minutes} min. It is now ${d.clock.text}.`,
              ...legs.map(
                (l, n) =>
                  `  leg ${n + 1}: ${l.from.name} to ${l.to.name}, ${l.minutes} min (arrive ${l.arrive.text})`,
              ),
              ...firedLines(d),
              ...endedLines(d),
            ].join("\n");
          },
        } satisfies Shown<TravelView>;
      }),
    ),
).pipe(
  Command.withDescription(
    "Travel by the shortest route of exits; the clock runs for every leg",
  ),
);
