import { isValidId } from "./campaign/path.ts";
import { isRecord } from "./guards.ts";
import { sha256Hex } from "./hash.ts";
import {
  isEmptySim,
  parseShifts,
  parseSimState,
  type SimState,
} from "./sim/state.ts";
import { MAX_CLOCKS, type ProgressClock, parseClock } from "./story/clocks.ts";
import { MAX_PUZZLES, type Puzzle, parsePuzzle } from "./story/puzzles.ts";
import { COMMENT_MARK, LINE_CONTROL } from "./text.ts";
import {
  MAX_SET_WEATHER,
  parseSetWeather,
  type SetWeather,
} from "./travel/skies.ts";

/** The furthest the world clock may run, in minutes since the campaign's start. */
export const MAX_CLOCK_MINUTES = 1_000_000_000;

export interface Consequence {
  readonly id: string;
  readonly text: string;
  /** The world-clock minute it fires. */
  readonly due: number;
  /** The place whose witnesses see it fire; null: wherever the party stands together then. */
  readonly at: string | null;
  readonly gm: boolean;
  readonly made: number;
  /** A recurring one: minutes between its times, the last minute one may fall on, and how many
   * are left (this one included). `due` is its next time. Absent on a one-off. */
  readonly every?: number;
  readonly until?: number;
  readonly left?: number;
}

/** How many consequences each schedule (the public one, the GM's) may hold pending. */
export const MAX_PENDING = 1000;
/** The longest span between a recurring consequence's occurrences: ten years (MAX_JUMP_DAYS) of
 * the longest day a calendar may have (100 hours). */
export const MAX_EVERY_MINUTES = 3650 * 100 * 60;
/** The most occurrences a recurring consequence may have. */
export const MAX_OCCURRENCES = 100_000;

/**
 * `next` numbers the public consequences (c1, c2); `nextGm` the GM-only ones (g1, g2), absent
 * until the first. A campaign made before numbered both with `next`, and keeps those ids.
 */
export interface Schedule {
  readonly next: number;
  readonly nextGm?: number;
  readonly pending: readonly Consequence[];
}

/** One combatant in turn order. `left` is set once they leave the fight. */
export interface Combatant {
  readonly id: string;
  readonly init: number | null;
  readonly left: { readonly reason: string | null } | null;
  readonly secretInit?: true;
  /** The side they fight on, when the fight has sides. */
  readonly side?: string;
}

export interface Fight {
  readonly started: number;
  readonly startedAt: number;
  readonly round: number;
  readonly current: number;
  readonly turns: number;
  readonly order: readonly Combatant[];
  /** Seconds of rounds not yet added to the clock (a round shorter than a minute), 0 to 59. */
  readonly carry?: number;
}

/**
 * A condition that ends by itself: when the clock reaches `minute`, or when round `round` of the
 * running fight begins (and in any case when that fight ends).
 */
export type Timer = {
  readonly holder: string;
  readonly condition: string;
} & (
  | { readonly minute: number; readonly round?: undefined }
  | { readonly round: number; readonly minute?: undefined }
);

export const MAX_TIMERS = 64;

/**
 * A condition as the party's world has it where a --gm change left the truth otherwise: whether
 * its holder has it, and the clock minute or fight round that ends it there. That world is the
 * campaign as it would stand had no --gm change happened; every player view and every witness
 * reads it in place of the truth (review m9-fixes-2: a player view's output depends only on what
 * the view believes).
 */
export type Mask = {
  readonly holder: string;
  readonly condition: string;
  readonly held: boolean;
} & (
  | { readonly minute?: undefined; readonly round?: undefined }
  | { readonly minute: number; readonly round?: undefined }
  | { readonly round: number; readonly minute?: undefined }
);

export const MAX_MASKS = 64;

/**
 * What learn --condition told of a timed condition: its time left, which the learners now know.
 * Their belief ends when it runs out, as a condition they saw ends on its own time, whatever a
 * later --gm change does to the truth; a change of it they witness first takes them off.
 */
