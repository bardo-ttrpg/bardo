import type { CampaignConfig } from "../campaign/config.ts";
import { isRefusal, type Refusal, refuse } from "../errors.ts";
import { dueOutOfFight } from "../fight/roundsHolder.ts";
import { isRecord } from "../guards.ts";
import {
  simData,
  simStateOf,
  type WithSim,
  withSimOutput,
} from "../sim/output.ts";
import type { SimWorld } from "../sim/tick.ts";
import {
  CONSEQUENCE_ID,
  type Consequence,
  type EngineState,
  MAX_CLOCK_MINUTES,
  MAX_EVERY_MINUTES,
  MAX_OCCURRENCES,
} from "../state.ts";
import { QUESTS_PATH, type Quest, serializeQuests } from "../story/quests.ts";
import { type CalendarDef, minutesPerDay } from "../time/calendar.ts";
import { type ClockView, clockView, parseClockDate } from "../time/clock.ts";
import {
  formatDuration,
  MAX_JUMP_DAYS,
  parseDuration,
} from "../time/duration.ts";
import {
  byDue,
  type Fired,
  passTime,
  pendingRefusal,
} from "../time/schedule.ts";
import {
  type EndedSeen,
  endedData,
  endedSummary,
  endedView,
  endedWitnessed,
  endsBy,
  endTimed,
  entitiesAfter,
  metOnArrival,
} from "../time/timers.ts";
import type { Lens } from "../views/lens.ts";
import { routineWhere } from "../world/whereabouts.ts";
import type { CommitContext, Entity, Knowledge } from "../world.ts";
import { engineOf, type Plan, plan, validLine } from "./plan.ts";

export interface TimeAdvanceOutput {
  readonly from: ClockView;
  readonly to: ClockView;
  readonly minutes: number;
  readonly duration: string;
  readonly reason: string | null;
  readonly fired: readonly Fired[];
  /** The conditions whose time ran out on the way, and who saw each end (absent when none did). */
  readonly ended?: readonly EndedSeen[];
}
export interface ScheduleOutput {
  readonly id: string;
  readonly due: ClockView;
  readonly in: string;
  /** How a recurring one repeats: "every 1d, until …, 3 times" (absent on a one-off). */
  readonly repeatplan?: string;
  readonly at: string | null;
  readonly gm: boolean;
  readonly text?: string;
  /** How many are pending: in all, and those not GM-only, the only ones a player view counts. */
  readonly pending: number;
  readonly openPending: number;
}
export interface CancelOutput {
  readonly cancelled: string;
  readonly gm: boolean;
  readonly pending: number;
  readonly openPending: number;
}

/**
 * What fired, as the view may see it, names as known. A player view gets only the public ones,
 * and nothing that counts or marks the GM-only ones; their own ids (g1, g2) and caps keep the
 * public ones' ids, order and timing as they would be without them. The GM view gets every
 * one, the GM-only ones marked.
 */
export function firedView(lens: Lens, fired: readonly Fired[]) {
  const gm = lens.kind === "gm";
  return {
    fired: fired
      .filter((f) => gm || !f.gm)
      .map((f) => ({
        id: f.id,
        ...(f.summedtimes === undefined ? {} : { summedtimes: f.summedtimes }),
        text: f.text,
        place: f.place === null ? null : lens.display(f.place),
        witnesses: f.witnesses.map((w) => lens.display(w)),
        ...(gm && f.gm ? { gm: true } : {}),
        // who could not learn it, their file full: the GM's reply alone (round 3 F-2)
        ...(gm && f.unwritten?.length
          ? { unwritten: f.unwritten.map((w) => lens.display(w)) }
          : {}),
      })),
  };
}
export type FiredView = ReturnType<typeof firedView>;

/**
 * Time passing as the view may see it: what fired, through firedView, and the conditions that
 * ended that it knew of (`knew`, before it) and saw end (endedView).
 */
export const timeAdvanceView = (
  o: TimeAdvanceOutput,
  lens: Lens,
  knew?: (holder: string, condition: string) => boolean,
) => {
  // what the world did is the GM's reply's alone (simView), never part of the view of time passing
  const { ended, sim: _sim, ...rest } = o as WithSim<TimeAdvanceOutput>;
  // the GM's reason is the GM's: every player view reads time passing without it
  const { reason: _gm, ...open } = rest;
  const shown = ended?.length ? endedView(ended, lens, knew) : [];
  return {
    ...(lens.kind === "gm" ? rest : open),
    ...firedView(lens, o.fired),
    ...(shown.length ? { ended: shown } : {}),
  };
};
export type TimeAdvanceView = ReturnType<typeof timeAdvanceView>;

