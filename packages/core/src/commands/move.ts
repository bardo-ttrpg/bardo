import type { CampaignConfig } from "../campaign/config.ts";
import {
  type Exit,
  serializeEntityFile,
  WAY_CROSSINGS,
  type WayCrossing,
  type WayKind,
} from "../entity/entityFile.ts";
import { isRefusal, type Refusal, refuse, type Warning } from "../errors.ts";
import { dueOutOfFight } from "../fight/roundsHolder.ts";
import { isModuleOn } from "../modules/enabled.ts";
import type { SuppliesRule } from "../rules/supplies.ts";
import type { PresentMap } from "../sight/sight.ts";
import { simData, simRecord, simStateOf, type WithSim } from "../sim/output.ts";
import type { SimWorld } from "../sim/tick.ts";
import { type EngineState, type Fight, MAX_CLOCK_MINUTES } from "../state.ts";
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
import { type LegWeather, travelLeg } from "../travel/leg.ts";
import { planRoute } from "../travel/route.ts";
import { skyAt } from "../travel/sky.ts";
import { type SupplySpend, spendSupplies } from "../travel/supplies.ts";
import type { Lens, Shown } from "../views/lens.ts";
import { peopleAt } from "../world/perception.ts";
import { structureOf } from "../world/structure.ts";
import type { WorldData } from "../world/view.ts";
import {
  exitsSeen,
  graphSeen,
  KNOWS_EVERY_WAY,
  seesExit,
  seesPlace,
  type WayKnowledge,
  wayKnowledge,
} from "../world/ways.ts";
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
  /** With the exploration module: the kind of way, its crossing, and the weather it was travelled in. */
  readonly kind?: WayKind;
  readonly crossing?: WayCrossing;
  readonly weather?: LegWeather;
}
export interface TravelOutput extends Moved {
  readonly from: string;
  readonly by: string | null;
  readonly factor: number;
  readonly legs: readonly TravelLeg[];
  /** What it spent of the party's supplies (travel/supplies.ts). */
  readonly supplies?: SupplySpend;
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
          ...(l.kind ? { waykind: l.kind } : {}),
          ...(l.crossing ? { waycrossing: l.crossing } : {}),
          ...(l.weather ? { weather: l.weather } : {}),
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
  // the party's own supplies are the party's to read; anyone else's counters, the GM's
  ...(o.supplies && (o.supplies.party || lens.kind === "gm")
    ? {
        supplySpent: {
          supplyStock: lens.display(o.supplies.stock),
          supplyDays: o.supplies.days.length,
          counters: o.supplies.counters,
        },
      }
    : {}),
});
export type TravelView = ReturnType<typeof travelView>;

export interface MoveWorld {
  readonly config: CampaignConfig;
  readonly entities: ReadonlyMap<string, Entity>;
  readonly calendar: CalendarDef | null;
  readonly knowledge: (holder: string) => Knowledge;
  readonly session: string | null;
  readonly display?: (id: string) => Shown;
  /**
   * The reply is the GM's (--gm-reply): a hidden way a party mover has not discovered refuses
   * with HIDDEN_WAY. In the party's view it reads as no such way at all (world/ways.ts).
   */
  readonly gmView?: boolean;
  /** The world's weather and the pack's travel factors (travel/sky.ts, travel/leg.ts). */
  readonly skies?: WorldData;
  /** The campaign's supplies rule (rules/supplies.ts), which travel spends. */
  readonly supplies?: SuppliesRule | null;
  /**
   * A plan a view makes (a party route): the ways its map holds, as it saw them (playerView/map.ts
   * playerMap), which it plans over instead of the world's (review m14 round 2 P2-3).
   */
  readonly mapWays?: PresentMap["ways"];
  /** The world's ticks (module simulation); absent or null when it is off. */
  readonly sim?: SimWorld | null;
}

/** The routing graph of the ways a map holds, by the place each leaves from. */
const mapGraph = (
  ways: PresentMap["ways"],
  entities: ReadonlyMap<string, Entity>,
): Map<string, readonly Exit[]> => {
  const out = new Map<string, Exit[]>(
    [...entities.values()]
      .filter((e) => e.header.kind === "place")
      .map((e) => [e.header.id, []]),
  );
  for (const w of ways) {
    const kind = typeof w.way === "string" && w.way !== "" ? w.way : undefined;
    const crossing = WAY_CROSSINGS.find((c) => c === w.crossing);
    out.set(w.from, [
      ...(out.get(w.from) ?? []),
      {
        to: w.to,
        minutes: w.minutes,
        ...(kind ? { kind } : {}),
        ...(crossing ? { crossing } : {}),
      },
    ]);
  }
  return out;
};

