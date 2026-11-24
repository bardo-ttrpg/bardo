import {
  damageText,
  decideFightEnd,
  decideFightJoin,
  decideFightLeave,
  decideFightStart,
  decideFightTurn,
  defaultEngine,
  type FightOutput,
  type FightView,
  fightEffectsOf,
  fightStatus,
  fightView,
  type Lens,
  parseEngine,
  voidedRolls,
} from "@bardo/core";
import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { bardoError } from "../errors.ts";
import type { Committed, Store } from "../store.ts";
import {
  calendarOf,
  cryptoRng,
  guarded,
  many,
  opt,
  requireModule,
  type Shown,
  splitList,
  waitsForSetup,
} from "./shared.ts";
import { endedLines, firedLines } from "./time.ts";

const fightLines = (v: FightView) => {
  const sides = [...new Set(v.order.flatMap((c) => (c.side ? [c.side] : [])))];
  return [
    `Round ${v.round}${v.current ? `: ${v.current.name}'s turn` : ": whoever had the turn has left; bardo fight turn passes it on"}.`,
    `Order: ${v.order
      .map(
        (c) =>
          `${c.name}${c.init === null ? "" : ` (${c.init})`}${c.in ? "" : ` [out${c.reason ? `: ${c.reason}` : ""}]`}`,
      )
      .join(", ")}`,
    ...(sides.length
      ? [
          `Sides: ${sides
            .map(
              (side) =>
                `${side}: ${v.order
                  .filter((c) => c.side === side)
                  .map((c) => `${c.name}${c.in ? "" : " [out]"}`)
                  .join(", ")}`,
            )
            .join("; ")}`,
        ]
      : []),
    ...(v.standing
      ? [
          `Only ${v.standing} is still standing: end the fight with bardo fight end when the story agrees.`,
        ]
      : []),
  ];
};
const fightCommitted = (
  store: Store,
  lens: Lens,
  r: Committed<FightOutput>,
  head: (v: FightView) => string[],
  status = true,
) =>
  Effect.gen(function* () {
    const { map } = yield* store.entities;
    return {
      command: r.plan.command,
      revision: r.seq,
      data: fightView(lens, map, r.plan.output),
      warnings: r.plan.warnings,
      text: (v) => [...head(v), ...(status ? fightLines(v) : [])].join("\n"),
    } satisfies Shown<FightView>;
  });

const fightStart = Command.make(
  "start",
  {
    ids: Argument.String("ids").pipe(
      Argument.withDescription(
        "The combatants: character and NPC ids (or name them by --side)",
      ),
      Argument.atLeast(0),
    ),
    side: many(
      "side",
      'A side and its combatants, "heroes:ana,bo" (repeatable; with sides, everyone is on one)',
    ),
    order: Flag.String("order").pipe(
      Flag.withDescription("The turn order, as a,b,c"),
      Flag.optional,
    ),
    initiative: Flag.String("initiative").pipe(
      Flag.withDescription(
        "Each combatant rolls this (d20+AGI), logged with the reason initiative; high to low",
      ),
      Flag.optional,
    ),
    force: Flag.Boolean("force").pipe(
      Flag.withDescription(
        "Start it although a combatant is not here (story fiat); needs --reason",
      ),
      Flag.withDefault(false),
    ),
    reason: Flag.String("reason").pipe(
      Flag.withDescription("Why (required with --force)"),
      Flag.optional,
    ),
  },
  (input) =>
    guarded(false, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        yield* requireModule(store, "combat");
        yield* waitsForSetup(store, "fight");
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const { calendar } = yield* calendarOf(store);
        const order = opt(input.order);
        const r = yield* store.commit((ctx) =>
          decideFightStart(
            {
              ids: splitList(input.ids),
              order: order === null ? null : splitList([order]),
              initiative: opt(input.initiative),
              force: input.force,
              reason: opt(input.reason),
              sides: input.side,
            },
            {
              config,
              entities: map,
              calendar,
              display: (id) => lens.display(id),
            },
            ctx,
            cryptoRng,
          ),
        );
        return yield* fightCommitted(store, lens, r, (v) => [
          `The fight begins.${v.rolls?.length ? ` Initiative: ${v.rolls.map((x) => `${x.who.name} ${x.total}`).join(", ")}.` : ""}`,
        ]);
      }),
    ),
).pipe(
  Command.withDescription(
    "Start tracking a fight: turn order given, or rolled with --initiative",
  ),
);