export type Told = {
  readonly holder: string;
  readonly condition: string;
  readonly learners: readonly string[];
} & (
  | { readonly minute: number; readonly round?: undefined }
  | { readonly round: number; readonly minute?: undefined }
);

/** At most this many told times are kept at once; learn --condition refuses one more (TOO_LARGE). */
export const MAX_TOLD = 64;
/** At most this many learners share one told time; learn --condition refuses one more (TOO_LARGE). */
export const MAX_TOLD_LEARNERS = 32;

export interface EngineState {
  readonly clock: number;
  readonly fight: Fight | null;
  readonly schedule: Schedule;
  /** Conditions with a duration; a condition not listed here never ends by itself. */
  readonly timers?: readonly Timer[];
  /** The conditions a --gm change left otherwise than the party's world has them. */
  readonly masks?: readonly Mask[];
  /** The timed conditions learn --condition told of, until their told time runs out. */
  readonly told?: readonly Told[];
  /** The progress clocks (story/clocks.ts). */
  readonly clocks?: readonly ProgressClock[];
  /**
   * How far each exchange rate stands off the pack's (the economy module), per mille, by currency
   * id: the pack is the source of the rates, and the world (module simulation) shifts them. A
   * currency not listed has the pack's rate.
   */
  readonly shifts?: Readonly<Record<string, number>>;
  /** What the world keeps between ticks (module simulation, sim/state.ts). */
  readonly sim?: SimState;
  /** The weather the GM set (travel/skies.ts), oldest first. */
  readonly weather?: readonly SetWeather[];
  /** The last day (0-based) whose supplies a journey spent (travel/supplies.ts). */
  readonly supplied?: number;
  /** The puzzles (story/puzzles.ts). */
  readonly puzzles?: readonly Puzzle[];
}

export const EMPTY_SCHEDULE: Schedule = { next: 1, pending: [] };
export const defaultEngine: EngineState = {
  clock: 0,
  fight: null,
  schedule: EMPTY_SCHEDULE,
};

const CONDITION_NAME = /^[a-z][a-z0-9_-]{0,39}$/;

function parseTimer(x: unknown): Timer | null {
  if (
    !isObj(x) ||
    typeof x.holder !== "string" ||
    !isValidId(x.holder) ||
    typeof x.condition !== "string" ||
    !CONDITION_NAME.test(x.condition)
  )
    return null;
  if (nat(x.minute, MAX_CLOCK_MINUTES) && x.round === undefined)
    return { holder: x.holder, condition: x.condition, minute: x.minute };
  if (nat(x.round) && x.round >= 1 && x.minute === undefined)
    return { holder: x.holder, condition: x.condition, round: x.round };
  return null;
}

function parseMask(x: unknown): Mask | null {
  if (
    !isObj(x) ||
    typeof x.holder !== "string" ||
    !isValidId(x.holder) ||
    typeof x.condition !== "string" ||
    !CONDITION_NAME.test(x.condition) ||
    typeof x.held !== "boolean"
  )
    return null;
  const base = { holder: x.holder, condition: x.condition, held: x.held };
  if (x.minute === undefined && x.round === undefined) return base;
  if (!x.held) return null;
  if (nat(x.minute, MAX_CLOCK_MINUTES) && x.round === undefined)
    return { ...base, minute: x.minute };
  if (nat(x.round) && x.round >= 1 && x.minute === undefined)
    return { ...base, round: x.round };
  return null;
}

function parseTold(x: unknown): Told | null {
  if (
    !isObj(x) ||
    typeof x.holder !== "string" ||
    !isValidId(x.holder) ||
    typeof x.condition !== "string" ||
    !CONDITION_NAME.test(x.condition) ||
    !Array.isArray(x.learners) ||
    x.learners.length === 0 ||
    x.learners.length > MAX_TOLD_LEARNERS ||
    !x.learners.every((l) => typeof l === "string" && isValidId(l))
  )
    return null;
  const base = {
    holder: x.holder,
    condition: x.condition,
    learners: x.learners as string[],
  };
  if (nat(x.minute, MAX_CLOCK_MINUTES) && x.round === undefined)
    return { ...base, minute: x.minute };
  if (nat(x.round) && x.round >= 1 && x.minute === undefined)
    return { ...base, round: x.round };
  return null;
}