/** One leg's time (travel/leg.ts travelLeg), in this campaign: its kind, crossing and weather. */
const legTime = (
  world: Pick<MoveWorld, "config" | "skies">,
  engine: EngineState,
  from: string,
  exit: Exit,
  minute: number,
) => {
  const explores = isModuleOn(world.config, "exploration");
  const sky =
    explores && world.skies ? skyAt(world.skies, engine, from, minute) : null;
  return travelLeg({
    exit,
    weather: sky ? { name: sky.name, travelPercent: sky.travelPercent } : null,
    explores,
    ...(world.skies?.pack.travel ? { tuning: world.skies.pack.travel } : {}),
    ...(world.skies ? { routes: structureOf(world.skies.pack).routes } : {}),
  });
};

/** What every party character among `movers` knows of hidden ways (NPCs may take any). */
const moversKnow = (
  movers: readonly Entity[],
  world: Pick<MoveWorld, "config" | "knowledge">,
): WayKnowledge => {
  const party = movers.filter((m) => world.config.party.includes(m.header.id));
  if (party.length === 0) return KNOWS_EVERY_WAY;
  const each = party.map((m) =>
    wayKnowledge(world.knowledge(m.header.id).claims, [m.header.id]),
  );
  return {
    knowsWay: (from, to) => each.every((k) => k.knowsWay(from, to)),
    knowsPlace: (id) => each.every((k) => k.knowsPlace(id)),
  };
};

/** What the view the reply is for knows of hidden ways: the GM every one, the party its characters'. */
const viewKnows = (
  world: Pick<MoveWorld, "config" | "knowledge" | "gmView">,
) =>
  world.gmView
    ? KNOWS_EVERY_WAY
    : wayKnowledge(
        world.config.party.flatMap((id) => world.knowledge(id).claims),
        world.config.party,
      );

/** A secret place a party mover has not discovered: the party reads it as no place at all. */
function hiddenDestination(
  place: Entity,
  know: WayKnowledge,
  world: Pick<MoveWorld, "gmView">,
): Refusal | null {
  if (!seesPlace(new Map([[place.header.id, place]]), place.header.id, know))
    return world.gmView
      ? refuse(
          "HIDDEN_WAY",
          `${place.header.name} is a secret place a party character on the move has not discovered.`,
          `bardo discover ${place.header.id} --by <character> after a check, bardo tell, or move --force --reason for story fiat.`,
        )
      : refuse("UNKNOWN_ENTITY", `No place has the id “${place.header.id}”.`);
  return null;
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

/**
 * The place a command names, as the view may know it: one rule for move, travel and route, run
 * right after the movers and before any other check, so that a secret place no party mover has
 * discovered refuses exactly as an id nothing has does, whatever else is wrong (review m14 P2-3).
 */
function destinationFor(
  to: string,
  know: WayKnowledge,
  world: Pick<MoveWorld, "entities" | "gmView">,
  force = false,
): Entity | Refusal {
  const place = destination(to, world.entities);
  if (isRefusal(place) || force) return place;
  return hiddenDestination(place, know, world) ?? place;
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

/** What a leg of a journey's line says of its way and weather: ` (trail, ford, in rain)`. */
export const legNote = (
  l: Pick<TravelLeg, "kind" | "crossing" | "weather">,
): string => {
  const parts = [
    ...(l.kind ? [l.kind] : []),
    ...(l.crossing ? [l.crossing] : []),
    ...(l.weather && l.weather.travelPercent < 100
      ? [`in ${l.weather.name}`]
      : []),
  ];
  return parts.length ? ` (${parts.join(", ")})` : "";
};

/** A leg's kind of way, crossing and weather, where it has them. */
const wayOf = (l: Pick<TravelLeg, "kind" | "crossing" | "weather">) => ({
  ...(l.kind ? { kind: l.kind } : {}),
  ...(l.crossing ? { crossing: l.crossing } : {}),
  ...(l.weather ? { weather: l.weather } : {}),
});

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
): Plan<WithSim<MoveOutput>> | Refusal {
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
  const know = moversKnow(movers, world);
  const place = destinationFor(input.to, know, world, input.force);
  if (isRefusal(place)) return place;
  const listing = viewKnows(world);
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
    const found = here?.header.exits.find((x) => x.to === input.to);
    // a hidden way a party mover has not discovered is no way in the party's view
    const exit =
      found && here && seesExit(world.entities, here.header.id, found, know)
        ? found
        : undefined;
    if (found && here && !exit && world.gmView)
      return refuse(
        "HIDDEN_WAY",
        `The way from ${show(here.header.id).name} to ${show(input.to).name} is hidden, and a party character on the move has not discovered it.`,
        `bardo discover ${input.to} --by <character> after a check, bardo tell, or move --force --reason for story fiat.`,
      );
    if (here?.header.kind !== "place" || !exit) {
      const listed = exitsSeen(world.entities, here, listing)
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
    const leg = Math.round(
      legTime(world, engine0, here.header.id, exit, engine0.clock).minutes,
    );
    legOf[m.header.id] = leg;
    if (exit.minutes !== null) minutes = Math.max(minutes, leg);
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
      ...simData(passed.sim),
    },
    changes: timed.changes,
    rolls: passed.rolls,
    state: {
      ...engine,
      clock: reach,
      schedule: passed.schedule,
      ...(passed.clocks ? { clocks: passed.clocks } : {}),
      ...simStateOf(passed.sim),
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
      ...(passed.sim ? { sim: simRecord(passed.sim) } : {}),
    },
    warnings: [...warnings, ...passed.warnings],
  });
}

