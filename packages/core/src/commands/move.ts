import type { CampaignConfig } from "../campaign/config.ts";
import { serializeEntityFile } from "../entity/entityFile.ts";
import { isRefusal, type Refusal, refuse, type Warning } from "../errors.ts";
import { dueOutOfFight } from "../fight/roundsHolder.ts";
import { type Fight, MAX_CLOCK_MINUTES } from "../state.ts";
import { type CalendarDef, minutesPerDay } from "../time/calendar.ts";
import { type ClockView, clockView } from "../time/clock.ts";
import { formatDuration } from "../time/duration.ts";
import { type Fired, passTime, type Whereabouts } from "../time/schedule.ts";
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
import { planRoute } from "../travel/route.ts";
import type { Lens, Shown } from "../views/lens.ts";
import { peopleAt } from "../world/perception.ts";
import {
  effectivePlace,
  followsRoutine,
  routineWhere,
  standingAt,
} from "../world/whereabouts.ts";
import type { CommitContext, Entity, Knowledge } from "../world.ts";
import {
  engineOf,
  type FileWrite,
  type Plan,
  plan,
  validLine,
} from "./plan.ts";
import { firedData, firedView, passedData } from "./time.ts";

interface Moved {
  readonly movers: readonly string[];
  readonly to: string;
  readonly minutes: number;
  readonly clock: ClockView;
  readonly fired: readonly Fired[];
  /** The conditions whose time ran out on the way, and who saw each end (absent when none did). */
  readonly ended?: readonly EndedSeen[];
}
export interface MoveOutput extends Moved {
  readonly from: Readonly<Record<string, string | null>>;
  readonly forced: boolean;
  readonly reason: string | null;
}
export interface TravelLeg {
  readonly from: string;
  readonly to: string;
  readonly minutes: number;
  readonly scaled: number;
  readonly arrive: ClockView;
}
export interface TravelOutput extends Moved {
  readonly from: string;
  readonly by: string | null;
  readonly factor: number;
  readonly legs: readonly TravelLeg[];
}

type Knew = (holder: string, condition: string) => boolean;
const shownEnded = (o: Moved, lens: Lens, knew?: Knew) => {
  const ended = o.ended?.length ? endedView(o.ended, lens, knew) : [];
  return ended.length ? { ended } : {};
};

const movedView = (
  lens: Lens,
  o: Moved & { readonly legs?: readonly TravelLeg[] },
  knew?: Knew,
) => ({
  movers: o.movers.map((m) => lens.display(m)),
  to: lens.display(o.to),
  clock: o.clock,
  ...(o.legs
    ? {
        legs: o.legs.map((l) => ({
          from: lens.display(l.from),
          to: lens.display(l.to),
          minutes: l.scaled,
          arrive: l.arrive,
        })),
      }
    : {}),
  ...firedView(lens, o.fired),
  ...shownEnded(o, lens, knew),
});

/** A move as the view may see it; the conditions that ended, only those it knew of (`knew`) and saw end. */
export const moveView = (o: MoveOutput, lens: Lens, knew?: Knew) => ({
  ...movedView(lens, o, knew),
  minutes: o.minutes,
  forced: o.forced,
  reason: o.reason,
});
export type MoveView = ReturnType<typeof moveView>;

/** A journey as the view may see it; the conditions that ended, only those it knew of (`knew`) and saw end. */
export const travelView = (o: TravelOutput, lens: Lens, knew?: Knew) => ({
  ...movedView(lens, o, knew),
  minutes: o.minutes,
  by: o.by,
  factor: o.factor,
});
export type TravelView = ReturnType<typeof travelView>;

export interface MoveWorld {
  readonly config: CampaignConfig;
  readonly entities: ReadonlyMap<string, Entity>;
  readonly calendar: CalendarDef | null;
  readonly knowledge: (holder: string) => Knowledge;
  readonly session: string | null;
  readonly display?: (id: string) => Shown;
}

const MAX_MOVERS = 32;

const gmDisplay =
  (entities: ReadonlyMap<string, Entity>) =>
  (id: string): Shown => ({ id, name: entities.get(id)?.header.name ?? id });

