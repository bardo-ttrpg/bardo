// bardo counter and bardo condition.
import {
  type ConditionView,
  type CounterView,
  conditionView,
  counterView,
  decideCondition,
  decideCounter,
} from "@bardo/core";
import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { guarded, opt, type Shown } from "./shared.ts";

const entityArg = Argument.String("id").pipe(
  Argument.withDescription("The character, NPC, place or thing"),
);

export const counter = Command.make(
  "counter",
  {
    id: entityArg,
    name: Argument.String("name").pipe(
      Argument.withDescription("The counter: hp, stress, ammo, torches"),
    ),
    change: Argument.String("change").pipe(
      Argument.withDescription("+n, -n or =n"),
    ),
    reason: Flag.String("reason").pipe(
      Flag.withDescription("Why it changes (the rule or the event)"),
      Flag.optional,
    ),
  },
  (input) =>
    guarded(false, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        const entity = yield* store.entity(input.id);
        const r = yield* store.commit((ctx) =>
          decideCounter(
            {
              id: input.id,
              name: input.name,
              change: input.change,
              reason: opt(input.reason),
            },
            { entity },
            ctx,
          ),
        );
        return {
          command: r.plan.command,
          revision: r.seq,
          data: counterView(r.plan.output, lens),
          warnings: r.plan.warnings,
          text: (d) =>
            `${d.name}: ${d.counter} ${d.before ?? "unset"} -> ${d.after}${d.secret ? ` (a secret counter: its value is not shown; bardo scene --gm --as ${input.id} shows it, never to the player)` : d.atOrBelowZero === true ? " (0 or below: apply what the rules say)" : ""}.`,
        } satisfies Shown<CounterView>;
      }),
    ),
).pipe(
  Command.withDescription(
    "Change a counter (hp, stress, ammo): +n, -n or =n; reports when it reaches 0 or below",
  ),
);

export const condition = Command.make(
  "condition",
  {
    id: entityArg,
    op: Argument.Literals("op", ["add", "remove"] as const).pipe(
      Argument.withDescription("add or remove"),
    ),
    name: Argument.String("name").pipe(
      Argument.withDescription("The condition: prone, frightened, on-fire"),
    ),
  },
  (input) =>
    guarded(false, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        const entity = yield* store.entity(input.id);
        const li = { id: input.id, op: input.op, name: input.name };
        const r = yield* store.commitProbed((ctx) =>
          decideCondition(li, { entity }, ctx),
        );
        if ("noop" in r)
          return {
            command: "condition",
            revision: r.seq,
            data: conditionView(r.output, lens),
            text: (d) =>
              `Nothing changed: ${d.name} ${input.op === "add" ? "already has" : "does not have"} ${d.condition}.`,
          } satisfies Shown<ConditionView>;
        return {
          command: r.plan.command,
          revision: r.seq,
          data: conditionView(r.plan.output, lens),
          warnings: r.plan.warnings,
          text: (d) =>
            `${d.name} ${input.op === "add" ? "is now" : "is no longer"} ${d.condition}. Conditions: ${d.conditions.join(", ") || "none"}.`,
        } satisfies Shown<ConditionView>;
      }),
    ),
).pipe(
  Command.withDescription("Add or remove a condition (prone, frightened)"),
);