/** A journey planned (planJourney): who goes, from where, by which legs, in how long. */
interface Journey {
  readonly movers: readonly Entity[];
  readonly startPlace: Entity;
  readonly factor: number;
  readonly legs: readonly (TravelLeg & {
    readonly leave: number;
    readonly reach: number;
    /** Route's: no weather was known for this leg (fair assumed). */
    readonly weatherUnknown?: true;
  })[];
  readonly leave: number;
}

/**
 * Plans a journey by the shortest route the travellers know (travel and route): each leg timed by
 * the one per-leg step (travel/leg.ts travelLeg), in the weather `weatherAt` gives for its start
 * place as it starts (`unknown`: none known to the view, fair assumed).
 */
function planJourney(
  input: {
    readonly ids: readonly string[];
    readonly to: string;
    readonly by: string | null;
  },
  world: MoveWorld,
  engine: EngineState,
  weatherAt?: (
    leg: number,
    from: string,
    minute: number,
  ) => LegWeather | null | "unknown",
): Journey | Refusal {
  const movers = moversOf(input.ids, world.entities);
  if (isRefusal(movers)) return movers;
  const know = moversKnow(movers, world);
  const place = destinationFor(input.to, know, world);
  if (isRefusal(place)) return place;
  const show = world.display ?? gmDisplay(world.entities);
  const starts = new Set(movers.map((m) => startOf(m, world, engine.clock)));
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
  // the travellers go only by the ways every party character among them knows (world/ways.ts);
  // a view's plan, only by the ways its map holds
  const seen = graphSeen(world.entities, know);
  const graph = world.mapWays
    ? new Map(
        [...mapGraph(world.mapWays, world.entities)].map(([from, xs]) => [
          from,
          xs.filter(
            (x) =>
              seen.get(from)?.some((y) => y.to === x.to) === true ||
              !world.entities
                .get(from)
                ?.header.exits.some((y) => y.to === x.to),
          ),
        ]),
      )
    : seen;
  const route = planRoute({ from: startPlace.header.id, to: input.to, graph });
  if (
    !route.ok &&
    world.gmView &&
    planRoute({
      from: startPlace.header.id,
      to: input.to,
      graph: graphSeen(world.entities, KNOWS_EVERY_WAY),
    }).ok
  )
    return refuse(
      "HIDDEN_WAY",
      `The only route from ${show(startPlace.header.id).name} to ${show(input.to).name} goes by a hidden way a party character among them has not discovered.`,
      "bardo discover it after a check, bardo tell, or travel the NPCs alone.",
    );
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
  let raw = 0;
  let leave = engine.clock;
  const legs = route.legs.map((l, n) => {
    const exit = graph.get(l.from)?.find((x) => x.to === l.to) ?? {
      to: l.to,
      minutes: l.minutes,
    };
    // each leg in the weather where it starts, as it starts (travel/leg.ts)
    const sky = weatherAt?.(n, l.from, leave);
    const time =
      sky === undefined
        ? legTime(world, engine, l.from, exit, leave)
        : travelLeg({
            exit,
            weather: sky === "unknown" ? null : sky,
            explores: isModuleOn(world.config, "exploration"),
            ...(world.skies?.pack.travel
              ? { tuning: world.skies.pack.travel }
              : {}),
            ...(world.skies
              ? { routes: structureOf(world.skies.pack).routes }
              : {}),
          });
    raw += time.minutes;
    const reach = engine.clock + Math.round(raw * factor);
    const leg = {
      from: l.from,
      to: l.to,
      minutes: l.minutes,
      scaled: reach - leave,
      leave,
      reach,
      arrive: clockView(reach, world.calendar),
      ...(exit.kind ? { kind: exit.kind } : {}),
      ...(exit.crossing ? { crossing: exit.crossing } : {}),
      ...(time.weather ? { weather: time.weather } : {}),
      ...(sky === "unknown" && isModuleOn(world.config, "exploration")
        ? { weatherUnknown: true as const }
        : {}),
    };
    leave = reach;
    return leg;
  });
  return { movers, startPlace, factor, legs, leave };
}