/** A count of what is pending as the view may see it: a player view never counts GM-only ones. */
const pendingSeen = (
  o: { readonly pending: number; readonly openPending: number },
  lens: Lens,
) => (lens.kind === "gm" ? o.pending : o.openPending);

/** A scheduled consequence as the view may see it: its place named as the view knows it. */
export const scheduledView = (o: ScheduleOutput, lens: Lens) => {
  const { openPending: _, ...rest } = o;
  return {
    ...rest,
    at: o.at === null ? null : lens.display(o.at),
    pending: pendingSeen(o, lens),
  };
};

/** A cancel as the view may see it. */
export const cancelView = (o: CancelOutput, lens: Lens) => ({
  cancelled: o.cancelled,
  gm: o.gm,
  pending: pendingSeen(o, lens),
});
export type CancelView = ReturnType<typeof cancelView>;
export type ScheduledView = ReturnType<typeof scheduledView>;

export interface TimeWorld {
  readonly config: CampaignConfig;
  readonly entities: ReadonlyMap<string, Entity>;
  readonly calendar: CalendarDef | null;
  readonly knowledge: (holder: string) => Knowledge;
  readonly session: string | null;
  /** The world's ticks (module simulation); absent or null when it is off. */
  readonly sim?: SimWorld | null;
}

const reasonRefusal = (reason: string | null) =>
  reason !== null && !validLine(reason, 200)
    ? refuse("BAD_TEXT", "--reason must be one line of up to 200 characters.")
    : null;

/** What an event stores about the consequences that fired in it. */
export const firedData = (fired: readonly Fired[]) =>
  fired.map((f) => ({
    id: f.id,
    ...(f.recurs ? { recurs: true } : {}),
    ...(f.rumour ? { rumour: true } : {}),
    ...(f.summedtimes === undefined ? {} : { summedtimes: f.summedtimes }),
    text: f.text,
    gm: f.gm,
    due: f.due,
    at: f.firedAt,
    place: f.place,
    witnesses: f.witnesses,
  }));

/** The GM-only consequences an event's data says fired in it (time, move, travel, a fight round). */
export const gmFiredOf = (
  data: unknown,
): { id: string; text: string; place: string | null }[] => {
  const fired = isRecord(data) ? data.fired : undefined;
  return Array.isArray(fired)
    ? fired.flatMap((f) =>
        isRecord(f) &&
        f.gm === true &&
        typeof f.id === "string" &&
        typeof f.text === "string"
          ? [
              {
                id: f.id,
                text: f.text,
                place: typeof f.place === "string" ? f.place : null,
              },
            ]
          : [],
      )
    : [];
};

/**
 * What passing `minutes` of the clock to minute `to` reads as, with no reason: `time advance`'s
 * line, and the line a player view reads for an event that ran the clock where it saw nothing of
 * it (registry timePassed), so the two are one to that view.
 */
export const passedText = (
  minutes: number,
  to: number,
  calendar: CalendarDef | null,
) =>
  `Time passed: ${formatDuration(minutes, minutesPerDay(calendar))}, to ${clockView(to, calendar).text}`;

/** `passed` for an event's data when it ran the clock (registry timePassed); nothing when it did not. */
export const passedData = (
  minutes: number,
  to: number,
  calendar: CalendarDef | null,
) => (minutes > 0 ? { passed: passedText(minutes, to, calendar) } : {});

/**
 * How far `time advance` runs the clock: a duration, or `--until` a date or a pending
 * consequence's id (its next occurrence), at most MAX_JUMP_DAYS ahead.
 */
