import {
  type ConditionView,
  type CounterView,
  combatSettings,
  conditionView,
  counterView,
  decideCondition,
  decideCounter,
  isModuleOn,
  minutesPerDay,
} from "@bardo/core";
import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { calendarOf, guarded, opt, type Shown } from "./shared.ts";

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
        const config = yield* store.config;
        const r = yield* store.commit((ctx) =>
          decideCounter(
            {
              id: input.id,
              name: input.name,
              change: input.change,
              reason: opt(input.reason),
            },
            {
              entity,
              defeat: isModuleOn(config, "combat")
                ? combatSettings(config).defeat
                : null,
            },
            ctx,
          ),
        );
        return {
          command: r.plan.command,
          revision: r.seq,
          data: counterView(r.plan.output, lens),
          warnings: r.plan.warnings,
          text: (d) =>
            `${d.name}: ${d.counter} ${d.before ?? "unset"} -> ${d.after}${d.secret ? ` (a secret counter: its value is not shown; bardo scene --gm --as ${input.id} shows it, never to the player)` : d.atOrBelowZero === true ? " (0 or below: apply what the rules say)" : ""}.${d.defeated ? ` ${d.name} is defeated and out of the fight.` : ""}`,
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
    for: Flag.String("for").pipe(
      Flag.withDescription(
        "How long it lasts: 10m, 2h, 3d on the clock, or 2r for rounds of the running fight (default: until removed)",
      ),
      Flag.optional,
    ),
  },
  (input) =>
    guarded(false, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        const entity = yield* store.entity(input.id);
        const config = yield* store.config;
        const { calendar } = yield* calendarOf(store);
        const li = {
          id: input.id,
          op: input.op,
          name: input.name,
          for: opt(input.for),
        };
        const r = yield* store.commitProbed((ctx) =>
          decideCondition(
            li,
            {
              entity,
              combatOn: isModuleOn(config, "combat"),
              minutesPerDay: minutesPerDay(calendar),
            },
            ctx,
          ),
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
            `${d.name} ${input.op === "add" ? "is now" : "is no longer"} ${d.condition}${d.lasts ? ` for ${d.lasts}` : ""}. Conditions: ${d.conditions.join(", ") || "none"}.`,
        } satisfies Shown<ConditionView>;
      }),
    ),
).pipe(
  Command.withDescription(
    "Add or remove a condition (prone, frightened); --for gives it a duration",
  ),
);