export interface RouteOutput {
  readonly movers: readonly string[];
  readonly from: string;
  readonly to: string;
  readonly by: string | null;
  readonly minutes: number;
  readonly legs: readonly (TravelLeg & { readonly weatherUnknown?: true })[];
}

/**
 * A journey planned and not made (`bardo route`): its legs and their times. The weather a view
 * knows is where its travellers stand now, as they see it (`here`): the first leg is timed in it,
 * every later one in fair weather, marked unknown. The GM's (`here` absent) times each leg in its
 * own weather. Read-only.
 */
export function decideRoute(
  input: {
    readonly ids: readonly string[];
    readonly to: string;
    readonly by: string | null;
  },
  world: MoveWorld,
  engine: EngineState,
  here?: LegWeather | null,
): RouteOutput | Refusal {
  const j = planJourney(
    input,
    world,
    engine,
    here === undefined
      ? undefined
      : (n) => (n === 0 ? (here ?? null) : "unknown"),
  );
  // a player view plans over the party's map (mapWays): no route there is no route the party
  // knows, while travel, over the world, may still find one (#77)
  if (
    isRefusal(j) &&
    j.code === "NO_ROUTE" &&
    j.message.startsWith("No route of exits") &&
    world.mapWays !== undefined
  )
    return refuse(
      "NO_ROUTE",
      `${j.message.replace(/\.$/, "")}, on the party's map.`,
      "The party may not know the way: bardo travel finds one over the world, if there is one.",
    );
  if (isRefusal(j)) return j;
  return {
    movers: j.movers.map((m) => m.header.id),
    from: j.startPlace.header.id,
    to: input.to,
    by: input.by,
    minutes: j.leave - engine.clock,
    legs: j.legs.map(({ leave: _l, reach: _r, ...l }) => l),
  };
}

/** A route as the view names its places. */
export const routeView = (o: RouteOutput, lens: Lens) => ({
  movers: o.movers.map((m) => lens.display(m)),
  from: lens.display(o.from),
  to: lens.display(o.to),
  by: o.by,
  minutes: o.minutes,
  legs: o.legs.map((l) => ({
    from: lens.display(l.from),
    to: lens.display(l.to),
    minutes: l.scaled,
    arrive: l.arrive,
    ...(l.kind ? { waykind: l.kind } : {}),
    ...(l.crossing ? { waycrossing: l.crossing } : {}),
    ...(l.weather ? { weather: l.weather } : {}),
    ...(l.weatherUnknown ? { weatherUnknown: true as const } : {}),
  })),
});
export type RouteView = ReturnType<typeof routeView>;

