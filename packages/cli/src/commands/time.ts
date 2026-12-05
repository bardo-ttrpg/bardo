import {
  type CancelView,
  cancelView,
  checkEvery,
  clockView,
  decideCancel,
  decideSchedule,
  decideTimeAdvance,
  defaultEngine,
  type EncounterView,
  type EndedView,
  FIRED_SHOWN,
  type FiredView,
  isModuleOn,
  type Plan,
  parseEngine,
  type Refusal,
  type ScheduledView,
  type SimView,
  scheduledView,
  scheduleView,
  standingAt,
  type TimeAdvanceOutput,
  type TimeAdvanceView,
  timeAdvanceView,
  timeChecks,
  type WithEncounters,
  type WithSim,
  withEncounters,
  withoutEncounters,
} from "@bardo/core";
import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { bardoError } from "../errors.ts";
import {
  checksEncounters,
  encounterLines,
  encountersShown,
  encounterWorld,
} from "./encounter.ts";
import { questsOf } from "./quest.ts";
import {
  anyShown,
  beliefsBefore,
  calendarOf,
  cryptoRng,
  guarded,
  opt,
  type Shown,
  seenFiredIn,
  tickLinesIn,
  waitsForSetup,
} from "./shared.ts";
import { digestLines, simShown, simWorldOf } from "./simulation.ts";
import {
  loadWorld,
  placesOf,
  worldLinesAt,
  worldLineText,
} from "./worldLines.ts";

/**
 * One line per consequence that fired; past FIRED_SHOWN of them (a long jump), the first ones
 * and a count of the rest, which --json and bardo history list in full.
 */
export const firedLines = (f: FiredView) => {
  const lines = f.fired.map(
    (x) =>
      `Fired ${x.id}${"summedtimes" in x && typeof x.summedtimes === "number" ? ` ${x.summedtimes} more times, the last` : ""}${"gm" in x && x.gm ? " [GM only]" : ""}${x.place ? ` at ${x.place.name}` : ""}: ${x.text} Witnesses: ${x.witnesses.map((w) => w.name).join(", ") || "none"}.${"unwritten" in x && Array.isArray(x.unwritten) && x.unwritten.length ? ` Not learned (their knowledge file is full, bardo check --gm): ${x.unwritten.map((w: { name: string }) => w.name).join(", ")}.` : ""}`,
  );
  return lines.length > FIRED_SHOWN
    ? [
        ...lines.slice(0, FIRED_SHOWN),
        `...and ${lines.length - FIRED_SHOWN} more fired (${lines.length} in all): --json or bardo history lists every one.`,
      ]
    : lines;
};

/**
 * The --gm-reply flag of a command that moves the clock: its reply in the GM view, which also
 * lists the consequences that fired far off and the GM-only ones. The party's reply lists only
 * those its sight shows.
 */
export const clockGmReplyFlag = Flag.Boolean("gm-reply").pipe(
  Flag.withDescription(
    "GM view of the reply: it also lists the consequences that fired far off and the GM-only ones; it changes nothing anyone sees (never show it to the player)",
  ),
  Flag.withDefault(false),
);

/** Why a condition ended, as a reply says it: its time ran out, unless its cause says otherwise. */
export const endedWhy = (e: EndedView[number]) =>
  e.cause === "out"
    ? "out of the fight"
    : e.cause === "end"
      ? "the fight ended"
      : "its time ran out";

/** One line per condition that ended in the event, and why. */
export const endedLines = (d: { readonly ended?: EndedView }) =>
  (d.ended ?? []).map(
    (e) => `${e.who.name} is no longer ${e.condition} (${endedWhy(e)}).`,
  );

const timeShow = guarded(false, (view) =>
  Effect.gen(function* () {
    const { store, lens } = yield* view;
    const config = yield* store.config;
    const { map } = yield* store.entities;
    const w = yield* loadWorld(store, store.readRaw, { history: false });
    const { calendar } = w.world;
    const { warnings } = w;
    const st = yield* store.state;
    const engine = parseEngine(st) ?? defaultEngine;
    const now = clockView(engine.clock, calendar);
    const standing = standingAt(map, calendar, engine.clock);
    const world = worldLinesAt(
      w,
      standing,
      placesOf(config.party, standing),
      engine.clock,
      lens,
      engine.weather,
      isModuleOn(config, "exploration"),
    );
    const data = {
      clock: now,
      calendar: calendar !== null,
      ...(world.length ? { world } : {}),
    };
    return {
      command: "time",
      revision: st.revision,
      data,
      warnings,
      text: (d) =>
        [`It is ${d.clock.text}.`, ...(d.world ?? []).map(worldLineText)].join(
          "\n",
        ),
    } satisfies Shown<typeof data>;
  }),
);