function moversOf(
  ids: readonly string[],
  entities: ReadonlyMap<string, Entity>,
): Entity[] | Refusal {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return refuse("USAGE", "Name who moves.");
  if (unique.length > MAX_MOVERS)
    return refuse("USAGE", `At most ${MAX_MOVERS} move at once.`);
  const out: Entity[] = [];
  for (const id of unique) {
    const e = entities.get(id);
    if (!e)
      return refuse(
        "UNKNOWN_ENTITY",
        `No character or NPC has the id “${id}”.`,
      );
    if (e.header.kind !== "character" && e.header.kind !== "npc")
      return refuse(
        "NOT_A_CHARACTER",
        `“${id}” is not a character or NPC (a thing moves with whoever carries it).`,
      );
    out.push(e);
  }
  return out;
}

function destination(
  to: string,
  entities: ReadonlyMap<string, Entity>,
): Entity | Refusal {
  const e = entities.get(to);
  if (!e) return refuse("UNKNOWN_ENTITY", `No place has the id “${to}”.`);
  if (e.header.kind !== "place")
    return refuse("NOT_A_PLACE", `“${to}” is not a place.`);
  return e;
}

const arrive = (movers: readonly Entity[], to: string): FileWrite[] =>
  movers.map((m) => ({
    path: m.path,
    content: serializeEntityFile(
      {
        ...m.header,
        at: to,
        ...(m.header.routine !== undefined ? { pinned: true as const } : {}),
      },
      m.body,
    ),
  }));

const startOf = (
  m: Entity,
  world: Pick<MoveWorld, "entities" | "calendar">,
  minute: number,
) =>
  followsRoutine(m)
    ? effectivePlace(m, world.entities, world.calendar, minute)
    : m.header.at;

function underway(
  entities: ReadonlyMap<string, Entity>,
  calendar: CalendarDef | null,
  movers: ReadonlySet<string>,
  legs: readonly { from: string; to: string; leave: number; reach: number }[],
): Whereabouts {
  const others = routineWhere(entities, calendar);
  return (t) => (id) => {
    if (!movers.has(id)) return others(t)(id);
    let at = legs[0]?.from ?? entities.get(id)?.header.at ?? null;
    for (const l of legs) {
      if (t >= l.reach) at = l.to;
      else if (t > l.leave) return null;
      else break;
    }
    return at;
  };
}

/**
 * What the people not among the movers see of a move (a player view's witness line, registry
 * movedSeen): those where some movers set out, as they leave, see those movers leave; those where
 * they arrive, as they come, see them all arrive. Grouped by place, each with who saw it. A party
 * member among them makes it an event the party's view shows (review m10-fixes-5 P2-1), and
 * nothing else of the move: not where the movers came from or went (review m10-fixes-6 P1-1).
 */
const sightsOf = (
  entities: ReadonlyMap<string, Entity>,
  calendar: CalendarDef | null,
  movers: ReadonlyMap<string, string | null>,
  leave: number,
  reach: { readonly at: string; readonly minute: number },
): { by: string[]; movers: string[]; leaves: boolean }[] => {
  const watching = (place: string, minute: number) =>
    peopleAt(place, standingAt(entities, calendar, minute)).filter(
      (id) => !movers.has(id),
    );
  const starts = [...new Set(movers.values())].filter(
    (p): p is string => p !== null,
  );
  const sights = starts.map((at) => ({
    by: watching(at, leave),
    movers: [...movers].filter(([, p]) => p === at).map(([id]) => id),
    leaves: true,
  }));
  sights.push({
    by: watching(reach.at, reach.minute),
    movers: [...movers.keys()],
    leaves: false,
  });
  return sights.filter((x) => x.by.length > 0);
};

/** The fight and the clock a move or a journey starts from. */
const partOf = (
  engine: { readonly fight: Fight | null; readonly clock: number },
  world: Pick<MoveWorld, "calendar">,
) => ({ fight: engine.fight, calendar: world.calendar, clock: engine.clock });

const names = (movers: readonly Entity[]) =>
  movers.map((m) => m.header.name).join(", ");
const nameOf = (entities: ReadonlyMap<string, Entity>, id: string) =>
  entities.get(id)?.header.name ?? id;

