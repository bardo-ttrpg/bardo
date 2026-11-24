import type { CampaignConfig } from "../campaign/config.ts";
import { isRefusal, type Refusal, refuse } from "../errors.ts";
import {
  type Consequence,
  type EngineState,
  MAX_CLOCK_MINUTES,
} from "../state.ts";
import { QUESTS_PATH, type Quest, serializeQuests } from "../story/quests.ts";
import { type CalendarDef, minutesPerDay } from "../time/calendar.ts";
import { type ClockView, clockView } from "../time/clock.ts";
import { formatDuration, parseDuration } from "../time/duration.ts";
import { type Fired, passTime, pendingRefusal } from "../time/schedule.ts";
import {
  type EndedSeen,
  endedData,
  endedSummary,
  endedView,
  endedWitnessed,
  endsBy,
  endTimed,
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
  readonly at: string | null;
  readonly gm: boolean;
  readonly text?: string;
  readonly pending: number;
}
export interface CancelOutput {
  readonly cancelled: string;
  readonly gm: boolean;
  readonly pending: number;
}

/** What fired, as the view may see it: GM-only ones left out (only counted), names as known. */
export function firedView(lens: Lens, fired: readonly Fired[]) {
  const shown = fired
    .filter((f) => !f.gm)
    .map((f) => ({
      id: f.id,
      text: f.text,
      place: f.place === null ? null : lens.display(f.place),
      witnesses: f.witnesses.map((w) => lens.display(w)),
    }));
  return { fired: shown, gmFired: fired.length - shown.length };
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
  const { ended, ...rest } = o;
  const shown = ended?.length ? endedView(ended, lens, knew) : [];
  return {
    ...rest,
    ...firedView(lens, o.fired),
    ...(shown.length ? { ended: shown } : {}),
  };
};
export type TimeAdvanceView = ReturnType<typeof timeAdvanceView>;

/** A scheduled consequence as the view may see it: its place named as the view knows it. */
export const scheduledView = (o: ScheduleOutput, lens: Lens) => ({
  ...o,
  at: o.at === null ? null : lens.display(o.at),
});
export type ScheduledView = ReturnType<typeof scheduledView>;

export interface TimeWorld {
  readonly config: CampaignConfig;
  readonly entities: ReadonlyMap<string, Entity>;
  readonly calendar: CalendarDef | null;
  readonly knowledge: (holder: string) => Knowledge;
  readonly session: string | null;
}

const reasonRefusal = (reason: string | null) =>
  reason !== null && !validLine(reason, 200)
    ? refuse("BAD_TEXT", "--reason must be one line of up to 200 characters.")
    : null;

/** What an event stores about the consequences that fired in it. */
export const firedData = (fired: readonly Fired[]) =>
  fired.map((f) => ({
    id: f.id,
    text: f.text,
    gm: f.gm,
    due: f.due,
    at: f.firedAt,
    place: f.place,
    witnesses: f.witnesses,
  }));

export function decideTimeAdvance(
  input: { readonly duration: string; readonly reason: string | null },
  world: TimeWorld,
  ctx: CommitContext,
): Plan<TimeAdvanceOutput> | Refusal {
  const engine = engineOf(ctx);
  const d = parseDuration(input.duration, minutesPerDay(world.calendar));
  if (!d.ok)
    return refuse(
      "BAD_DURATION",
      "The duration looks like 30m, 2h, 3d or 1d4h (at most 100 days).",
    );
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
  const timed = endTimed(engine, endsBy(to), world.entities, passed.changes);
  const ended = endedWitnessed(
    timed.ended,
    world.entities,
    timed.changes,
    world.calendar,
    to,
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
  const shown = `Time passed: ${span}, to ${now.text}${input.reason ? ` (${input.reason})` : ""}`;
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
      ...(ended.length ? { ended: endedData(ended), shown } : {}),
      ...(met.length ? { met } : {}),
    },
    changes: timed.changes,
    state: {
      ...engine,
      clock: to,
      schedule: passed.schedule,
      timers: timed.timers,
      masks: timed.masks,
    },
    output: {
      from,
      to: now,
      minutes: d.minutes,
      duration: span,
      reason: input.reason,
      fired: passed.fired,
      ...(ended.length ? { ended } : {}),
    },
    warnings: passed.warnings,
  });
}

export function decideSchedule(
  input: {
    readonly text: string;
    readonly in: string;
    readonly at: string | null;
    readonly gm: boolean;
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
  const d = parseDuration(input.in, minutesPerDay(world.calendar));
  if (!d.ok)
    return refuse(
      "BAD_DURATION",
      "--in looks like 30m, 2h, 3d or 1d4h (at most 100 days).",
    );
  if (input.at !== null) {
    const e = world.entities.get(input.at);
    if (!e)
      return refuse("UNKNOWN_ENTITY", `Nothing has the id “${input.at}”.`);
    if (e.header.kind !== "place")
      return refuse("NOT_A_PLACE", `“${input.at}” is not a place.`);
  }
  const full = pendingRefusal(engine.schedule.pending);
  if (full) return full;
  const due = engine.clock + d.minutes;
  if (due > MAX_CLOCK_MINUTES)
    return refuse("BAD_DURATION", "That is too far ahead.");
  const c: Consequence = {
    id: `c${engine.schedule.next}`,
    text: input.text,
    due,
    at: input.at,
    gm: input.gm,
    made: ctx.seq,
  };
  return plan({
    command: "time",
    summary: `Scheduled ${c.id}${c.gm ? " (GM only)" : ""} for ${clockView(due, world.calendar).text}: ${c.text}`,
    data: {
      action: "schedule",
      id: c.id,
      due,
      at: c.at,
      gm: c.gm,
      text: c.text,
    },
    state: {
      ...engine,
      schedule: {
        next: engine.schedule.next + 1,
        pending: [...engine.schedule.pending, c],
      },
    },
    output: {
      id: c.id,
      due: clockView(due, world.calendar),
      in: formatDuration(d.minutes, minutesPerDay(world.calendar)),
      at: c.at,
      gm: c.gm,
      ...(c.gm ? {} : { text: c.text }),
      pending: engine.schedule.pending.length + 1,
    },
  });
}

/**
 * Cancels a pending consequence. When it is a quest's deadline, the quest lets go of it in the
 * same event (so check does not call it passed), and undo restores both.
 */
export function decideCancel(
  id: string,
  ctx: CommitContext,
  quests: readonly Quest[] = [],
): Plan<CancelOutput> | Refusal {
  const engine = engineOf(ctx);
  const c = engine.schedule.pending.find((p) => p.id === id);
  if (!c)
    return refuse(
      "UNKNOWN_CONSEQUENCE",
      `No pending consequence has the id “${id}”.`,
      "List them with bardo time schedule --list --gm.",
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
    .sort(
      (a, b) => a.due - b.due || Number(a.id.slice(1)) - Number(b.id.slice(1)),
    )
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
    }));
}