const timeAdvance = Command.make(
  "advance",
  {
    duration: Argument.String("duration").pipe(
      Argument.withDescription(
        "How long: 30m, 2h, 3d, 1d4h (up to 3650 days, one event)",
      ),
      Argument.optional,
    ),
    until: Flag.String("until").pipe(
      Flag.withDescription(
        "Instead of a duration: run the clock to a date (14 Sowing year 413 08:00, or day 40) or to when a pending consequence (c3) next fires",
      ),
      Flag.optional,
    ),
    reason: Flag.String("reason").pipe(
      Flag.withDescription("What fills the time"),
      Flag.optional,
    ),
    gmReply: clockGmReplyFlag,
  },
  (input) =>
    guarded(input.gmReply, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        yield* waitsForSetup(store, "time");
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const { calendar, warnings } = yield* calendarOf(store);
        const checks = (yield* checksEncounters(store))
          ? yield* encounterWorld(store)
          : null;
        const sim = yield* simWorldOf(store);
        const r = yield* store.commitWitnessed(
          ({ ctx, session, knowledge }) => {
            const p:
              | Plan<WithEncounters<WithSim<TimeAdvanceOutput>>>
              | Refusal = decideTimeAdvance(
              {
                duration: opt(input.duration),
                until: opt(input.until),
                reason: opt(input.reason),
                gm: input.gmReply,
              },
              { config, entities: map, calendar, knowledge, session, sim },
              ctx,
            );
            return checks
              ? withEncounters(
                  p,
                  (d) =>
                    timeChecks(
                      Number(d.data.from),
                      Number(d.data.to),
                      checkEvery(checks),
                      checks,
                      config.party,
                    ),
                  checks,
                  ctx,
                  cryptoRng,
                )
              : p;
          },
        );
        const { knew } = yield* beliefsBefore(store, lens, r.seq);
        const shown = yield* seenFiredIn(store, lens, r.seq);
        const clockTicks = yield* tickLinesIn(store, lens, r.seq);
        return {
          command: r.plan.command,
          revision: r.seq,
          data: {
            ...timeAdvanceView(
              {
                ...withoutEncounters(r.plan.output),
                fired: shown(r.plan.output.fired),
              },
              lens,
              knew,
            ),
            ...(clockTicks.length ? { clockTicks } : {}),
            ...encountersShown(r.plan.output, lens, calendar),
            ...simShown(r.plan.output, lens),
          },
          warnings: [...r.plan.warnings, ...warnings],
          text: (d) =>
            [
              `Time passes (${d.duration}). It is now ${d.to.text}.`,
              ...firedLines(d),
              ...(d.clockTicks ?? []),
              ...endedLines(d),
              ...encounterLines(d),
              ...digestLines(d),
            ].join("\n"),
        } satisfies Shown<
          TimeAdvanceView & {
            clockTicks?: string[];
            encounters?: EncounterView;
            whileAway?: SimView;
          }
        >;
      }),
    ),
).pipe(
  Command.withDescription(
    "Let time pass; consequences scheduled on the way fire",
  ),
);

const GM_SCHEDULED =
  "\nWhen it fires, the party's replies stay silent about it: add --gm-reply to time advance, move, travel or fight turn to see it fire, or read bardo brief --gm (never show either to the player).";