export function decideTravel(
  input: {
    readonly ids: readonly string[];
    readonly to: string;
    readonly by: string | null;
  },
  world: MoveWorld,
  ctx: CommitContext,
): Plan<WithSim<TravelOutput>> | Refusal {
  const engine = engineOf(ctx);
  const j = planJourney(input, world, engine);
  if (isRefusal(j)) return j;
  const { movers, startPlace, factor, legs } = j;
  const leave = j.leave;
  const total = leave - engine.clock;
  if (leave > MAX_CLOCK_MINUTES)
    return refuse("BAD_DURATION", "The clock cannot run that far.");
  const ids = new Set(movers.map((m) => m.header.id));
  // the party's supplies, spent for each new day the journey touches (travel/supplies.ts)
  const perDay = minutesPerDay(world.calendar);
  const firstDay = Math.floor(engine.clock / perDay);
  const supplies = spendSupplies({
    rule: isModuleOn(world.config, "exploration")
      ? (world.supplies ?? null)
      : null,
    standing: standingAt(world.entities, world.calendar, engine.clock),
    movers: ids,
    party: world.config.party,
    supplied: engine.supplied,
    firstDay,
    lastDay: leave > engine.clock ? Math.floor((leave - 1) / perDay) : firstDay,
    name: (id) => (world.display ?? gmDisplay(world.entities))(id).name,
  });
  const stocked = supplies.stock;
  const entities = stocked
    ? new Map(world.entities).set(stocked.header.id, {
        ...stocked,
        header: {
          ...stocked.header,
          at: world.entities.get(stocked.header.id)?.header.at ?? null,
        },
      })
    : world.entities;
  const goers = movers.map((m) => entities.get(m.header.id) ?? m);
  const where = underway(entities, world.calendar, ids, legs);
  const passed = passTime(engine, leave, { ...world, entities, where }, ctx);
  if (isRefusal(passed)) return passed;
  const stockWrite: FileWrite[] =
    stocked && !ids.has(stocked.header.id)
      ? [
          {
            path: stocked.path,
            content: serializeEntityFile(
              entities.get(stocked.header.id)?.header ?? stocked.header,
              stocked.body,
            ),
          },
        ]
      : [];
  const moved = [...stockWrite, ...arrive(goers, input.to), ...passed.changes];
  const due = dueOutOfFight(
    engine,
    { ...partOf(engine, world), entities },
    {
      ...partOf(engine, world),
      entities: entitiesAfter(entities, moved),
      clock: leave,
    },
    endsBy(leave),
  );
  const timed = endTimed(engine, due, entities, moved);
  const ended = endedWitnessed(
    timed.ended,
    entities,
    timed.changes,
    world.calendar,
    leave,
    world.config.party,
  );
  const met = metOnArrival(
    entities,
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
        `${nameOf(world.entities, l.from)} to ${nameOf(world.entities, l.to)} ${span(l.scaled)}${legNote(l)}`,
    )
    .join("; ");
  const spent = supplies.spent;
  // the party's own supplies are the party's to read; anyone else's counters, the GM's
  const spentText =
    spent?.party === true
      ? `; supplies: ${spent.counters.map((c) => `${c.counter} ${c.before} to ${c.after}`).join(", ")}`
      : "";
  const shown = `${names(movers)} travelled from ${nameOf(world.entities, startPlace.header.id)} to ${nameOf(world.entities, input.to)}${input.by ? ` by ${input.by}` : ""}, ${legs.length} leg(s), ${span(total)}: ${legText}${spentText}`;
  return plan({
    command: "travel",
    summary: `${shown}${endedSummary(ended, (id) => nameOf(world.entities, id))}`,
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
        ...wayOf(l),
      })),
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
      ...(spent ? { supplies: spent } : {}),
      ...simData(passed.sim),
    },
    changes: timed.changes,
    rolls: passed.rolls,
    state: {
      ...engine,
      ...(supplies.supplied === undefined
        ? {}
        : { supplied: supplies.supplied }),
      clock: leave,
      schedule: passed.schedule,
      ...(passed.clocks ? { clocks: passed.clocks } : {}),
      ...simStateOf(passed.sim),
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
        ...wayOf(l),
      })),
      minutes: total,
      clock: clockView(leave, world.calendar),
      fired: passed.fired,
      ...(ended.length ? { ended } : {}),
      ...(spent ? { supplies: spent } : {}),
      ...(passed.sim ? { sim: simRecord(passed.sim) } : {}),
    },
    warnings: [...passed.warnings, ...supplies.warnings],
  });
}