export function advanceSpan(
  input: {
    readonly duration: string | null;
    readonly until?: string | null;
    readonly gm?: boolean;
  },
  engine: EngineState,
  calendar: CalendarDef | null,
): { readonly minutes: number } | Refusal {
  const perDay = minutesPerDay(calendar);
  const until = input.until ?? null;
  if ((input.duration === null) === (until === null))
    return refuse(
      "USAGE",
      "Give time advance a duration (30m, 2h, 3d, 1d4h) or --until <date or consequence id>, not both.",
    );
  const far = `at most ${MAX_JUMP_DAYS} days ahead`;
  if (input.duration !== null) {
    const d = parseDuration(input.duration, perDay, MAX_JUMP_DAYS);
    return d.ok
      ? { minutes: d.minutes }
      : refuse(
          "BAD_DURATION",
          `The duration looks like 30m, 2h, 3d or 1d4h (${far}).`,
        );
  }
  const id = (until ?? "").trim();
  let to: number;
  if (CONSEQUENCE_ID.test(id)) {
    // as decideCancel: without the GM's reply, a GM-only one (or any g id) is an unknown id, so
    // the party's reply never tells that one is pending, nor when (review m15 P2-1)
    const c = engine.schedule.pending.find(
      (p) =>
        p.id === id && (input.gm === true || (!p.gm && !id.startsWith("g"))),
    );
    if (!c)
      return refuse(
        "UNKNOWN_CONSEQUENCE",
        `No pending consequence has the id “${id}”.`,
        "List them with bardo time schedule --list; to run the clock to a GM-only one, add --gm-reply.",
      );
    if (c.due <= engine.clock)
      return refuse(
        "BAD_DURATION",
        `${id} is already due: any time advance fires it.`,
      );
    to = c.due;
  } else {
    const at = parseClockDate(id, calendar, engine.clock);
    if (at === null)
      return refuse(
        "BAD_DATE",
        `--until “${id}” names no date or pending consequence.`,
        calendar
          ? "Write it as the clock prints it: 14 Sowing year 413 08:00, or day 40."
          : "Write it as day 40 or day 40 08:00.",
      );
    if (at <= engine.clock)
      return refuse(
        "BAD_DATE",
        `--until “${id}” is not in the future: it is now ${clockView(engine.clock, calendar).text}.`,
      );
    to = at;
  }
  return to - engine.clock > MAX_JUMP_DAYS * perDay
    ? refuse("BAD_DURATION", `--until is ${far}.`)
    : { minutes: to - engine.clock };
}

export function decideTimeAdvance(
  input: {
    readonly duration: string | null;
    readonly until?: string | null;
    readonly reason: string | null;
    /** The GM's reply was asked for: --until may name a GM-only consequence. */
    readonly gm?: boolean;
  },
  world: TimeWorld,
  ctx: CommitContext,
): Plan<WithSim<TimeAdvanceOutput>> | Refusal {
  const engine = engineOf(ctx);
  const d = advanceSpan(input, engine, world.calendar);
  if (isRefusal(d)) return d;
  const bad = reasonRefusal(input.reason);
  if (bad) return bad;
  const to = engine.clock + d.minutes;
  if (to > MAX_CLOCK_MINUTES)
    return refuse("BAD_DURATION", "The clock cannot run that far.");
  const passed = passTime(
    engine,
    to,
    { ...world, where: routineWhere(world.entities, world.calendar) },
    ctx,
  );
  if (isRefusal(passed)) return passed;
  // a routine that walks someone off takes them, and what they carry, out of the fight
  const due = dueOutOfFight(
    engine,
    {
      fight: engine.fight,
      entities: world.entities,
      calendar: world.calendar,
      clock: engine.clock,
    },
    {
      fight: engine.fight,
      entities: entitiesAfter(world.entities, passed.changes),
      calendar: world.calendar,
      clock: to,
    },
    endsBy(to),
  );
  const timed = endTimed(engine, due, world.entities, passed.changes);
  const ended = endedWitnessed(
    timed.ended,
    world.entities,
    timed.changes,
    world.calendar,
    to,
    world.config.party,
  );
  const met = metOnArrival(
    world.entities,
    timed.changes,
    world.calendar,
    engine.clock,
    to,
    world.config.party,
    timed.masks,
  );
  const span = formatDuration(d.minutes, minutesPerDay(world.calendar));
  const from = clockView(engine.clock, world.calendar);
  const now = clockView(to, world.calendar);
  const nameOf = (id: string) => world.entities.get(id)?.header.name ?? id;
  const shown = `${passedText(d.minutes, to, world.calendar)}${input.reason ? ` (${input.reason})` : ""}`;
  return plan({
    command: "time",
    summary: `${shown}${endedSummary(ended, nameOf)}`,
    data: {
      action: "advance",
      from: engine.clock,
      to,
      minutes: d.minutes,
      reason: input.reason,
      fired: firedData(passed.fired),
      ...(passed.ticked.length ? { ticked: passed.ticked } : {}),
      ...(ended.length ? { ended: endedData(ended), shown } : {}),
      ...(met.length ? { met } : {}),
      ...simData(passed.sim),
    },
    changes: timed.changes,
    rolls: passed.rolls,
    state: {
      ...engine,
      clock: to,
      schedule: passed.schedule,
      ...(passed.clocks ? { clocks: passed.clocks } : {}),
      ...simStateOf(passed.sim),
      timers: timed.timers,
      masks: timed.masks,
      told: timed.told,
    },
    output: withSimOutput(
      {
        from,
        to: now,
        minutes: d.minutes,
        duration: span,
        reason: input.reason,
        fired: passed.fired,
        ...(ended.length ? { ended } : {}),
      },
      passed.sim,
    ),
    warnings: passed.warnings,
  });
}

