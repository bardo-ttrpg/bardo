import type { Lens } from "@bardo/core";
import {
  believedConditions,
  type ConditionOutput,
  type ConditionView,
  type CounterOutput,
  type CounterView,
  combatSettings,
  conditionView,
  conditionWords,
  counterView,
  counterWarnings,
  currenciesOf,
  DEFAULT_PACK,
  decideCondition,
  decideCounter,
  defaultEngine,
  gmLineOf,
  gmViewOf,
  heldHistory,
  isModuleOn,
  minutesPerDay,
  type Plan,
  parseEngine,
  perceiveHeld,
  seenConditions,
} from "@bardo/core";
import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { bardoError } from "../errors.ts";
import type { Store } from "../store.ts";
import {
  anyShown,
  beliefsBefore,
  calendarOf,
  gmReplyFlag,
  guarded,
  opt,
  partyReply,
  partySightLog,
  type Shown,
  type UnseenReply,
  unseenText,
} from "./shared.ts";
import { endedLines } from "./time.ts";
import { packOf } from "./worldLines.ts";

const entityArg = Argument.String("id").pipe(
  Argument.withDescription("The character, NPC, place or thing"),
);

/** A counter change's reply: the party's sight of it, or the GM's whole reply. */
export const counterReply = (
  store: Store,
  lens: Lens,
  r: { readonly plan: Plan<CounterOutput>; readonly seq: number },
) =>
  Effect.gen(function* () {
    const o = r.plan.output;
    const { counterBefore, knew } = yield* beliefsBefore(store, lens, r.seq);
    const shown = counterView(
      o,
      lens,
      counterBefore(o.id, o.counter, o.before),
      knew,
    );
    // one fixed pointer for the GM, whatever the change did: it tells the player nothing
    const gm = lens.kind !== "gm" && !o.party;
    const id = lens.display(o.id).id ?? "<id>";
    // the reply is the party's sight of the change (docs/perception.md, "Replies"): an NPC's
    // or a thing's counter shows it nothing (but a defeat it saw), only the fixed pointer
    const seen = yield* partyReply(store, lens, r.seq, "counter");
    if (seen.unseen) {
      const unseen = {
        ...seen.unseen,
        ...(gm ? { gmView: [gmViewOf(id)] } : {}),
      };
      return anyShown({
        command: r.plan.command,
        revision: r.seq,
        data: unseen,
        // a defeat the party saw in its fight: that fight's state is its to read
        warnings:
          unseen.line === null
            ? []
            : r.plan.warnings.filter((w) => w.code === "ONE_SIDE_LEFT"),
        text: (d) =>
          [
            d.line ??
              (gm
                ? `The party's view shows nothing of it. It is now ${d.clock.text}.`
                : unseenText(d)),
            ...(gm ? [gmLineOf(id)] : []),
          ].join("\n"),
      } satisfies Shown<UnseenReply & { gmView?: string[] }>);
    }
    // the same shape as a check's: a list, one for each side that is not the party's
    const data = gm ? { ...shown, gmView: [gmViewOf(id)] } : shown;
    return anyShown({
      command: r.plan.command,
      revision: r.seq,
      data,
      warnings: [...r.plan.warnings, ...counterWarnings(data)],
      text: (d) =>
        `${
          typeof d.after === "number"
            ? `${d.name}: ${d.counter} ${d.before ?? "unset"} -> ${d.after}${d.atOrBelowZero === true ? " (0 or below: apply what the rules say)" : ""}`
            : !gm
              ? `${d.name}: ${d.counter} ${d.before} -> ${d.after} (a secret counter: its value is not shown; bardo scene --gm --as ${id} shows it, never to the player)`
              : `${d.name}: ${d.counter} ${typeof d.delta === "number" ? `${d.delta >= 0 ? "+" : ""}${d.delta}` : d.setValue ? "set" : "changed"}`
        }.${d.defeated ? ` ${d.name} is defeated and out of the fight.` : ""}${d.broke ? ` ${d.name} is now broken.` : d.mended ? ` ${d.name} is no longer broken.` : ""}${endedLines(
          d,
        )
          .map((l) => `\n${l}`)
          .join("")}${gm ? `\n${gmLineOf(id)}` : ""}`,
    } satisfies Shown<CounterView & { gmView?: string[] }>);
  });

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
    gmReply: gmReplyFlag,
  },
  (input) =>
    guarded(input.gmReply, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        const entity = yield* store.entity(input.id);
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const { calendar } = yield* calendarOf(store);
        const pack = isModuleOn(config, "economy")
          ? yield* packOf(store)
          : DEFAULT_PACK;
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
              party: config.party,
              entities: map,
              calendar,
              items: isModuleOn(config, "items"),
              ...(isModuleOn(config, "economy")
                ? { currencies: currenciesOf(pack).map((c) => c.id) }
                : {}),
            },
            ctx,
          ),
        );
        return yield* counterReply(store, lens, r);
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
    gmReply: gmReplyFlag,
  },
  (input) =>
    guarded(input.gmReply, (view) =>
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
        const { map } = yield* store.entities;
        // decided before the state is read: a refusal needs no lock and no sound state.json
        const probed = yield* store.commitProbed<ConditionOutput, never>(
          (ctx) =>
            decideCondition(
              li,
              {
                entity,
                combatOn: isModuleOn(config, "combat"),
                minutesPerDay: minutesPerDay(calendar),
                entities: map,
                calendar,
                party: config.party,
              },
              ctx,
            ),
        );
        if ("noop" in probed)
          return yield* bardoError(
            "INTERNAL",
            "A condition change is always an event.",
          );
        const r = probed;
        // the holder's conditions as the view believes them, this change and all: for a player
        // view, the fold of the party's sights with what it perceives of the holder now (ADR 0007)
        const now = yield* store.entity(input.id);
        const { events } = yield* store.logs;
        const engine = parseEngine(yield* store.state) ?? defaultEngine;
        const held = heldHistory(events.lines);
        const known =
          now === null
            ? []
            : lens.kind === "gm"
              ? believedConditions(now, lens.viewers, held, engine.masks)
                  .conditions
              : seenConditions(yield* partySightLog(store), lens.viewers)(
                  now.header.id,
                  perceiveHeld(
                    {
                      held,
                      timing: {
                        engine,
                        minutesPerDay: minutesPerDay(calendar),
                      },
                    },
                    lens,
                    now,
                  ).own,
                ).conditions;
        const want = input.op === "add";
        const { knew } = yield* beliefsBefore(store, lens, r.seq);
        const was = knew(r.plan.output.id, r.plan.output.condition);
        // a change no party member saw shows the party nothing (docs/perception.md, "Replies")
        const seen = yield* partyReply(store, lens, r.seq, "condition");
        // the party's own belief of the holder is its view, and this change left it as it was
        if (seen.unseen)
          return anyShown({
            command: r.plan.command,
            revision: r.seq,
            data: { ...seen.unseen, conditions: known },
            warnings: [],
            text: (d) =>
              `${unseenText(d)} Conditions as the party knows them: ${d.conditions.join(", ") || "none"}.`,
          } satisfies Shown<UnseenReply & { conditions: readonly string[] }>);
        return anyShown({
          command: r.plan.command,
          revision: r.seq,
          data: conditionView(r.plan.output, lens, known),
          warnings: r.plan.warnings,
          // Away from the party it tells nothing, and in front of them it is worded from what
          // they believed: neither may tell what the truth was.
          text: (d) =>
            d.partySaw
              ? `${conditionWords(d.name, d.condition, was, want, null)}${d.lasts ? ` for ${d.lasts}` : ""}. Conditions: ${d.conditions.join(", ") || "none"}.${"replacedEnd" in d && d.replacedEnd ? ` Its hidden end (${d.replacedEnd}) is replaced by what the party saw.` : ""}`
              : `${d.name} ${want ? "is" : "is not"} ${d.condition}${d.lasts ? ` for ${d.lasts}` : ""}: no party member saw it, so the party does not know (bardo scene --gm shows it, never to the player). Conditions as the party knows them: ${d.conditions.join(", ") || "none"}.`,
        } satisfies Shown<ConditionView>);
      }),
    ),
).pipe(
  Command.withDescription(
    "Add or remove a condition (prone, frightened); --for gives it a duration",
  ),
);
