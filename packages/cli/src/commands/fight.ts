import {
  damageText,
  decideFightEnd,
  decideFightJoin,
  decideFightLeave,
  decideFightSettings,
  decideFightStart,
  decideFightTurn,
  defaultEngine,
  type EventLine,
  eventContext,
  type FightOutput,
  type FightSettingsOutput,
  type FightView,
  type Fired,
  fightEffectsOf,
  fightSettings,
  fightStatus,
  fightView,
  type Lens,
  legacyPerceiver,
  oneSideLeft,
  parseEngine,
  perceiveFight,
  playerFight,
  type SimRecord,
  sawGoOut,
  seenOf,
  sidesOf,
  standingAt,
  viewerOfLens,
  voidedRolls,
  type WithSim,
  withoutSim,
} from "@bardo/core";
import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { bardoError } from "../errors.ts";
import type { Committed, Store } from "../store.ts";
import {
  beliefsBefore,
  calendarOf,
  cryptoRng,
  gmFlag,
  gmReplyFlag,
  guarded,
  isUnseen,
  many,
  opt,
  partyReply,
  partySightOf,
  requireModule,
  type Shown,
  seenFiredIn,
  splitList,
  type Ticks,
  tickLinesIn,
  type UnseenReply,
  unseenText,
  waitsForSetup,
  withTicks,
} from "./shared.ts";
import { digestLines, simShown, simWorldOf } from "./simulation.ts";
import { clockGmReplyFlag, endedLines, firedLines } from "./time.ts";

/** What fightLines reads of a fight: the GM's FightView, or a player view's (playerFight). */
export type FightStatusView = Pick<
  FightView,
  "round" | "current" | "standing"
> & {
  readonly order: readonly {
    readonly id?: string | undefined;
    readonly name: string;
    readonly init: number | string | null;
    readonly in: boolean;
    readonly reason?: string | null;
    readonly side?: string;
  }[];
};

