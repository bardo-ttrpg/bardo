// Engine-only state: .bardo/state.json. The files are the truth for the world; this holds what
// has no file of its own: the clock (minutes since the campaign started), the fight being
// tracked, and the consequences scheduled to fire. A command that changes it returns the new
// value in its plan; the undo image keeps the value before, so undo restores it.
//
//   {"bardo":1,"revision":12,"clock":485,"fight":{...},"schedule":{...}}
//
// The file is written in one canonical form (keys in this order, the fight and the schedule
// left out while empty), so undo gives back the same bytes, apart from the revision, which
// counts events and always moves forward.
import { isValidId } from "./campaign/path.ts";
import { sha256Hex } from "./hash.ts";

export const MAX_CLOCK = 1_000_000_000; // minutes: about 1,900 years

/** One scheduled consequence (time/schedule.ts). */
export interface Consequence {
  readonly id: string; // c1, c2, ...
  readonly text: string;
  readonly due: number; // clock minute it fires at
  readonly at: string | null; // the place it happens; null: where the party is
  readonly gm: boolean; // GM-only: nobody witnesses it
  readonly made: number; // the event that scheduled it
}

export interface Schedule {
  readonly next: number; // the number of the next consequence id
  readonly pending: readonly Consequence[];
}

/** One combatant in turn order. `left` is set once they leave the fight. */
export interface Combatant {
  readonly id: string;
  readonly init: number | null; // the initiative total, when rolled
  readonly left: { readonly reason: string | null } | null;
  // The initiative roll added a secret stat (review m2 r3 F1): player views hide `init` for the
  // whole fight, whatever the stat has become since. Written only when true.
  readonly secretInit?: true;
}

export interface Fight {
  readonly started: number; // the event that started it
  readonly startedAt: number; // clock minute
  readonly round: number; // 1-based
  readonly current: number; // index into order: whose turn it is
  readonly turns: number; // turns taken so far
  readonly order: readonly Combatant[];
}

export interface EngineState {
  readonly clock: number;
  readonly fight: Fight | null;
  readonly schedule: Schedule;
}

export const EMPTY_SCHEDULE: Schedule = { next: 1, pending: [] };
export const defaultEngine: EngineState = {
  clock: 0,
  fight: null,
  schedule: EMPTY_SCHEDULE,
};

const isObj = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);
const nat = (x: unknown, max = Number.MAX_SAFE_INTEGER): x is number =>
  Number.isSafeInteger(x) && (x as number) >= 0 && (x as number) <= max;
const line = (x: unknown, max: number): x is string =>
  typeof x === "string" &&
  x.length > 0 &&
  x.length <= max &&
  x === x.trim() &&
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are the point
  !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]|<!--|-->/.test(x);

function parseConsequence(x: unknown): Consequence | null {
  if (!isObj(x)) return null;
  if (
    typeof x.id !== "string" ||
    !/^c[1-9]\d{0,8}$/.test(x.id) ||
    !line(x.text, 500) ||
    !nat(x.due, MAX_CLOCK) ||
    !(x.at === null || (typeof x.at === "string" && isValidId(x.at))) ||
    typeof x.gm !== "boolean" ||
    !nat(x.made)
  )
    return null;
  return {
    id: x.id,
    text: x.text,
    due: x.due,
    at: x.at as string | null,
    gm: x.gm,
    made: x.made,
  };
}

function parseFight(x: unknown): Fight | null {
  if (!isObj(x) || !Array.isArray(x.order) || x.order.length > 64) return null;
  const order: Combatant[] = [];
  for (const c of x.order) {
    if (!isObj(c) || typeof c.id !== "string" || !isValidId(c.id)) return null;
    if (!(c.init === null || Number.isSafeInteger(c.init))) return null;
    if (!(c.secretInit === undefined || c.secretInit === true)) return null;
    const left = c.left;
    if (
      !(
        left === null ||
        (isObj(left) && (left.reason === null || line(left.reason, 200)))
      )
    )
      return null;
    order.push({
      id: c.id,
      init: c.init as number | null,
      left: left === null ? null : { reason: left.reason as string | null },
      ...(c.secretInit === true ? { secretInit: true as const } : {}),
    });
  }
  if (new Set(order.map((c) => c.id)).size !== order.length) return null;
  if (
    !nat(x.started) ||
    !nat(x.startedAt, MAX_CLOCK) ||
    !nat(x.round) ||
    (x.round as number) < 1 ||
    !nat(x.turns) ||
    !nat(x.current) ||
    (order.length > 0 && (x.current as number) >= order.length)
  )
    return null;
  return {
    started: x.started,
    startedAt: x.startedAt as number,
    round: x.round as number,
    current: x.current as number,
    turns: x.turns as number,
    order,
  };
}

/** The engine part of a parsed state.json (or of an undo image); null when it is invalid. */
export function parseEngine(o: unknown): EngineState | null {
  if (!isObj(o) || !nat(o.clock, MAX_CLOCK)) return null;
  const fight =
    o.fight === undefined || o.fight === null ? null : parseFight(o.fight);
  if (o.fight !== undefined && o.fight !== null && fight === null) return null;
  let schedule = EMPTY_SCHEDULE;
  if (o.schedule !== undefined) {
    const s = o.schedule;
    if (!isObj(s) || !nat(s.next) || (s.next as number) < 1) return null;
    if (!Array.isArray(s.pending) || s.pending.length > 64) return null;
    const pending: Consequence[] = [];
    for (const c of s.pending) {
      const p = parseConsequence(c);
      if (!p) return null;
      pending.push(p);
    }
    if (new Set(pending.map((c) => c.id)).size !== pending.length) return null;
    schedule = { next: s.next as number, pending };
  }
  return { clock: o.clock as number, fight, schedule };
}

/** The canonical JSON of the engine part: the clock, then the fight and schedule if any. */
export function engineFields(e: EngineState): Record<string, unknown> {
  return {
    clock: e.clock,
    ...(e.fight ? { fight: e.fight } : {}),
    ...(e.schedule.next !== 1 || e.schedule.pending.length
      ? { schedule: e.schedule }
      : {}),
  };
}

/** A hash of the engine state, as undo images record it. */
export const engineHash = (e: EngineState) =>
  sha256Hex(JSON.stringify(engineFields(e)));

const KNOWN = new Set(["bardo", "revision", "clock", "fight", "schedule"]);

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
    ...(engineFields(engine) as { clock: number }),
    ...extra,
  };
}

export const stateText = (
  revision: number,
  engine: EngineState,
  rest: Readonly<Record<string, unknown>> = {},
) => `${JSON.stringify(stateObject(revision, engine, rest))}\n`;