const isObj = isRecord;
const isInt = (x: unknown): x is number => Number.isSafeInteger(x);
const nat = (x: unknown, max = Number.MAX_SAFE_INTEGER): x is number =>
  isInt(x) && x >= 0 && x <= max;
const line = (x: unknown, max: number): x is string =>
  typeof x === "string" &&
  x.length > 0 &&
  x.length <= max &&
  x === x.trim() &&
  !LINE_CONTROL.test(x) &&
  !COMMENT_MARK.test(x);

/** A consequence's id: c<N>, or g<N> for a GM-only one. */
export const CONSEQUENCE_ID = /^[cg][1-9]\d{0,8}$/;

function parseConsequence(x: unknown): Consequence | null {
  if (!isObj(x)) return null;
  if (
    typeof x.id !== "string" ||
    !CONSEQUENCE_ID.test(x.id) ||
    (x.id.startsWith("g") && x.gm !== true) ||
    !line(x.text, 500) ||
    !nat(x.due, MAX_CLOCK_MINUTES) ||
    !(x.at === null || (typeof x.at === "string" && isValidId(x.at))) ||
    typeof x.gm !== "boolean" ||
    !nat(x.made)
  )
    return null;
  const recurring =
    x.every !== undefined || x.until !== undefined || x.left !== undefined;
  if (
    recurring &&
    (!nat(x.every, MAX_EVERY_MINUTES) ||
      (x.every as number) < 1 ||
      !(
        x.until === undefined ||
        (nat(x.until, MAX_CLOCK_MINUTES) && (x.until as number) >= x.due)
      ) ||
      !(
        x.left === undefined ||
        (nat(x.left, MAX_OCCURRENCES) && (x.left as number) >= 1)
      ))
  )
    return null;
  return {
    id: x.id,
    text: x.text,
    due: x.due,
    at: x.at,
    gm: x.gm,
    made: x.made,
    ...(recurring
      ? {
          every: x.every as number,
          ...(x.until === undefined ? {} : { until: x.until as number }),
          ...(x.left === undefined ? {} : { left: x.left as number }),
        }
      : {}),
  };
}

function parseCombatant(c: unknown): Combatant | null {
  if (!isObj(c) || typeof c.id !== "string" || !isValidId(c.id)) return null;
  if (!(c.init === null || isInt(c.init))) return null;
  if (!(c.secretInit === undefined || c.secretInit === true)) return null;
  if (
    !(
      c.side === undefined ||
      (typeof c.side === "string" && /^[a-z][a-z0-9_-]{0,31}$/.test(c.side))
    )
  )
    return null;
  const raw = c.left;
  let left: Combatant["left"];
  if (raw === null) left = null;
  else if (isObj(raw) && (raw.reason === null || line(raw.reason, 200)))
    left = { reason: raw.reason };
  else return null;
  return {
    id: c.id,
    init: c.init,
    left,
    ...(c.secretInit === true ? { secretInit: true as const } : {}),
    ...(typeof c.side === "string" ? { side: c.side } : {}),
  };
}

function parseFight(x: unknown): Fight | null {
  if (!isObj(x) || !Array.isArray(x.order) || x.order.length > 64) return null;
  const order: Combatant[] = [];
  for (const c of x.order) {
    const combatant = parseCombatant(c);
    if (combatant === null) return null;
    order.push(combatant);
  }
  if (new Set(order.map((c) => c.id)).size !== order.length) return null;
  if (
    !nat(x.started) ||
    !nat(x.startedAt, MAX_CLOCK_MINUTES) ||
    !nat(x.round) ||
    x.round < 1 ||
    !nat(x.turns) ||
    !nat(x.current) ||
    (order.length > 0 && x.current >= order.length) ||
    !(x.carry === undefined || nat(x.carry, 59))
  )
    return null;
  return {
    started: x.started,
    startedAt: x.startedAt,
    round: x.round,
    current: x.current,
    turns: x.turns,
    order,
    ...(nat(x.carry, 59) && x.carry > 0 ? { carry: x.carry } : {}),
  };
}

