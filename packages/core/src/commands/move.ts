// bardo move <ids...> --to <place> [--force --reason] and bardo travel <ids...> --to <place>
// [--by <mode>]: the only way characters change place. Both write the movers' at: lines, let
// the clock run for the time the way takes, and fire what comes due on the way (each mover is
// at the place they left until they arrive, and on the road in between).
//
//   move     one leg: every mover's place must have an exit to the destination (NO_EXIT
//            otherwise, the hint listing the exits); the clock advances by the longest leg,
//            or not at all, with a warning, when a leg has no time. --force skips the exit
//            check for story fiat (a teleport), needs --reason, takes no time, and is flagged.
//   travel   the shortest route by minutes over exits; every leg needs a time
//            (LEG_TIME_UNKNOWN); every mover starts at the same place; a mode from bardo.json
//            ("travel": {"modes": {"horse": 0.5}}) multiplies the minutes.
import type { CampaignConfig } from "../campaign/config.ts";
import { serializeEntityFile } from "../entity/entityFile.ts";
import { isRefusal, type Refusal, refuse, type Warning } from "../errors.ts";
import { MAX_CLOCK } from "../state.ts";
import { type CalendarDef, minutesPerDay } from "../time/calendar.ts";
import { type ClockView, clockView } from "../time/clock.ts";
import { formatDuration } from "../time/duration.ts";
import { type Fired, passTime, type Whereabouts } from "../time/schedule.ts";
import { type Leg, planRoute } from "../travel/route.ts";
import type { Lens, Shown } from "../views/lens.ts";
import {
  effectivePlace,
  followsRoutine,
  routineWhere,
} from "../world/whereabouts.ts";
import type { CommitContext, Entity, Knowledge } from "../world.ts";
import {
  engineOf,
  type FileWrite,
  type Plan,
  plan,
  validLine,
} from "./plan.ts";
import { firedData, firedView } from "./time.ts";

/** What a move or travel did: who went where, the clock after, and what fired on the way. */
interface Moved {
  readonly movers: readonly string[];
  readonly to: string;
  readonly minutes: number;
  readonly clock: ClockView;
  readonly fired: readonly Fired[];
}
export interface MoveOutput extends Moved {
  // Where each mover was (null: nowhere).
  readonly from: Readonly<Record<string, string | null>>;
  readonly forced: boolean;
  readonly reason: string | null;
}
export interface TravelLeg {
  readonly from: string;
  readonly to: string;
  readonly minutes: number;
  // The leg's minutes in the travel mode.
  readonly scaled: number;
  readonly arrive: ClockView;
}
export interface TravelOutput extends Moved {
  readonly from: string;
  readonly by: string | null;
  readonly factor: number;
  readonly legs: readonly TravelLeg[];
}

/** What a move or travel shows: names as the view knows them, GM-only consequences left out. */
const movedView = (
  lens: Lens,
  o: Moved & { readonly legs?: readonly TravelLeg[] },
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
});

export const moveView = (o: MoveOutput, lens: Lens) => ({
  ...movedView(lens, o),
  minutes: o.minutes,
  forced: o.forced,
  reason: o.reason,
});
export type MoveView = ReturnType<typeof moveView>;

export const travelView = (o: TravelOutput, lens: Lens) => ({
  ...movedView(lens, o),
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
  // How refusals name places and people: the party view (the player may read them).
  readonly display?: (id: string) => Shown;
}

const MAX_MOVERS = 32;

/** Names without a lens (tests, the GM). The CLI passes the party view's display. */
const gmDisplay =
  (entities: ReadonlyMap<string, Entity>) =>
  (id: string): Shown => ({ id, name: entities.get(id)?.header.name ?? id });

/** The movers, checked: distinct characters or NPCs that exist. */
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

/**
 * Writes each mover's new at: line. An NPC that has a routine is pinned there: it stays until
 * `bardo world routine <npc> --resume` sends it back to its day.
 */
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

/** Where each mover stands when it sets out: its routine place, unless it is pinned. */
const startOf = (
  m: Entity,
  world: Pick<MoveWorld, "entities" | "calendar">,
  minute: number,
) =>
  followsRoutine(m)
    ? effectivePlace(m, world.entities, world.calendar, minute)
    : m.header.at;

/**
 * Who is where while movers cross `legs` (departure and arrival minutes of each): before a leg
 * they are at its start, after it at its end, and on the road (nowhere) in between.
 */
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
  // Each mover's own leg time: they arrive when their leg ends, while the clock runs for the
  // longest leg (review m2 F7).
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
  if (reach > MAX_CLOCK)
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
  const starts = [...new Set(Object.values(from))].map((p) =>
    p === null ? "nowhere" : nameOf(world.entities, p),
  );
  return plan({
    command: "move",
    summary: `${names(movers)} moved from ${starts.join(" and ")} to ${nameOf(world.entities, input.to)}${minutes ? ` (${formatDuration(minutes, minutesPerDay(world.calendar))})` : ""}${input.force ? ` [forced: ${input.reason}]` : input.reason ? ` (${input.reason})` : ""}`,
    data: {
      movers: [...ids],
      from,
      to: input.to,
      minutes,
      forced: input.force,
      reason: input.reason,
      witnesses: [...ids],
      fired: firedData(passed.fired),
    },
    changes: [...arrive(movers, input.to), ...passed.changes],
    state: { ...engine, clock: reach, schedule: passed.schedule },
    output: {
      movers: [...ids],
      from,
      to: input.to,
      minutes,
      forced: input.force,
      reason: input.reason,
      clock: clockView(reach, world.calendar),
      fired: passed.fired,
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
  // Arrival times are rounded once, on the running total, so the clock moves by exactly the
  // route's minutes times the mode's factor (rounded to the minute).
  let raw = 0;
  let leave = engine.clock;
  const legs = route.legs.map((l: Leg) => {
    raw += l.minutes as number;
    const reach = engine.clock + Math.round(raw * factor);
    const leg = {
      from: l.from,
      to: l.to,
      minutes: l.minutes as number,
      scaled: reach - leave,
      leave,
      reach,
    };
    leave = reach;
    return leg;
  });
  const total = leave - engine.clock;
  if (leave > MAX_CLOCK)
    return refuse("BAD_DURATION", "The clock cannot run that far.");
  const ids = new Set(movers.map((m) => m.header.id));
  const where = underway(world.entities, world.calendar, ids, legs);
  const passed = passTime(engine, leave, { ...world, where }, ctx);
  if (isRefusal(passed)) return passed;
  const span = (n: number) =>
    formatDuration(n, minutesPerDay(world.calendar)).replace(/^0m$/, "0 min");
  const legText = legs
    .map(
      (l) =>
        `${nameOf(world.entities, l.from)} to ${nameOf(world.entities, l.to)} ${span(l.scaled)}`,
    )
    .join("; ");
  return plan({
    command: "travel",
    summary: `${names(movers)} travelled from ${nameOf(world.entities, startPlace.header.id)} to ${nameOf(world.entities, input.to)}${input.by ? ` by ${input.by}` : ""}, ${legs.length} leg(s), ${span(total)}: ${legText}`,
    data: {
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
        reach: l.reach,
      })),
      minutes: total,
      witnesses: [...ids],
      fired: firedData(passed.fired),
    },
    changes: [...arrive(movers, input.to), ...passed.changes],
    state: { ...engine, clock: leave, schedule: passed.schedule },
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
    },
    warnings: passed.warnings,
  });
}