export const fightLines = (v: FightStatusView) => {
  const sides = [...new Set(v.order.flatMap((c) => (c.side ? [c.side] : [])))];
  return [
    `Round ${v.round}${v.current ? `: ${v.current.name}'s turn` : ": whoever had the turn has left; bardo fight turn passes it on"}.`,
    `Order: ${v.order
      .map(
        (c) =>
          `${c.name}${c.init === null ? "" : ` (${c.init})`}${c.in ? "" : ` [out${"reason" in c && c.reason ? `: ${c.reason}` : ""}]`}`,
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
/**
 * Whether a player view saw each combatant go out of the fight that began at `started`, from its
 * sights (core sawGoOut): one it did not see go reads, in the fight's order, as it last saw them.
 */
const sawOutIn = (
  events: readonly EventLine[],
  lens: Lens,
  started: number | null,
): ((id: string) => boolean) | undefined =>
  lens.kind === "gm" || started === null
    ? undefined
    : sawGoOut(
        events,
        started,
        viewerOfLens(lens),
        lens.party,
        legacyPerceiver(lens, () => eventContext(events, []), {
          events,
          dice: [],
        }),
      );

/** The event the fight running at `upTo` began with; null when none runs. */
const fightStartAt = (events: readonly EventLine[], upTo: number) => {
  const undone = new Set(
    events.flatMap((e) => (e.undoes === null ? [] : [e.undoes])),
  );
  return (
    events.findLast(
      (e) =>
        e.seq <= upTo &&
        e.command === "fight" &&
        e.data.action === "start" &&
        e.undoes === null &&
        !undone.has(e.seq),
    )?.seq ?? null
  );
};

/** A fight's output with only what fired that its reply may show (seenFiredIn). */
const shownFired = (
  o: FightOutput,
  shown: (fired: readonly Fired[]) => readonly Fired[],
): FightOutput =>
  "fired" in o && o.fired !== undefined ? { ...o, fired: shown(o.fired) } : o;

const fightCommitted = (
  store: Store,
  lens: Lens,
  r: Committed<FightOutput>,
  head: (v: FightView) => string[],
  status = true,
) =>
  Effect.gen(function* () {
    const { map } = yield* store.entities;
    const { knew } = yield* beliefsBefore(store, lens, r.seq);
    const { events } = yield* store.logs;
    // the reply is the party's sight of the event (docs/perception.md, "Replies"): a fight it
    // does not see replies with only what it read in its place, or nothing; --gm in full
    const seen = yield* partyReply(store, lens, r.seq, r.plan.command);
    const shown = yield* seenFiredIn(store, lens, r.seq);
    // its count is the one the party's sight of it holds: the fight as the party was shown it
    const count =
      lens.kind === "gm"
        ? null
        : ((yield* partySightOf(store, r.seq))?.fight ?? null);
    return {
      command: r.plan.command,
      revision: r.seq,
      data:
        seen.unseen ??
        withTicks(
          fightView(
            lens,
            map,
            shownFired(r.plan.output, shown),
            knew,
            count,
            sawOutIn(events.lines, lens, fightStartAt(events.lines, r.seq)),
          ),
          yield* tickLinesIn(store, lens, r.seq),
        ),
      // an unseen reply shows nothing but the clock: no warning of what it did either
      warnings: seen.unseen ? [] : r.plan.warnings,
      text: (v) =>
        isUnseen(v)
          ? unseenText(v)
          : [
              ...head(v),
              ...(v.clockTicks ?? []),
              ...(status ? fightLines(v) : []),
            ].join("\n"),
    } satisfies Shown<Ticks<FightView> | UnseenReply>;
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
    gmReply: gmReplyFlag,
  },
  (input) =>
    guarded(input.gmReply, (view) =>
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
      Flag.withDescription(
        "What happened on the turn that ends: everyone who sees the fight reads it",
      ),
      Flag.optional,
    ),
    gmReply: clockGmReplyFlag,
  },
  (input) =>
    guarded(input.gmReply, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        yield* requireModule(store, "combat");
        yield* waitsForSetup(store, "fight");
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const { calendar } = yield* calendarOf(store);
        const sim = yield* simWorldOf(store);
        const r = yield* store.commitWitnessed(({ ctx, session, knowledge }) =>
          decideFightTurn(
            { note: opt(input.note) },
            { config, entities: map, calendar, knowledge, session, sim },
            ctx,
          ),
        );
        // a round that crosses a day runs the world's ticks: the GM's reply lists them
        const digest = digestLines(
          simShown(r.plan.output as { sim?: SimRecord }, lens),
        );
        const plain = {
          ...r,
          plan: {
            ...r.plan,
            output: withoutSim(r.plan.output as WithSim<FightOutput>),
          },
        };
        return yield* fightCommitted(store, lens, plain, (v) => [
          ...(v.minutes
            ? [`${v.minutes} minute(s) pass on the clock with the new round.`]
            : []),
          ...("fired" in v && v.fired?.length
            ? firedLines({ fired: v.fired })
            : []),
          ...endedLines(v),
          ...digest,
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
    force: Flag.Boolean("force").pipe(
      Flag.withDescription(
        "Bring them in although they are not where the fight is (story fiat); needs --reason",
      ),
      Flag.withDefault(false),
    ),
    reason: Flag.String("reason").pipe(
      Flag.withDescription("Why (required with --force)"),
      Flag.optional,
    ),
    gmReply: gmReplyFlag,
  },
  (input) =>
    guarded(input.gmReply, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        yield* requireModule(store, "combat");
        yield* waitsForSetup(store, "fight");
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const { calendar } = yield* calendarOf(store);
        const r = yield* store.commit((ctx) =>
          decideFightJoin(
            {
              id: input.id,
              after: opt(input.after),
              side: opt(input.side),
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
    gmReply: gmReplyFlag,
  },
  (input) =>
    guarded(input.gmReply, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        yield* requireModule(store, "combat");
        yield* waitsForSetup(store, "fight");
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const { calendar } = yield* calendarOf(store);
        const r = yield* store.commit((ctx) =>
          decideFightLeave(
            { id: input.id, reason: opt(input.reason) },
            { config, entities: map, calendar },
            ctx,
          ),
        );
        return yield* fightCommitted(store, lens, r, (v) => [
          `${v.who?.name ?? "Someone"} leaves the fight.`,
          ...endedLines(v),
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
      Flag.withDescription(
        "How it ended: everyone who sees the fight reads it",
      ),
      Flag.optional,
    ),
    gmReply: gmReplyFlag,
  },
  (input) =>
    guarded(input.gmReply, (view) =>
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
            const bySeq = new Map(events.lines.map((e) => [e.seq, e]));
            const rolls = dice.lines.flatMap((d) => {
              if (d.type !== "roll" || d.effect !== undefined) return [];
              const data = bySeq.get(d.seq)?.data ?? {};
              return [
                {
                  seq: d.seq,
                  check: d.check,
                  band: d.band ?? null,
                  voided: voided.has(d.id),
                  gm: d.gm === true,
                  sides: sidesOf(data),
                  ...seenOf(data),
                },
              ];
            });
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

const settingsText = (o: FightSettingsOutput) =>
  `Combat rule: ${o.rule ?? "not decided"}. ${o.round ? `A round lasts ${o.round} on the clock.` : "Rounds do not move the clock."} ${o.defeat ? `A combatant is defeated at ${o.defeat}.` : "No defeat rule: nobody is taken out by a counter."}`;

const fightSettingsCommand = Command.make(
  "settings",
  {
    rule: Flag.String("rule").pipe(
      Flag.withDescription("The combat rule's id, or none"),
      Flag.optional,
    ),
    round: Flag.String("round").pipe(
      Flag.withDescription(
        "How long a round lasts on the clock (6s, 30s, 1m), or none",
      ),
      Flag.optional,
    ),
    defeat: Flag.String("defeat").pipe(
      Flag.withDescription(
        'When a combatant is defeated: a counter at or below a value ("hp<=0"), or none',
      ),
      Flag.optional,
    ),
  },
  (input) =>
    guarded(false, (view) =>
      Effect.gen(function* () {
        const { store } = yield* view;
        yield* requireModule(store, "combat");
        const given = {
          rule: opt(input.rule),
          round: opt(input.round),
          defeat: opt(input.defeat),
        };
        if (
          given.rule === null &&
          given.round === null &&
          given.defeat === null
        ) {
          const st = yield* store.state;
          const data = fightSettings(yield* store.config);
          return {
            command: "fight",
            revision: st.revision,
            data,
            text: settingsText,
          } satisfies Shown<FightSettingsOutput>;
        }
        yield* waitsForSetup(store, "fight", { action: "settings" });
        const config = yield* store.config;
        const r = yield* store.commitProbed((ctx) =>
          decideFightSettings(given, config, ctx),
        );
        return {
          command: "fight",
          revision: r.seq,
          data: "noop" in r ? r.output : r.plan.output,
          warnings: "noop" in r ? [] : r.plan.warnings,
          text: (o) =>
            `${"noop" in r ? "Nothing changed. " : ""}${settingsText(o)}`,
        } satisfies Shown<FightSettingsOutput>;
      }),
    ),
).pipe(
  Command.withDescription(
    "Show or set how fights go: the combat rule, a round's length on the clock, the defeat rule",
  ),
);

export const fight = Command.make("fight", { gm: gmFlag }, (input) =>
  guarded(input.gm, (view) =>
    Effect.gen(function* () {
      const { store, lens } = yield* view;
      yield* requireModule(store, "combat");
      const st = yield* store.state;
      const engine = parseEngine(st) ?? defaultEngine;
      const { map } = yield* store.entities;
      const { calendar } = yield* calendarOf(store);
      const config = yield* store.config;
      const { events } = yield* store.logs;
      // a player view's fight is its sight of the present (ADR 0007): a fight none of the view
      // perceives is none to it (core world/perception.ts)
      const seen =
        lens.kind === "gm"
          ? null
          : perceiveFight(
              {
                config,
                entities: standingAt(map, calendar, engine.clock),
                engine,
                events: events.lines,
              },
              lens,
            );
      if (!engine.fight || (lens.kind !== "gm" && seen === null))
        return yield* bardoError(
          "NO_FIGHT",
          undefined,
          "Start one with bardo fight start <ids...>.",
        );
      const data: FightStatusView =
        seen === null
          ? fightView(lens, map, {
              action: "status",
              ...fightStatus(engine.fight),
            })
          : playerFight(seen, lens);
      return {
        command: "fight",
        revision: st.revision,
        data,
        // one side standing: the guide says `bardo fight` warns it
        warnings: oneSideLeft(engine.fight),
        text: (v) => fightLines(v).join("\n"),
      } satisfies Shown<FightStatusView>;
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
    fightSettingsCommand,
  ]),
);