const timeSchedule = Command.make(
  "schedule",
  {
    text: Argument.String("text").pipe(
      Argument.withDescription("What the world will do, in one sentence"),
      Argument.optional,
    ),
    in: Flag.String("in").pipe(
      Flag.withDescription("When, from now: 30m, 2h, 3d, 1d4h"),
      Flag.optional,
    ),
    at: Flag.String("at").pipe(
      Flag.withDescription(
        "Where it happens: whoever is there then witnesses it (default: where the party is)",
      ),
      Flag.optional,
    ),
    gm: Flag.Boolean("gm").pipe(
      Flag.withDescription(
        "GM-only: nobody witnesses it; with --list, show GM-only ones too; with --cancel, cancel a GM-only one (the reply is then the GM view)",
      ),
      Flag.withDefault(false),
    ),
    list: Flag.Boolean("list").pipe(
      Flag.withDescription("List the pending consequences"),
      Flag.withDefault(false),
    ),
    cancel: Flag.String("cancel").pipe(
      Flag.withDescription("Cancel the pending consequence with this id"),
      Flag.optional,
    ),
    every: Flag.String("every").pipe(
      Flag.withDescription(
        "It happens again every this long after --in (30m, 2h, 3d, 1d4h); each time fires as a one-off would",
      ),
      Flag.optional,
    ),
    until: Flag.String("until").pipe(
      Flag.withDescription(
        "With --every: the last date it may happen (14 Sowing year 413, or day 40)",
      ),
      Flag.optional,
    ),
    count: Flag.Int("count").pipe(
      Flag.withDescription("With --every: how many times it happens in all"),
      Flag.optional,
    ),
  },
  (input) =>
    guarded((input.list || opt(input.cancel) !== null) && input.gm, (view) =>
      Effect.gen(function* () {
        const text = opt(input.text);
        const cancel = opt(input.cancel);
        const when = opt(input.in);
        const every = opt(input.every);
        const until = opt(input.until);
        const count = opt(input.count);
        if (
          (input.list || cancel !== null) &&
          (every !== null || until !== null || count !== null)
        )
          return yield* bardoError(
            "USAGE",
            "--every, --until and --count go with a new consequence, not with --list or --cancel.",
          );
        if (input.list && (text !== null || cancel !== null || when !== null))
          return yield* bardoError(
            "USAGE",
            "--list takes no text, --in or --cancel.",
          );
        if (cancel !== null && (text !== null || when !== null))
          return yield* bardoError("USAGE", "--cancel takes only the id.");
        if (!input.list && cancel === null && (text === null || when === null))
          return yield* bardoError(
            "USAGE",
            'Schedule with bardo time schedule "<text>" --in <duration>, or use --list or --cancel <id>.',
          );
        const { store, lens } = yield* view;
        const { calendar, warnings } = yield* calendarOf(store);
        if (input.list) {
          const st = yield* store.state;
          const engine = parseEngine(st) ?? defaultEngine;
          const data = {
            view: input.gm ? "gm" : "party",
            pending: scheduleView(engine, calendar, input.gm).map((c) => ({
              ...c,
              at: c.at === null ? null : lens.display(c.at),
            })),
          };
          return anyShown({
            command: "time",
            revision: st.revision,
            data,
            warnings,
            text: (d) =>
              d.pending
                .map(
                  (c) =>
                    `${c.id} in ${c.in} (${c.due.text})${"repeatplan" in c && c.repeatplan ? `, then ${c.repeatplan}` : ""}${c.at ? ` at ${c.at.name}` : ""}${c.gm ? " [GM only]" : ""}: ${c.text}`,
                )
                .join("\n") || "Nothing is scheduled.",
          } satisfies Shown<typeof data>);
        }
        yield* waitsForSetup(store, "time");
        if (cancel !== null) {
          const quests = yield* questsOf(store);
          const r = yield* store.commit((ctx) =>
            decideCancel(cancel, ctx, quests, input.gm),
          );
          return anyShown({
            command: r.plan.command,
            revision: r.seq,
            data: cancelView(r.plan.output, lens),
            warnings: [...r.plan.warnings, ...warnings],
            text: () => `Cancelled ${cancel}.`,
          } satisfies Shown<CancelView>);
        }
        if (text === null || when === null)
          return yield* bardoError("INTERNAL", "Checked above.");
        const { map } = yield* store.entities;
        const r = yield* store.commit((ctx) =>
          decideSchedule(
            {
              text,
              in: when,
              at: opt(input.at),
              gm: input.gm,
              every,
              until,
              count,
            },
            { entities: map, calendar },
            ctx,
          ),
        );
        return anyShown({
          command: r.plan.command,
          revision: r.seq,
          data: scheduledView(r.plan.output, lens),
          warnings: [...r.plan.warnings, ...warnings],
          text: (d) =>
            `Scheduled ${d.id}${d.gm ? " (GM only)" : ""} in ${d.in} (${d.due.text})${d.repeatplan ? `, then ${d.repeatplan}` : ""}${d.at ? ` at ${d.at.name}` : ""}.${d.gm ? GM_SCHEDULED : ""}`,
        } satisfies Shown<ScheduledView>);
      }),
    ),
).pipe(
  Command.withDescription(
    "Schedule what the world will do; --list shows what is pending, --cancel <id> removes one",
  ),
);

export const time = Command.make("time", {}, () => timeShow).pipe(
  Command.withDescription(
    "Show the time; advance it; schedule consequences the world will act on",
  ),
  Command.withSubcommands([timeAdvance, timeSchedule]),
);