/** The engine part of a parsed state.json (or of an undo image); null when it is invalid. */
export function parseEngine(o: unknown): EngineState | null {
  if (!isObj(o) || !nat(o.clock, MAX_CLOCK_MINUTES)) return null;
  const fight =
    o.fight === undefined || o.fight === null ? null : parseFight(o.fight);
  if (o.fight !== undefined && o.fight !== null && fight === null) return null;
  let schedule = EMPTY_SCHEDULE;
  if (o.schedule !== undefined) {
    const s = o.schedule;
    if (!isObj(s) || !nat(s.next) || s.next < 1) return null;
    if (s.nextGm !== undefined && (!nat(s.nextGm) || s.nextGm < 2)) return null;
    if (!Array.isArray(s.pending) || s.pending.length > 2 * MAX_PENDING)
      return null;
    const pending: Consequence[] = [];
    for (const c of s.pending) {
      const p = parseConsequence(c);
      if (!p) return null;
      pending.push(p);
    }
    if (new Set(pending.map((c) => c.id)).size !== pending.length) return null;
    schedule = {
      next: s.next,
      ...(nat(s.nextGm) ? { nextGm: s.nextGm } : {}),
      pending,
    };
  }
  const timers: Timer[] = [];
  if (o.timers !== undefined) {
    if (!Array.isArray(o.timers) || o.timers.length > MAX_TIMERS) return null;
    for (const t of o.timers) {
      const p = parseTimer(t);
      if (!p) return null;
      timers.push(p);
    }
    if (
      new Set(timers.map((t) => `${t.holder}:${t.condition}`)).size !==
      timers.length
    )
      return null;
  }
  const masks: Mask[] = [];
  if (o.masks !== undefined) {
    if (!Array.isArray(o.masks) || o.masks.length > MAX_MASKS) return null;
    for (const m of o.masks) {
      const p = parseMask(m);
      if (!p) return null;
      masks.push(p);
    }
    if (
      new Set(masks.map((m) => `${m.holder}:${m.condition}`)).size !==
      masks.length
    )
      return null;
  }
  const told: Told[] = [];
  if (o.told !== undefined) {
    if (!Array.isArray(o.told) || o.told.length > MAX_TOLD) return null;
    for (const t of o.told) {
      const p = parseTold(t);
      if (!p) return null;
      told.push(p);
    }
  }
  const shifts = o.shifts === undefined ? {} : parseShifts(o.shifts);
  if (shifts === null) return null;
  const sim = o.sim === undefined ? undefined : parseSimState(o.sim);
  if (sim === null) return null;
  const clocks: ProgressClock[] = [];
  if (o.clocks !== undefined) {
    if (!Array.isArray(o.clocks) || o.clocks.length > MAX_CLOCKS) return null;
    for (const c of o.clocks) {
      const p = parseClock(c);
      if (!p) return null;
      clocks.push(p);
    }
    if (new Set(clocks.map((c) => c.id)).size !== clocks.length) return null;
  }
  const weather: SetWeather[] = [];
  if (o.weather !== undefined) {
    if (!Array.isArray(o.weather) || o.weather.length > MAX_SET_WEATHER)
      return null;
    for (const w of o.weather) {
      const p = parseSetWeather(w);
      if (!p) return null;
      weather.push(p);
    }
  }
  if (o.supplied !== undefined && !nat(o.supplied)) return null;
  const puzzles: Puzzle[] = [];
  if (o.puzzles !== undefined) {
    if (!Array.isArray(o.puzzles) || o.puzzles.length > MAX_PUZZLES)
      return null;
    for (const x of o.puzzles) {
      const p = parsePuzzle(x);
      if (!p) return null;
      puzzles.push(p);
    }
    if (new Set(puzzles.map((p) => p.id)).size !== puzzles.length) return null;
  }
  return {
    clock: o.clock,
    fight,
    schedule,
    ...(timers.length ? { timers } : {}),
    ...(masks.length ? { masks } : {}),
    ...(told.length ? { told } : {}),
    ...(clocks.length ? { clocks } : {}),
    ...(Object.keys(shifts).length ? { shifts } : {}),
    ...(weather.length ? { weather } : {}),
    ...(typeof o.supplied === "number" ? { supplied: o.supplied } : {}),
    ...(puzzles.length ? { puzzles } : {}),
    ...(sim === undefined || isEmptySim(sim) ? {} : { sim }),
  };
}

