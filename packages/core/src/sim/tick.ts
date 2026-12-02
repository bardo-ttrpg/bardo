import type { FileWrite, RollDraft } from "../commands/plan.ts";
import {
  type EncounterCheck,
  type EncounterResult,
  type EncounterWorld,
  makeChecks,
} from "../encounters/encounter.ts";
import type { Exit } from "../entity/entityFile.ts";
import { serializeEntityFile } from "../entity/entityFile.ts";
import type { Attitude } from "../playerView/bonds.ts";
import type { EngineState } from "../state.ts";
import type { ProgressClock } from "../story/clocks.ts";
import { type CalendarDef, minutesPerDay } from "../time/calendar.ts";
import { clockView } from "../time/clock.ts";
import type { Firing, Whereabouts } from "../time/schedule.ts";
import type { EconomyProfile } from "../world/economy.ts";
import type { WorldPack } from "../world/pack.ts";
import type { Entity } from "../world.ts";
import { CHRONICLE_PATH, chronicleWith } from "./chronicle.ts";
import { type TickDice, tickDice, tickRoll, tickRollId } from "./dice.ts";
import { factionsTick } from "./factions.ts";
import { npcsTick } from "./npcs.ts";
import { rateResults, ratesTick } from "./rates.ts";
import {
  MAX_RESULTS,
  type SimChange,
  type TickKind,
  type TickResult,
} from "./results.ts";
import { rumourDays, rumoursTick } from "./rumours.ts";
import { type Rumour, type SimState, simState } from "./state.ts";
import { stockTick } from "./stock.ts";
import type { SimTuning } from "./tuning.ts";

/** Daily ticks one event runs one by one; the rest of a longer jump is one summed tick at its last day. */
export const MAX_DAILY_TICKS = 100;

/** The markets the world keeps stock for: the economy module on, a seeded world with markets. */
export interface SimMarkets {
  readonly pack: WorldPack;
  readonly markets: readonly EconomyProfile[];
  /** The currencies besides the base, whose rates drift. */
  readonly currencies: readonly string[];
}

/** What a tick reads besides the engine state and the entities (the CLI loads it, the module on). */
export interface SimWorld {
  /** The campaign's seed: the world's, else one made from the campaign's name. */
  readonly seed: string;
  readonly tuning: SimTuning;
  readonly calendar: CalendarDef | null;
  /** The factions module is on: factions advance their clocks. */
  readonly factions: boolean;
  readonly markets: SimMarkets | null;
  /** The encounters module is on: an NPC's leg gets an off-screen check. */
  readonly encounters: EncounterWorld | null;
  /** rules/world/chronicle.md as it is (null: none yet). */
  readonly chronicle: string | null;
  /**
   * How the party knows an entity a rumour names, as plain words every hearer is told: a
   * faction or place by the name the party's view shows (its shown-as until learned), null for
   * one the party does not know. Absent: nobody is named (review m16 P2-3).
   */
  readonly named?: (id: string) => string | null;
  /** A deep world's polities (with the factions module), which work toward goals as factions do. */
  readonly polities?: readonly {
    readonly id: string;
    readonly name: string;
    /** How many regions it holds. */
    readonly regions: number;
  }[];
  /** The atlas's relations between polities. */
  readonly relations?: readonly {
    readonly a: string;
    readonly b: string;
    readonly attitude: Attitude;
  }[];
}

/** One tick as the rules see it: what they read, and what they change as they go. */
export interface Tick {
  readonly w: SimWorld;
  readonly seq: number;
  /** The day (0-based) it runs for; a summed tick's last day. */
  readonly day: number;
  /** How many days it stands for: 1, or a summed tick's. */
  readonly days: number;
  readonly minute: number;
  readonly dice: TickDice;
  readonly entities: ReadonlyMap<string, Entity>;
  /** The places' ways, by place. */
  readonly graph: ReadonlyMap<string, readonly Exit[]>;
  /** Where each NPC the ticks moved stands now. */
  readonly at: Map<string, string | null>;
  /** Places no tick moves anyone into or out of: where the party stands as the event begins or ends. */
  readonly still: ReadonlySet<string>;
  /** NPCs the event itself moves, or who are in a fight: no tick moves them. */
  readonly busy: ReadonlySet<string>;
  clocks: ProgressClock[];
  readonly stock: Record<string, Record<string, number>>;
  readonly shifts: Record<string, number>;
  rumours: Rumour[];
  /** Records a result; its id (empty past MAX_RESULTS, when only its count is kept). */
  readonly add: (r: {
    readonly kind: TickKind;
    readonly text: string;
    readonly notable?: boolean;
    readonly changes: readonly SimChange[];
  }) => string;
  readonly arrivals: Firing[];
  readonly checks: EncounterCheck[];
  readonly moves: { who: string; to: string; minute: number }[];
  readonly perDay: number;
  /** When a rumour reaches each place (sim/rumours.ts rumourDays), worked out once per event. */
  readonly reach: (
    r: Rumour,
  ) => ReadonlyMap<string, { day: number; d100: number }>;
  /** Whether anyone stands at a place at a minute (the ticks' moves included). */
  readonly heard: (place: string, minute: number) => boolean;
}