export function decideSchedule(
  input: {
    readonly text: string;
    readonly in: string;
    readonly at: string | null;
    readonly gm: boolean;
    readonly every?: string | null;
    readonly until?: string | null;
    readonly count?: number | null;
  },
  world: Pick<TimeWorld, "entities" | "calendar">,
  ctx: CommitContext,
): Plan<ScheduleOutput> | Refusal {
  const engine = engineOf(ctx);
  if (!validLine(input.text))
    return refuse(
      "BAD_TEXT",
      "A consequence must be one line of up to 500 characters.",
    );
  const d = parseDuration(
    input.in,
    minutesPerDay(world.calendar),
    MAX_JUMP_DAYS,
  );
  if (!d.ok)
    return refuse(
      "BAD_DURATION",
      `--in looks like 30m, 2h, 3d or 1d4h (at most ${MAX_JUMP_DAYS} days).`,
    );
  if (input.at !== null) {
    const e = world.entities.get(input.at);
    if (!e)
      return refuse("UNKNOWN_ENTITY", `Nothing has the id “${input.at}”.`);
    if (e.header.kind !== "place")
      return refuse("NOT_A_PLACE", `“${input.at}” is not a place.`);
  }
  const full = pendingRefusal(engine.schedule.pending, input.gm);
  if (full) return full;
  const due = engine.clock + d.minutes;
  if (due > MAX_CLOCK_MINUTES)
    return refuse("BAD_DURATION", "That is too far ahead.");
  const recur = recurrence(input, due, world.calendar, engine.clock);
  if (isRefusal(recur)) return recur;
  const { next, nextGm = 1 } = engine.schedule;
  const c: Consequence = {
    id: input.gm ? `g${nextGm}` : `c${next}`,
    text: input.text,
    due,
    at: input.at,
    gm: input.gm,
    made: ctx.seq,
    ...recur,
  };
  return plan({
    command: "time",
    summary: `Scheduled ${c.id}${c.gm ? " (GM only)" : ""} for ${clockView(due, world.calendar).text}${repeats(c, world.calendar)}: ${c.text}`,
    data: {
      action: "schedule",
      id: c.id,
      due,
      at: c.at,
      gm: c.gm,
      text: c.text,
      ...(c.every === undefined
        ? {}
        : {
            every: c.every,
            ...(c.until === undefined ? {} : { until: c.until }),
            ...(c.left === undefined ? {} : { count: c.left }),
          }),
    },
    state: {
      ...engine,
      schedule: {
        next: input.gm ? next : next + 1,
        ...(input.gm || nextGm > 1
          ? { nextGm: nextGm + (input.gm ? 1 : 0) }
          : {}),
        pending: [...engine.schedule.pending, c],
      },
    },
    output: {
      id: c.id,
      due: clockView(due, world.calendar),
      in: formatDuration(d.minutes, minutesPerDay(world.calendar)),
      ...(c.every === undefined
        ? {}
        : { repeatplan: repeats(c, world.calendar).trim() }),
      at: c.at,
      gm: c.gm,
      ...(c.gm ? {} : { text: c.text }),
      pending: engine.schedule.pending.length + 1,
      openPending:
        engine.schedule.pending.filter((p) => !p.gm).length + (c.gm ? 0 : 1),
    },
  });
}