export function decideMove(
  input: {
    readonly ids: readonly string[];
    readonly to: string;
    readonly force: boolean;
    readonly reason: string | null;
  },
  world: MoveWorld,
  ctx: CommitContext,
): Plan<MoveOutput> | Refusal {
  if (input.force && input.reason === null)
    return refuse(
      "REASON_REQUIRED",
      'move --force skips the exit check, so it needs --reason "<why>" (a teleport, story fiat).',
    );
  if (input.reason !== null && !validLine(input.reason, 200))
    return refuse(
      "BAD_TEXT",
      "--reason must be one line of up to 200 characters.",
    );
  const movers = moversOf(input.ids, world.entities);
  if (isRefusal(movers)) return movers;
  const place = destination(input.to, world.entities);
  if (isRefusal(place)) return place;
  const show = world.display ?? gmDisplay(world.entities);
  const warnings: Warning[] = [];
  let minutes = 0;
  const from: Record<string, string | null> = {};
  const legOf: Record<string, number> = {};
  const engine0 = engineOf(ctx);
  for (const m of movers) {
    const at = startOf(m, world, engine0.clock);
    from[m.header.id] = at;
    if (at === input.to)
      return refuse(
        "ALREADY_THERE",
        `${show(m.header.id).name} is already at ${show(input.to).name}.`,
      );
    if (input.force) continue;
    const here = at === null ? undefined : world.entities.get(at);
    const exit = here?.header.exits.find((x) => x.to === input.to);
    if (here?.header.kind !== "place" || !exit) {
      const listed = (here?.header.exits ?? [])
        .map((x) => {
          const s = show(x.to);
          return `${s.name}${s.id ? ` [${s.id}]` : ""}${x.minutes === null ? "" : ` (${x.minutes} min)`}`;
        })
        .join(", ");
      return refuse(
        "NO_EXIT",
        `${show(m.header.id).name} cannot go straight to ${show(input.to).name} from ${here ? show(here.header.id).name : "nowhere"}.`,
        here
          ? `Exits: ${listed || "none"}. Use bardo travel for a longer route, or move --force --reason for story fiat.`
          : "They are not at a place: move --force --reason puts them somewhere.",
      );
    }
    legOf[m.header.id] = exit.minutes ?? 0;
    if (exit.minutes !== null) minutes = Math.max(minutes, exit.minutes);
    else if (!warnings.some((w) => w.path === here.path))
      warnings.push({
        path: here.path,
        code: "LEG_TIME_UNKNOWN",
        message: `The exit from ${show(here.header.id).name} to ${show(input.to).name} has no time, so the clock did not move for it. Set its minutes (place-id: minutes) in ${here.path}.`,
      });
  }
  const engine = engineOf(ctx);
  const reach = engine.clock + minutes;
  if (reach > MAX_CLOCK_MINUTES)
    return refuse("BAD_DURATION", "The clock cannot run that far.");
  const ids = new Set(movers.map((m) => m.header.id));
  const others = routineWhere(world.entities, world.calendar);
  const where: Whereabouts = (t) => (id) =>
    !ids.has(id)
      ? others(t)(id)
      : t >= engine.clock + (legOf[id] ?? 0)
        ? input.to
        : t <= engine.clock
          ? (from[id] ?? null)
          : null;
  const passed = passTime(engine, reach, { ...world, where }, ctx);
  if (isRefusal(passed)) return passed;
  const moved = [...arrive(movers, input.to), ...passed.changes];
  // what the move takes out of the fight ends its durations in rounds in it (outOfFight)
  const due = dueOutOfFight(
    engine,
    { ...partOf(engine, world), entities: world.entities },
    {
      ...partOf(engine, world),
      entities: entitiesAfter(world.entities, moved),
      clock: reach,
    },
    endsBy(reach),
  );
  const timed = endTimed(engine, due, world.entities, moved);
  const ended = endedWitnessed(
    timed.ended,
    world.entities,
    timed.changes,
    world.calendar,
    reach,
    world.config.party,
  );
  const met = metOnArrival(
    world.entities,
    timed.changes,
    world.calendar,
    engine.clock,
    reach,
    world.config.party,
    timed.masks,
  );
  const starts = [...new Set(Object.values(from))].map((p) =>
    p === null ? "nowhere" : nameOf(world.entities, p),
  );
  const shown = `${names(movers)} moved from ${starts.join(" and ")} to ${nameOf(world.entities, input.to)}${minutes ? ` (${formatDuration(minutes, minutesPerDay(world.calendar))})` : ""}${input.force ? ` [forced: ${input.reason}]` : input.reason ? ` (${input.reason})` : ""}`;
  return plan({
    command: "move",
    summary: `${shown}${endedSummary(ended, (id) => nameOf(world.entities, id))}`,
    data: {
      movers: [...ids],
      from,
      to: input.to,
      minutes,
      ...passedData(minutes, reach, world.calendar),
      forced: input.force,
      reason: input.reason,
      witnesses: [...ids],
      sights: sightsOf(
        world.entities,
        world.calendar,
        new Map(Object.entries(from)),
        engine.clock,
        { at: input.to, minute: reach },
      ),
      fired: firedData(passed.fired),
      ...(passed.ticked.length ? { ticked: passed.ticked } : {}),
      ...(ended.length ? { ended: endedData(ended), shown } : {}),
      ...(met.length ? { met } : {}),
    },
    changes: timed.changes,
    state: {
      ...engine,
      clock: reach,
      schedule: passed.schedule,
      ...(passed.clocks ? { clocks: passed.clocks } : {}),
      timers: timed.timers,
      masks: timed.masks,
      told: timed.told,
    },
    output: {
      movers: [...ids],
      from,
      to: input.to,
      minutes,
      forced: input.force,
      reason: input.reason,
      clock: clockView(reach, world.calendar),
      fired: passed.fired,
      ...(ended.length ? { ended } : {}),
    },
    warnings: [...warnings, ...passed.warnings],
  });
}