export interface SimRun {
  readonly clocks: readonly ProgressClock[];
  readonly sim: SimState;
  readonly shifts: Readonly<Record<string, number>>;
  readonly changes: readonly FileWrite[];
  /** Rumours reaching places, fired with the event's consequences. */
  readonly arrivals: readonly Firing[];
  readonly rolls: readonly RollDraft[];
  readonly results: readonly TickResult[];
  /** Results past MAX_RESULTS: counted, not listed. */
  readonly more: number;
  readonly encounters: readonly EncounterResult[];
  /** The days crossed (the ticks run), the first and last of them. */
  readonly days: number;
  readonly first: number;
  readonly last: number;
  /** Where the NPCs the ticks moved stood when, for who witnesses what fires after. */
  readonly moves: readonly { who: string; to: string; minute: number }[];
}

const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The ways of every place, for routes and for rumours. */
export const placeGraph = (entities: ReadonlyMap<string, Entity>) =>
  new Map(
    [...entities.values()]
      .filter((e) => e.header.kind === "place")
      .map((e) => [e.header.id, e.header.exits] as const),
  );

/** The ticks an advance from `from` to `to` runs: each day crossed, past MAX_DAILY_TICKS summed. */
export function tickDays(
  from: number,
  to: number,
  perDay: number,
): { day: number; days: number }[] {
  const d0 = Math.floor(from / perDay);
  const d1 = Math.floor(to / perDay);
  if (d1 <= d0) return [];
  const daily = Math.min(d1 - d0, MAX_DAILY_TICKS);
  const out = Array.from({ length: daily }, (_, i) => ({
    day: d0 + 1 + i,
    days: 1,
  }));
  if (d1 - d0 > daily) out.push({ day: d1, days: d1 - d0 - daily });
  return out;
}

/**
 * The world moving on its own from the engine's clock to `to` (ADR 0006): one tick for each day
 * crossed, in order, each a pure step of the state, its dice from the seed and the day. Null when
 * no day is crossed. It decides nothing a player view reads: its results are the GM's, and the
 * party perceives them only through perceive (a rumour arriving where one stands, or what one
 * finds where it goes); no tick moves anyone into or out of where the party stands.
 */
