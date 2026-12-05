import { isValidId } from "../campaign/path.ts";
import { isRecord } from "../guards.ts";
import type { FactChange } from "../log/factChanges.ts";
import { LINE_CONTROL } from "../text.ts";

// the shapes of a quest's and a thread's id (story/quests.ts, story/threads.ts), here so that
// the engine state, which holds clocks, reads them without the story modules
const isQuestId = (s: string) => /^q\d{1,15}(?:-\d{1,3})?$/.test(s);
const isThreadId = (s: string) => /^th\d{1,15}(?:-\d{1,3})?$/.test(s);

/**
 * Progress clocks: a count of filled segments toward something (a ritual, a rival's plan, a
 * deadline). Kept in the engine state (.bardo/state.json) with the schedule, so undo restores
 * them. A clock's value is a fact of the clock (`<id>#progress`), under the belief rule every
 * fact follows: a public clock's changes are the party's to see, but a --gm one; a GM clock's
 * are no player view's.
 */
export interface ProgressClock {
  readonly id: string;
  readonly name: string;
  readonly segments: number;
  readonly value: number;
  /** The event that made it. */
  readonly made: number;
  /** The GM's alone: no player view shows it, counts it or lets it change anything. */
  readonly gm?: true;
  /** It ticks one segment for each span of this many minutes that passes, from `next`. */
  readonly every?: number;
  /** When its next span ends. */
  readonly next?: number;
  readonly quest?: string;
  readonly faction?: string;
  readonly thread?: string;
  /** An NPC's personal clock toward their goal (module simulation): the world ticks it. */
  readonly npc?: string;
  /**
   * The place the goal is about: an NPC's takes them there (the world moves them, a leg a day at
   * most); news of a faction's filled clock starts there.
   */
  readonly toward?: string;
  /**
   * The minute at which an NPC first stood at its goal's place: with the clock full, the goal is
   * finished, and the NPC goes on to its next even when it leaves (#76).
   */
  readonly reached?: number;
  /** The event that filled it, and the minute; absent while it is not full. */
  readonly filled?: number;
  readonly filledAt?: number;
}

/** The fact a clock's value is, as the belief rule keys it: `<id>#progress`. */
export const PROGRESS_KEY = "progress";
export const MIN_SEGMENTS = 2;
export const MAX_SEGMENTS = 12;
/** How many clocks a campaign keeps. */
export const MAX_CLOCKS = 100;
export const MAX_CLOCK_NAME = 200;

export const validClockName = (s: string) =>
  s.trim() !== "" &&
  s === s.trim() &&
  s.length <= MAX_CLOCK_NAME &&
  !LINE_CONTROL.test(s);

const nat = (x: unknown): x is number =>
  typeof x === "number" && Number.isSafeInteger(x) && x >= 0;

/** One clock of a state.json; null when it is not one. */
export function parseClock(x: unknown): ProgressClock | null {
  if (!isRecord(x)) return null;
  const { id, name, segments, value, made } = x;
  if (
    typeof id !== "string" ||
    !isValidId(id) ||
    typeof name !== "string" ||
    !validClockName(name) ||
    !nat(segments) ||
    segments < MIN_SEGMENTS ||
    segments > MAX_SEGMENTS ||
    !nat(value) ||
    value > segments ||
    !nat(made)
  )
    return null;
  const opt = (k: string, ok: (v: unknown) => boolean) =>
    x[k] === undefined ? true : ok(x[k]);
  if (
    !opt("gm", (v) => v === true) ||
    !opt("every", (v) => nat(v) && v > 0) ||
    !opt("next", nat) ||
    (x.every === undefined) !== (x.next === undefined) ||
    !opt("quest", (v) => typeof v === "string" && isQuestId(v)) ||
    !opt("faction", (v) => typeof v === "string" && isValidId(v)) ||
    !opt("thread", (v) => typeof v === "string" && isThreadId(v)) ||
    !opt("npc", (v) => typeof v === "string" && isValidId(v)) ||
    !opt("toward", (v) => typeof v === "string" && isValidId(v)) ||
    (x.toward !== undefined &&
      x.npc === undefined &&
      x.faction === undefined) ||
    !opt("reached", nat) ||
    (x.reached !== undefined &&
      (x.toward === undefined || x.npc === undefined)) ||
    !opt("filled", nat) ||
    !opt("filledAt", nat) ||
    (x.filled === undefined) !== (x.filledAt === undefined) ||
    (x.filled !== undefined && value !== segments)
  )
    return null;
  const pick = <K extends keyof ProgressClock>(k: K) =>
    x[k] === undefined ? {} : { [k]: x[k] };
  return {
    id,
    name,
    segments,
    value,
    made,
    ...pick("gm"),
    ...pick("every"),
    ...pick("next"),
    ...pick("quest"),
    ...pick("faction"),
    ...pick("thread"),
    ...pick("npc"),
    ...pick("toward"),
    ...pick("reached"),
    ...pick("filled"),
    ...pick("filledAt"),
  } as ProgressClock;
}

/** A clock's value in words: `3/6`, `6/6 (full)`. */
export const clockValue = (value: number, segments: number) =>
  `${value}/${segments}${value >= segments ? " (full)" : ""}`;

/**
 * A clock's change as a line, from the value the view believed: `The ritual: 2/6 to 3/6`, or
 * `The ritual: 5/6 to 6/6 (full)`. Null when it reads as no change.
 */
export function clockLine(
  name: string,
  before: number | null,
  after: number,
  segments: number,
): string | null {
  if (before === after) return null;
  return `${name}: ${before === null ? "" : `${before}/${segments} to `}${clockValue(after, segments)}`;
}

/** One clock that ticked as time passed, as the event that passed it records it. */
export interface Ticked {
  readonly id: string;
  readonly name: string;
  readonly segments: number;
  readonly gm: boolean;
  readonly before: number;
  readonly after: number;
  readonly filled?: true;
  /** The party, for a public clock; nobody for a GM clock. */
  readonly witnesses: readonly string[];
}

/** The clocks an event ticked, as its data holds them; [] for one that ticked none. */
export function tickedOf(data: Readonly<Record<string, unknown>>): Ticked[] {
  const t = data.ticked;
  if (!Array.isArray(t)) return [];
  return t.filter(
    (x): x is Ticked =>
      typeof x === "object" &&
      x !== null &&
      typeof x.id === "string" &&
      typeof x.name === "string" &&
      typeof x.segments === "number" &&
      typeof x.before === "number" &&
      typeof x.after === "number" &&
      typeof x.gm === "boolean" &&
      Array.isArray(x.witnesses),
  );
}

/** A tick's change as a fact, for the belief rule (factHistory). */
export const tickChange = (t: Ticked): FactChange => ({
  key: PROGRESS_KEY,
  before: t.before,
  after: t.after,
  secret: false,
});