/** The recurrence of a consequence to schedule, from --every, --until and --count. */
function recurrence(
  input: {
    readonly every?: string | null;
    readonly until?: string | null;
    readonly count?: number | null;
  },
  due: number,
  calendar: CalendarDef | null,
  now: number,
): Pick<Consequence, "every" | "until" | "left"> | Refusal {
  const every = input.every ?? null;
  const until = input.until ?? null;
  const count = input.count ?? null;
  if (every === null) {
    return until !== null || count !== null
      ? refuse("USAGE", "--until and --count go with --every.")
      : {};
  }
  const perDay = minutesPerDay(calendar);
  const e = parseDuration(every, perDay, MAX_JUMP_DAYS);
  if (!e.ok || e.minutes > MAX_EVERY_MINUTES)
    return refuse(
      "BAD_DURATION",
      `--every looks like 30m, 2h, 3d or 1d4h (at most ${MAX_JUMP_DAYS} days).`,
    );
  if (
    count !== null &&
    (!Number.isSafeInteger(count) || count < 1 || count > MAX_OCCURRENCES)
  )
    return refuse(
      "USAGE",
      `--count is a whole number from 1 to ${MAX_OCCURRENCES}.`,
    );
  let last: number | undefined;
  if (until !== null) {
    const at = parseClockDate(until, calendar, now);
    if (at === null)
      return refuse(
        "BAD_DATE",
        `--until “${until}” names no date.`,
        calendar
          ? "Write it as the clock prints it: 14 Sowing year 413 08:00, or day 40."
          : "Write it as day 40 or day 40 08:00.",
      );
    if (at < due)
      return refuse(
        "BAD_DATE",
        "--until comes before the first time it happens (--in).",
      );
    if (at > MAX_CLOCK_MINUTES)
      return refuse(
        "BAD_DATE",
        "--until is further ahead than the clock runs.",
      );
    last = at;
  }
  return {
    every: e.minutes,
    ...(last === undefined ? {} : { until: last }),
    ...(count === null ? {} : { left: count }),
  };
}

/** " every 1d, until …, 3 times": how a consequence repeats, empty for a one-off. */
export const repeats = (c: Consequence, calendar: CalendarDef | null) =>
  c.every === undefined
    ? ""
    : ` every ${formatDuration(c.every, minutesPerDay(calendar))}${c.until === undefined ? "" : `, until ${clockView(c.until, calendar).text}`}${c.left === undefined ? "" : `, ${c.left} time${c.left === 1 ? "" : "s"} left`}`;

/**
 * Cancels a pending consequence. When it is a quest's deadline, the quest lets go of it in the
 * same event (so check does not call it passed), and undo restores both. Without --gm (`gm`), a
 * GM-only one, or any g id, is refused as an unknown id is: the party's reply never tells that
 * one is pending (review m10-fixes-3 P3-3).
 */
export function decideCancel(
  id: string,
  ctx: CommitContext,
  quests: readonly Quest[],
  gm: boolean,
): Plan<CancelOutput> | Refusal {
  const engine = engineOf(ctx);
  const c = engine.schedule.pending.find((p) => p.id === id);
  if (!c || (!gm && (c.gm || id.startsWith("g"))))
    return refuse(
      "UNKNOWN_CONSEQUENCE",
      `No pending consequence has the id “${id}”.`,
      "List them with bardo time schedule --list; a GM-only one, with --list --gm, is cancelled with --cancel <id> --gm.",
    );
  const held = quests.some((q) => q.deadline === id);
  return plan({
    command: "time",
    summary: `Cancelled ${c.id}${c.gm ? " (GM only)" : ""}: ${c.text}`,
    data: { action: "cancel", id: c.id, gm: c.gm },
    changes: held
      ? [
          {
            path: QUESTS_PATH,
            content: serializeQuests(
              quests.map((q) =>
                q.deadline === id ? { ...q, deadline: null } : q,
              ),
            ),
          },
        ]
      : [],
    state: {
      ...engine,
      schedule: {
        ...engine.schedule,
        pending: engine.schedule.pending.filter((p) => p.id !== id),
      },
    },
    output: {
      cancelled: c.id,
      gm: c.gm,
      pending: engine.schedule.pending.length - 1,
      openPending:
        engine.schedule.pending.filter((p) => !p.gm).length - (c.gm ? 0 : 1),
    },
  });
}

/** The pending consequences in time order: GM-only ones only for the GM. */
export function scheduleView(
  engine: EngineState,
  calendar: CalendarDef | null,
  gm: boolean,
) {
  return [...engine.schedule.pending]
    .filter((c) => gm || !c.gm)
    .sort(byDue)
    .map((c) => ({
      id: c.id,
      text: c.text,
      due: clockView(c.due, calendar),
      in: formatDuration(
        Math.max(0, c.due - engine.clock) || 0,
        minutesPerDay(calendar),
      ),
      at: c.at,
      gm: c.gm,
      ...(c.every === undefined
        ? {}
        : { repeatplan: repeats(c, calendar).trim() }),
    }));
}