export function runTicks(input: {
  readonly engine: EngineState;
  readonly to: number;
  readonly entities: ReadonlyMap<string, Entity>;
  readonly party: readonly string[];
  readonly where: Whereabouts;
  readonly w: SimWorld;
  readonly seq: number;
}): SimRun | null {
  const { engine, to, entities, party, where, w, seq } = input;
  const perDay = minutesPerDay(w.calendar);
  const ticks = tickDays(engine.clock, to, perDay);
  if (ticks.length === 0) return null;
  const before = where(engine.clock);
  const after = where(to);
  const still = new Set(
    party.flatMap((id) =>
      [before(id), after(id), entities.get(id)?.header.at ?? null].filter(
        (p): p is string => p !== null,
      ),
    ),
  );
  const inFight = new Set(engine.fight?.order.map((c) => c.id) ?? []);
  const busy = new Set(
    [...entities.keys()].filter(
      (id) => inFight.has(id) || before(id) !== after(id),
    ),
  );
  const graph = placeGraph(entities);
  const reaches = new Map<string, Map<string, { day: number; d100: number }>>();
  const reach = (r: Rumour) => {
    let m = reaches.get(r.id);
    if (!m) {
      m = rumourDays(
        r,
        graph,
        w.seed,
        w.tuning.rumourChance,
        w.tuning.rumourDays,
      );
      reaches.set(r.id, m);
    }
    return m;
  };
  const persons = [...entities.values()]
    .filter((e) => e.header.kind === "character" || e.header.kind === "npc")
    .map((e) => e.header.id);
  // who stands where at a minute, as the ticks have moved them so far
  const occupied = new Map<string, Set<string>>();
  const heard = (place: string, minute: number) => {
    const key = `${minute}:${state.moves.length}`;
    let at = occupied.get(key);
    if (!at) {
      const now = whereWithMoves(where, state.moves)(minute);
      at = new Set(persons.flatMap((id) => now(id) ?? []));
      occupied.set(key, at);
    }
    return at.has(place);
  };
  const results: TickResult[] = [];
  let more = 0;
  const rolls: RollDraft[] = [];
  const encounters: EncounterResult[] = [];
  const state = {
    clocks: [...(engine.clocks ?? [])],
    stock: Object.fromEntries(
      Object.entries(engine.sim?.stock ?? {}).map(([m, g]) => [m, { ...g }]),
    ) as Record<string, Record<string, number>>,
    shifts: { ...(engine.shifts ?? {}) } as Record<string, number>,
    rumours: [...(engine.sim?.rumours ?? [])],
    at: new Map<string, string | null>(),
    arrivals: [] as Firing[],
    moves: [] as { who: string; to: string; minute: number }[],
  };
  for (const { day, days } of ticks) {
    const dice = tickDice(w.seed, day);
    const t: Tick = {
      w,
      seq,
      day,
      days,
      minute: day * perDay,
      dice,
      entities,
      graph,
      at: state.at,
      still,
      busy,
      clocks: state.clocks,
      stock: state.stock,
      shifts: state.shifts,
      rumours: state.rumours,
      add: (r) => {
        if (results.length >= MAX_RESULTS) {
          more++;
          return "";
        }
        const id = `w${seq}-${results.length + more + 1}`;
        results.push({
          id,
          day,
          kind: r.kind,
          text: r.text,
          ...(r.notable ? { notable: true as const } : {}),
          changes: r.changes,
        });
        return id;
      },
      arrivals: state.arrivals,
      checks: [],
      moves: state.moves,
      perDay,
      reach,
      heard,
    };
    factionsTick(t);
    npcsTick(t);
    stockTick(t);
    ratesTick(t);
    rumoursTick(t);
    state.clocks = t.clocks;
    state.rumours = t.rumours;
    const roll = tickRoll(
      dice,
      seq,
      rolls.length,
      `world tick, day ${day + 1}${days > 1 ? ` (${days} days)` : ""}`,
    );
    if (roll) rolls.push(roll);
    if (w.encounters && t.checks.length) {
      const made = makeChecks(
        t.checks,
        w.encounters,
        seq,
        0,
        dice.for("encounters").rng,
      );
      // the checks' dice join the world's own id space
      const ids = new Map<string, string>();
      for (const x of made.rolls) {
        const id = tickRollId(seq, rolls.length);
        ids.set(x.id, id);
        rolls.push({ ...x, id, seeded: true as const });
      }
      for (const e0 of made.results) {
        const e = { ...e0, roll: ids.get(e0.roll) ?? e0.roll };
        encounters.push(e);
        t.add({
          kind: "encounter",
          text: `Off screen at ${nameOf(entities, e.place)}: ${e.table} ${e.total}/${e.chance}${e.hit ? `, ${e.entry ?? "an encounter"}` : ", nothing"}`,
          changes: [],
        });
      }
    }
  }
  const last = ticks.at(-1)?.day ?? 0;
  for (const r of rateResults(engine.shifts ?? {}, state.shifts, w)) {
    const id =
      results.length >= MAX_RESULTS
        ? ""
        : `w${seq}-${results.length + more + 1}`;
    if (id === "") more++;
    else results.push({ id, day: last, ...r });
  }
  const changes: FileWrite[] = [];
  for (const id of [...state.at.keys()].sort(byId)) {
    const e = entities.get(id);
    const now = state.at.get(id) ?? null;
    if (!e || now === e.header.at) continue;
    changes.push({
      path: e.path,
      content: serializeEntityFile({ ...e.header, at: now }, e.body),
    });
  }
  const chronicle = chronicleWith(
    w.chronicle,
    results,
    (day) => clockView(day * perDay, w.calendar).text,
  );
  if (chronicle !== null)
    changes.push({ path: CHRONICLE_PATH, content: chronicle });
  return {
    clocks: state.clocks,
    sim: simState(state.stock, state.rumours),
    shifts: Object.fromEntries(
      Object.entries(state.shifts)
        .filter(([, n]) => n !== 0)
        .sort(([a], [b]) => byId(a, b)),
    ),
    changes,
    arrivals: state.arrivals,
    rolls,
    results,
    more,
    encounters,
    days: Math.floor(to / perDay) - Math.floor(engine.clock / perDay),
    first: ticks[0]?.day ?? 0,
    last,
    moves: state.moves,
  };
}

/** An entity's name, or its id: the GM's words, for results. */
export const nameOf = (entities: ReadonlyMap<string, Entity>, id: string) =>
  entities.get(id)?.header.name ?? id;

/**
 * Whereabouts with the ticks' moves: an NPC a tick moved stands where it went from the minute it
 * went, so a rumour arriving later is heard by whoever is there by then.
 */
export const whereWithMoves =
  (
    where: Whereabouts,
    moves: readonly { who: string; to: string; minute: number }[],
  ): Whereabouts =>
  (minute) => {
    const base = where(minute);
    const latest = new Map<string, string>();
    for (const m of moves) if (m.minute <= minute) latest.set(m.who, m.to);
    return (id) => latest.get(id) ?? base(id);
  };
