import {
  decideFightEnd,
  decideFightJoin,
  decideFightLeave,
  decideFightStart,
  decideFightTurn,
  defaultEngine,
  type FightOutput,
  type FightView,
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
  opt,
  requireModule,
  type Shown,
  splitList,
  waitsForSetup,
} from "./shared.ts";

const fightLines = (v: FightView) => [
  `Round ${v.round}${v.current ? `: ${v.current.name}'s turn` : ": whoever had the turn has left; bardo fight turn passes it on"}.`,
  `Order: ${v.order
    .map(
      (c) =>
        `${c.name}${c.init === null ? "" : ` (${c.init})`}${c.in ? "" : ` [out${c.reason ? `: ${c.reason}` : ""}]`}`,
    )
    .join(", ")}`,
];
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
      Argument.withDescription("The combatants: character and NPC ids"),
      Argument.atLeast(1),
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
          `The fight begins.${v.rolls ? ` Initiative: ${v.rolls.map((x) => `${x.who.name} ${x.total}`).join(", ")}.` : ""}`,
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
        const r = yield* store.commit((ctx) =>
          decideFightTurn(
            { note: opt(input.note) },
            { config, entities: map },
            ctx,
          ),
        );
        return yield* fightCommitted(store, lens, r, () => []);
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
            { id: input.id, after: opt(input.after) },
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
            const { dice } = yield* store.logs;
            const voided = voidedRolls(dice.lines);
            const rolls = dice.lines.flatMap((d) =>
              d.type === "roll"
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
              { note: opt(input.note), rolls },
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