const fightTurn = Command.make(
  "turn",
  {
    note: Flag.String("note").pipe(
      Flag.withDescription("What happened on the turn that ends"),
      Flag.optional,
    ),
  },
  (input) =>
    guarded(false, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        yield* requireModule(store, "combat");
        yield* waitsForSetup(store, "fight");
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const { calendar } = yield* calendarOf(store);
        const r = yield* store.commitWitnessed(({ ctx, session, knowledge }) =>
          decideFightTurn(
            { note: opt(input.note) },
            { config, entities: map, calendar, knowledge, session },
            ctx,
          ),
        );
        return yield* fightCommitted(store, lens, r, (v) => [
          ...(v.minutes
            ? [`${v.minutes} minute(s) pass on the clock with the new round.`]
            : []),
          ...(v.fired
            ? firedLines({ fired: v.fired, gmFired: v.gmFired ?? 0 })
            : []),
          ...endedLines(v),
        ]);
      }),
    ),
).pipe(
  Command.withDescription(
    "Pass the turn to the next combatant still in the fight",
  ),
);

const fightJoin = Command.make(
  "join",
  {
    id: Argument.String("id").pipe(Argument.withDescription("Who joins")),
    after: Flag.String("after").pipe(
      Flag.withDescription(
        "Their place in the order: right after this combatant",
      ),
      Flag.optional,
    ),
    side: Flag.String("side").pipe(
      Flag.withDescription(
        "The side they fight on, when the fight has sides (one who left keeps theirs)",
      ),
      Flag.optional,
    ),
  },
  (input) =>
    guarded(false, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        yield* requireModule(store, "combat");
        yield* waitsForSetup(store, "fight");
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const r = yield* store.commit((ctx) =>
          decideFightJoin(
            { id: input.id, after: opt(input.after), side: opt(input.side) },
            { config, entities: map },
            ctx,
          ),
        );
        return yield* fightCommitted(store, lens, r, (v) => [
          `${v.who?.name ?? "Someone"} joins the fight.`,
        ]);
      }),
    ),
).pipe(
  Command.withDescription("Bring a combatant into the fight (an arrival)"),
);

const fightLeave = Command.make(
  "leave",
  {
    id: Argument.String("id").pipe(Argument.withDescription("Who leaves")),
    reason: Flag.String("reason").pipe(
      Flag.withDescription("Why: defeated, fled, surrendered"),
      Flag.optional,
    ),
  },
  (input) =>
    guarded(false, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        yield* requireModule(store, "combat");
        yield* waitsForSetup(store, "fight");
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const r = yield* store.commit((ctx) =>
          decideFightLeave(
            { id: input.id, reason: opt(input.reason) },
            { config, entities: map },
            ctx,
          ),
        );
        return yield* fightCommitted(store, lens, r, (v) => [
          `${v.who?.name ?? "Someone"} leaves the fight.`,
        ]);
      }),
    ),
).pipe(
  Command.withDescription("Take a combatant out of the fight (defeated, fled)"),
);

const fightEnd = Command.make(
  "end",
  {
    note: Flag.String("note").pipe(
      Flag.withDescription("How it ended"),
      Flag.optional,
    ),
  },
  (input) =>
    guarded(false, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        yield* requireModule(store, "combat");
        yield* waitsForSetup(store, "fight");
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const r = yield* store.commit((ctx) =>
          Effect.gen(function* () {
            const { dice, events } = yield* store.logs;
            const voided = voidedRolls(dice.lines);
            const effects = fightEffectsOf(events.lines);
            const rolls = dice.lines.flatMap((d) =>
              d.type === "roll" && d.effect === undefined
                ? [
                    {
                      seq: d.seq,
                      check: d.check,
                      band: d.band ?? null,
                      voided: voided.has(d.id),
                    },
                  ]
                : [],
            );
            return decideFightEnd(
              { note: opt(input.note), rolls, effects },
              { config, entities: map },
              ctx,
            );
          }),
        );
        return yield* fightCommitted(
          store,
          lens,
          r,
          (v) => [
            `The fight ends after ${v.round} round(s), ${v.turns} turn(s): ${v.tallyText}.`,
            ...(v.damage?.length
              ? [`By the rules' effects: ${damageText(v.damage)}.`]
              : []),
            ...endedLines(v),
          ],
          false,
        );
      }),
    ),
).pipe(
  Command.withDescription(
    "End the fight and report a tally of the checks rolled in it",
  ),
);

export const fight = Command.make("fight", {}, () =>
  guarded(false, (view) =>
    Effect.gen(function* () {
      const { store, lens } = yield* view;
      yield* requireModule(store, "combat");
      const st = yield* store.state;
      const engine = parseEngine(st) ?? defaultEngine;
      if (!engine.fight)
        return yield* bardoError(
          "NO_FIGHT",
          undefined,
          "Start one with bardo fight start <ids...>.",
        );
      const { map } = yield* store.entities;
      const data = fightView(lens, map, {
        action: "status",
        ...fightStatus(engine.fight),
      });
      return {
        command: "fight",
        revision: st.revision,
        data,
        text: (v) => fightLines(v).join("\n"),
      } satisfies Shown<FightView>;
    }),
  ),
).pipe(
  Command.withDescription(
    "Track a fight: start, turn, join, leave, end; alone it shows the fight",
  ),
  Command.withSubcommands([
    fightStart,
    fightTurn,
    fightJoin,
    fightLeave,
    fightEnd,
  ]),
);