export function decideTravel(
  input: {
    readonly ids: readonly string[];
    readonly to: string;
    readonly by: string | null;
  },
  world: MoveWorld,
  ctx: CommitContext,
): Plan<TravelOutput> | Refusal {
  const movers = moversOf(input.ids, world.entities);
  if (isRefusal(movers)) return movers;
  const place = destination(input.to, world.entities);
  if (isRefusal(place)) return place;
  const show = world.display ?? gmDisplay(world.entities);
  const engine0 = engineOf(ctx);
  const starts = new Set(movers.map((m) => startOf(m, world, engine0.clock)));
  if (starts.size !== 1)
    return refuse(
      "NOT_TOGETHER",
      "The travellers start at different places. Travel with each group, or move them together first.",
    );
  const start = [...starts][0] ?? null;
  const startPlace = start === null ? undefined : world.entities.get(start);
  if (startPlace?.header.kind !== "place")
    return refuse(
      "NO_ROUTE",
      "The travellers are not at a place.",
      "move --force --reason puts them somewhere.",
    );
  const modes = world.config.travel?.modes ?? {};
  let factor = 1;
  if (input.by !== null) {
    const f = Object.hasOwn(modes, input.by) ? modes[input.by] : undefined;
    if (f === undefined)
      return refuse(
        "BAD_INPUT",
        `“${input.by}” is not a travel mode of this campaign.`,
        Object.keys(modes).length
          ? `Modes in bardo.json: ${Object.keys(modes).join(", ")}.`
          : 'Add one to bardo.json: "travel": {"modes": {"foot": 1, "horse": 0.5}}.',
      );
    factor = f;
  }
  const graph = new Map(
    [...world.entities.values()]
      .filter((e) => e.header.kind === "place")
      .map((e) => [e.header.id, e.header.exits] as const),
  );
  const route = planRoute({ from: startPlace.header.id, to: input.to, graph });
  if (!route.ok) {
    if (route.code === "ALREADY_THERE")
      return refuse(
        "ALREADY_THERE",
        `They are already at ${show(input.to).name}.`,
      );
    if (route.code === "LEG_TIME_UNKNOWN") {
      const owner = world.entities.get(route.leg.from);
      const target = show(route.leg.to);
      return refuse(
        "LEG_TIME_UNKNOWN",
        `The leg from ${show(route.leg.from).name} to ${target.name} has no time.`,
        `Set its minutes on ${target.id ? `the exit (${target.id}: <minutes>)` : "that exit"} in ${owner && show(route.leg.from).id ? owner.path : "that place's file"}, then travel.`,
      );
    }
    return refuse(
      "NO_ROUTE",
      `No route of exits leads from ${show(startPlace.header.id).name} to ${show(input.to).name} in 12 legs or fewer.`,
    );
  }
  const engine = engineOf(ctx);
  let raw = 0;
  let leave = engine.clock;
  const legs = route.legs.map((l) => {
    raw += l.minutes;
    const reach = engine.clock + Math.round(raw * factor);
    const leg = {
      from: l.from,
      to: l.to,
      minutes: l.minutes,
      scaled: reach - leave,
      leave,
      reach,
    };
    leave = reach;
    return leg;
  });
  const total = leave - engine.clock;
  if (leave > MAX_CLOCK_MINUTES)
    return refuse("BAD_DURATION", "The clock cannot run that far.");
  const ids = new Set(movers.map((m) => m.header.id));
  const where = underway(world.entities, world.calendar, ids, legs);
  const passed = passTime(engine, leave, { ...world, where }, ctx);
  if (isRefusal(passed)) return passed;
  const moved = [...arrive(movers, input.to), ...passed.changes];
  const due = dueOutOfFight(
    engine,
    { ...partOf(engine, world), entities: world.entities },
    {
      ...partOf(engine, world),
      entities: entitiesAfter(world.entities, moved),
      clock: leave,
    },
    endsBy(leave),
  );
  const timed = endTimed(engine, due, world.entities, moved);
  const ended = endedWitnessed(
    timed.ended,
    world.entities,
    timed.changes,
    world.calendar,
    leave,
    world.config.party,
  );
  const met = metOnArrival(
    world.entities,
    timed.changes,
    world.calendar,
    engine.clock,
    leave,
    world.config.party,
    timed.masks,
  );
  const span = (n: number) =>
    formatDuration(n, minutesPerDay(world.calendar)).replace(/^0m$/, "0 min");
  const legText = legs
    .map(
      (l) =>
        `${nameOf(world.entities, l.from)} to ${nameOf(world.entities, l.to)} ${span(l.scaled)}`,
    )
    .join("; ");
  const shown = `${names(movers)} travelled from ${nameOf(world.entities, startPlace.header.id)} to ${nameOf(world.entities, input.to)}${input.by ? ` by ${input.by}` : ""}, ${legs.length} leg(s), ${span(total)}: ${legText}`;
  return plan({
    command: "travel",
    summary: `${shown}${endedSummary(ended, (id) => nameOf(world.entities, id))}`,
    data: {
      movers: [...ids],
      from: startPlace.header.id,
      to: input.to,
      by: input.by,
      factor,
      legs: legs.map((l) => {
        // the kind of way the leg took, when its exit names one (a deep world's seed writes it)
        const kind = world.entities
          .get(l.from)
          ?.header.exits.find((x) => x.to === l.to)?.kind;
        return {
          from: l.from,
          to: l.to,
          minutes: l.minutes,
          scaled: l.scaled,
          reach: l.reach,
          ...(kind === undefined ? {} : { kind }),
        };
      }),
      minutes: total,
      ...passedData(total, leave, world.calendar),
      witnesses: [...ids],
      sights: sightsOf(
        world.entities,
        world.calendar,
        new Map([...ids].map((id) => [id, startPlace.header.id])),
        engine.clock,
        { at: input.to, minute: leave },
      ),
      fired: firedData(passed.fired),
      ...(passed.ticked.length ? { ticked: passed.ticked } : {}),
      ...(ended.length ? { ended: endedData(ended), shown } : {}),
      ...(met.length ? { met } : {}),
    },
    changes: timed.changes,
    state: {
      ...engine,
      clock: leave,
      schedule: passed.schedule,
      ...(passed.clocks ? { clocks: passed.clocks } : {}),
      timers: timed.timers,
      masks: timed.masks,
      told: timed.told,
    },
    output: {
      movers: [...ids],
      from: startPlace.header.id,
      to: input.to,
      by: input.by,
      factor,
      legs: legs.map((l) => ({
        from: l.from,
        to: l.to,
        minutes: l.minutes,
        scaled: l.scaled,
        arrive: clockView(l.reach, world.calendar),
      })),
      minutes: total,
      clock: clockView(leave, world.calendar),
      fired: passed.fired,
      ...(ended.length ? { ended } : {}),
    },
    warnings: passed.warnings,
  });
}