export type EngineFields = {
  readonly clock: number;
  readonly fight?: Fight;
  readonly schedule?: Schedule;
  readonly timers?: readonly Timer[];
  readonly masks?: readonly Mask[];
  readonly told?: readonly Told[];
  readonly clocks?: readonly ProgressClock[];
  readonly shifts?: Readonly<Record<string, number>>;
  readonly weather?: readonly SetWeather[];
  readonly supplied?: number;
  readonly puzzles?: readonly Puzzle[];
  readonly sim?: SimState;
};

/** The canonical JSON of the engine part: the clock, then the fight and schedule if any. */
export function engineFields(e: EngineState): EngineFields {
  return {
    clock: e.clock,
    ...(e.fight ? { fight: e.fight } : {}),
    ...(e.schedule.next !== 1 ||
    e.schedule.nextGm !== undefined ||
    e.schedule.pending.length
      ? { schedule: e.schedule }
      : {}),
    ...(e.timers?.length ? { timers: e.timers } : {}),
    ...(e.masks?.length ? { masks: e.masks } : {}),
    ...(e.told?.length ? { told: e.told } : {}),
    ...(e.clocks?.length ? { clocks: e.clocks } : {}),
    ...(e.shifts && Object.keys(e.shifts).length ? { shifts: e.shifts } : {}),
    ...(e.weather?.length ? { weather: e.weather } : {}),
    ...(e.supplied !== undefined ? { supplied: e.supplied } : {}),
    ...(e.puzzles?.length ? { puzzles: e.puzzles } : {}),
    ...(e.sim === undefined || isEmptySim(e.sim) ? {} : { sim: e.sim }),
  };
}

/**
 * Whether state.json would read back as this engine, unchanged: the store writes no state that
 * fails it, so no command can leave a campaign that every later command refuses (review
 * m10-fixes-3 P1-1).
 */
export function readableEngine(e: EngineState): boolean {
  const fields = engineFields(e);
  const text = JSON.stringify(fields);
  const back = parseEngine(JSON.parse(text));
  return back !== null && JSON.stringify(engineFields(back)) === text;
}

/** A hash of the engine state, as undo images record it. */
export const engineHash = (e: EngineState) =>
  sha256Hex(JSON.stringify(engineFields(e)));

const KNOWN = new Set([
  "bardo",
  "revision",
  "clock",
  "fight",
  "schedule",
  "timers",
  "masks",
  "told",
  "clocks",
  "shifts",
  "weather",
  "supplied",
  "puzzles",
  "sim",
]);

/**
 * state.json's text for a state object: bardo, revision, then the engine fields in canonical
 * order, then any keys a later Bardo added (kept, in their order).
 */
export function stateObject(
  revision: number,
  engine: EngineState,
  rest: Readonly<Record<string, unknown>> = {},
): { bardo: 1; revision: number; clock: number; [key: string]: unknown } {
  const extra = Object.fromEntries(
    Object.entries(rest).filter(([k]) => !KNOWN.has(k)),
  );
  return {
    bardo: 1,
    revision,
    ...engineFields(engine),
    ...extra,
  };
}

export const stateText = (
  revision: number,
  engine: EngineState,
  rest: Readonly<Record<string, unknown>> = {},
) => `${JSON.stringify(stateObject(revision, engine, rest))}\n`;
