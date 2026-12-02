import {
  type ActivityLookup,
  type DowntimeView,
  decideDowntime,
  downtimeView,
  isModuleOn,
  isValidId,
  PARTY_VIEWER,
  parseActivity,
  readLine,
  recordedApprovals,
  type SimView,
  storedSight,
  withoutSim,
} from "@bardo/core";
import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import {
  anyShown,
  calendarOf,
  clockNow,
  cryptoRng,
  guarded,
  lookupRule,
  many,
  opt,
  requireModule,
  type Shown,
  splitList,
  type UnseenReply,
  unseenText,
  waitsForSetup,
} from "./shared.ts";
import { digestLines, simShown, simWorldOf } from "./simulation.ts";
import { clockGmReplyFlag, firedLines } from "./time.ts";

export const DOWNTIME = "downtime";

const periodLines = (d: DowntimeView) =>
  d.periods.map(
    (p) =>
      `  ${p.n}. ${p.who.name} ${p.roll}: ${p.total}${p.band ? ` ${p.band}` : ""}${p.applied.length ? `: ${p.applied.map((a) => a.effect).join("; ")}` : ""}`,
  );

export const downtime = Command.make(
  "downtime",
  {
    who: Argument.String("who").pipe(
      Argument.withDescription("The character (or NPC) who spends the time"),
    ),
    activity: Argument.String("activity").pipe(
      Argument.withDescription("The activity: rules/<id>.md, bardo: activity"),
    ),
    for: Flag.String("for").pipe(
      Flag.withDescription(
        "How long: whole periods of the activity (7d or 2w for a weekly one, 3d for a daily one)",
      ),
    ),
    with: many(
      "with",
      "Others who spend the same time on the same activity (repeatable, or split by commas)",
    ),
    reason: Flag.String("reason").pipe(
      Flag.withDescription("What the time is spent on, in a few words"),
      Flag.optional,
    ),
    gmReply: clockGmReplyFlag,
  },
  (input) =>
    guarded(input.gmReply, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        yield* requireModule(store, DOWNTIME);
        yield* waitsForSetup(store, "downtime");
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const { calendar, warnings } = yield* calendarOf(store);
        const text = isValidId(input.activity)
          ? yield* store.read(`rules/${input.activity}.md`)
          : null;
        const parsed = text === null ? null : parseActivity(text);
        const check = parsed?.ok ? parsed.rule.check : null;
        const rule = check === null ? null : yield* lookupRule(store, check);
        const sim = yield* simWorldOf(store);
        const r = yield* store.commitWitnessed(
          ({ ctx, session, knowledge, events }) =>
            decideDowntime(
              {
                who: input.who,
                with: splitList(input.with),
                activity: input.activity,
                duration: input.for,
                reason: opt(input.reason),
              },
              {
                config,
                entities: map,
                calendar,
                knowledge,
                session,
                activity: (): ActivityLookup =>
                  text === null ? null : { text },
                rule: () => rule,
                recorded: recordedApprovals(events),
                combatOn: isModuleOn(config, "combat"),
                sim,
              },
              ctx,
              cryptoRng,
            ),
          { events: true },
        );
        // the reply is the party's sight of it; the GM's is the whole of it
        const { events } = yield* store.logs;
        const e = events.lines.find((x) => x.seq === r.seq);
        const sight =
          e === undefined
            ? null
            : (storedSight(e, PARTY_VIEWER, config.party) ?? null);
        if (lens.kind !== "gm" && sight?.command !== "downtime")
          return anyShown({
            command: "downtime",
            revision: r.seq,
            data: {
              seen: false,
              line: sight?.line ? readLine(sight.line, lens) : null,
              clock: yield* clockNow(store),
            },
            warnings: [],
            text: (d) => unseenText(d),
          } satisfies Shown<UnseenReply>);
        if (lens.kind !== "gm")
          return anyShown({
            command: "downtime",
            revision: r.seq,
            data: {
              downtimeLine: sight?.line ? readLine(sight.line, lens) : "",
              clock: r.plan.output.to,
            },
            warnings: [...r.plan.warnings, ...warnings],
            text: (d) => d.downtimeLine,
          } satisfies Shown<{ downtimeLine: string; clock: unknown }>);
        const shown = downtimeView(r.plan.output, lens);
        return anyShown({
          command: "downtime",
          revision: r.seq,
          data: {
            downtimeLine: e?.summary ?? "",
            ...withoutSim(shown),
            ...simShown(r.plan.output, lens),
          },
          warnings: [...r.plan.warnings, ...warnings],
          text: (d) =>
            [
              `${d.doers.map((x) => x.name).join(", ")} spent ${d.duration} on ${d.activityName ?? d.activity} (${d.check}, every ${d.every}). It is now ${d.to.text}.`,
              ...periodLines(d),
              ...firedLines(d),
              ...digestLines(d),
            ].join("\n"),
        } satisfies Shown<
          DowntimeView & { downtimeLine: string; whileAway?: SimView }
        >);
      }),
    ),
).pipe(
  Command.withDescription(
    "Spend days or weeks on an activity (module downtime): the clock runs, its check is rolled each period, its cost paid and its results applied, as one event",
  ),
);
