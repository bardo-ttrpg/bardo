import type { CampaignConfig } from "../campaign/config.ts";
import { isValidId, MADE_ID, madeId, slugify } from "../campaign/path.ts";
import { type Refusal, refuse, type Warning } from "../errors.ts";
import type { EventLine } from "../log/events.ts";
import type { FactChange } from "../log/factChanges.ts";
import type { EngineState } from "../state.ts";
import {
  clockLine,
  clockValue,
  MAX_CLOCKS,
  MAX_SEGMENTS,
  MIN_SEGMENTS,
  PROGRESS_KEY,
  type ProgressClock,
  validClockName,
} from "../story/clocks.ts";
import type { CalendarDef } from "../time/calendar.ts";
import { minutesPerDay } from "../time/calendar.ts";
import { formatDuration, parseDuration } from "../time/duration.ts";
import type { CommitContext, Entity, Knowledge } from "../world.ts";
import { engineOf, type Noop, type Plan, plan, validLine } from "./plan.ts";
import { type Beliefs, believedAt, type Seen } from "./set.ts";

export interface ClockWorld {
  readonly config: CampaignConfig;
  readonly entities: ReadonlyMap<string, Entity>;
  readonly calendar: CalendarDef | null;
  readonly quests: readonly { readonly id: string }[];
  readonly threads: readonly { readonly id: string }[];
  readonly facts?: ReadonlyMap<string, readonly Seen[]>;
  readonly knowledge?: (holder: string) => Knowledge;
  /** The deep world's polities (rules/world/atlas.md), which a goal clock may belong to as a faction does. */
  readonly polities?: readonly string[];
}

/** Who sees a clock's change: the party, for a public clock's change without --gm; else nobody. */
const seers = (c: ProgressClock, gm: boolean, party: readonly string[]) =>
  c.gm || gm ? [] : [...party];

/** The change of a clock's value as a fact (`<id>#progress`), with what the party believed. */
const progressChange = (
  c: ProgressClock,
  after: number,
  world: ClockWorld,
  seq: number,
): FactChange => {
  const party = world.config.party;
  const beliefs: Beliefs = {
    facts: world.facts ?? new Map(),
    claims: party.flatMap((x) => world.knowledge?.(x).claims ?? []),
  };
  return {
    key: PROGRESS_KEY,
    before: c.value,
    after,
    secret: false,
    believed: believedAt(c.id, PROGRESS_KEY, party, beliefs, seq, c.value),
  };
};

export interface ClockAddInput {
  readonly name: string;
  readonly segments: number;
  readonly id: string | null;
  readonly quest: string | null;
  readonly faction: string | null;
  readonly thread: string | null;
  readonly every: string | null;
  readonly gm: boolean;
  /** An NPC's personal clock toward their goal (module simulation): the GM's alone. */
  readonly npc?: string | null;
  /** The place the NPC's goal takes them, which the world moves them toward. */
  readonly toward?: string | null;
}

/** `bardo clock add`: a clock of 2 to 12 segments, public unless --gm, attached or not. */
export function decideClockAdd(
  input: ClockAddInput,
  world: ClockWorld,
  ctx: CommitContext,
): Plan<ProgressClock> | Refusal {
  const engine = engineOf(ctx);
  const clocks = engine.clocks ?? [];
  if (!validClockName(input.name) || !validLine(input.name, 200))
    return refuse(
      "BAD_TEXT",
      "A clock's name is one line of up to 200 characters.",
    );
  if (
    !Number.isSafeInteger(input.segments) ||
    input.segments < MIN_SEGMENTS ||
    input.segments > MAX_SEGMENTS
  )
    return refuse(
      "BAD_CLOCK",
      `A clock has ${MIN_SEGMENTS} to ${MAX_SEGMENTS} segments.`,
    );
  if (clocks.length >= MAX_CLOCKS)
    return refuse(
      "BAD_CLOCK",
      `A campaign keeps at most ${MAX_CLOCKS} clocks.`,
      "Remove one first: bardo clock remove <id>.",
    );
  if (input.quest !== null && !world.quests.some((q) => q.id === input.quest))
    return refuse("UNKNOWN_QUEST", `No quest has the id “${input.quest}”.`);
  if (
    input.thread !== null &&
    !world.threads.some((t) => t.id === input.thread)
  )
    return refuse("UNKNOWN_THREAD", `No thread has the id “${input.thread}”.`);
  if (
    input.faction !== null &&
    world.entities.get(input.faction)?.header.kind !== "faction" &&
    !(world.polities ?? []).includes(input.faction)
  )
    return refuse(
      "UNKNOWN_FACTION",
      `No faction has the id “${input.faction}”.`,
    );
  let every: number | null = null;
  const npc = input.npc ?? null;
  const toward = input.toward ?? null;
  if (toward !== null && npc === null && input.faction === null)
    return refuse(
      "USAGE",
      "--toward is the place a goal is about: give --npc or --faction too.",
    );
  if (npc !== null) {
    if (!input.gm)
      return refuse(
        "USAGE",
        "An NPC's personal clock is the GM's, as their goal is: add --gm.",
      );
    const e = world.entities.get(npc);
    if (!e) return refuse("UNKNOWN_ENTITY", `Nothing has the id “${npc}”.`);
    if (e.header.kind !== "npc")
      return refuse("NOT_A_CHARACTER", `“${npc}” is not an NPC.`);
  }
  if (toward !== null) {
    const p = world.entities.get(toward);
    if (!p) return refuse("UNKNOWN_ENTITY", `Nothing has the id “${toward}”.`);
    if (p.header.kind !== "place")
      return refuse("NOT_A_PLACE", `“${toward}” is not a place.`);
  }
  if (input.every !== null) {
    const d = parseDuration(input.every, minutesPerDay(world.calendar));
    if (!d.ok || d.minutes < 1)
      return refuse(
        "BAD_DURATION",
        "--every takes a span on the clock, such as 1d or 6h.",
      );
    every = d.minutes;
  }
  // a clock's value is the fact <id>#progress, so a clock and an entity never share an id
  // (review m11 P2-4)
  const taken = new Set(clocks.map((c) => c.id));
  const held = (x: string) => taken.has(x) || world.entities.has(x);
  let id: string;
  if (input.id !== null) {
    if (!isValidId(input.id))
      return refuse("BAD_ID", `“${input.id}” cannot be an id.`);
    if (MADE_ID.test(input.id))
      return refuse(
        "BAD_ID",
        `“${input.id}” ends like the ids Bardo makes (-e<number>): choose another.`,
      );
    if (taken.has(input.id))
      return refuse(
        "CLOCK_EXISTS",
        `A clock already has the id “${input.id}”.`,
      );
    if (world.entities.has(input.id))
      return refuse(
        "ID_TAKEN",
        `The id “${input.id}” is taken.`,
        "Pass --id <other-id>.",
      );
    id = input.id;
  } else {
    // from the event alone, never stepping past ids in use (review m13 P2-2)
    id = madeId(slugify(input.name) ?? "clock", ctx.seq);
    if (held(id))
      return refuse(
        "ID_TAKEN",
        `The id ${id} is held by a file made by hand.`,
        "Pass --id <other-id>.",
      );
  }
  const made: ProgressClock = {
    id,
    name: input.name,
    segments: input.segments,
    value: 0,
    made: ctx.seq,
    ...(input.gm ? { gm: true as const } : {}),
    ...(every === null ? {} : { every, next: engine.clock + every }),
    ...(input.quest === null ? {} : { quest: input.quest }),
    ...(input.faction === null ? {} : { faction: input.faction }),
    ...(input.thread === null ? {} : { thread: input.thread }),
    ...(npc === null ? {} : { npc }),
    ...(toward === null ? {} : { toward }),
  };
  const day = minutesPerDay(world.calendar);
  return plan({
    command: "clock",
    summary: `Clock ${input.name}: ${clockValue(0, input.segments)}${every === null ? "" : `, a segment every ${formatDuration(every, day)}`}${input.gm ? " [GM]" : ""}`,
    data: {
      action: "add",
      id,
      name: input.name,
      segments: input.segments,
      gm: input.gm,
      ...(every === null ? {} : { every }),
      changes: [
        {
          key: PROGRESS_KEY,
          before: null,
          after: 0,
          secret: false,
        } satisfies FactChange,
      ],
      witnesses: input.gm ? [] : [...world.config.party],
    },
    state: { ...engine, clocks: [...clocks, made] },
    output: made,
  });
}

export interface ClockTickOutput {
  readonly clock: ProgressClock;
  readonly before: number;
  readonly filled: boolean;
}

/**
 * `bardo clock tick`: n segments (negative ones take it back). Ticking a full clock refuses; the
 * tick that fills it records the fill, once. A --gm tick, and any tick of a GM clock, teaches
 * nobody: the party keeps the value it last saw.
 */
export function decideClockTick(
  input: {
    readonly id: string;
    readonly n: number;
    readonly reason: string | null;
    readonly gm: boolean;
  },
  world: ClockWorld,
  ctx: CommitContext,
): Plan<ClockTickOutput> | Noop<ClockTickOutput> | Refusal {
  const engine = engineOf(ctx);
  const clocks = engine.clocks ?? [];
  const c = clocks.find((x) => x.id === input.id);
  if (!c) return refuse("UNKNOWN_CLOCK", `No clock has the id “${input.id}”.`);
  if (
    !Number.isSafeInteger(input.n) ||
    input.n === 0 ||
    Math.abs(input.n) > MAX_SEGMENTS
  )
    return refuse(
      "USAGE",
      "A tick is a whole number of segments, such as 1, 2 or -1.",
    );
  if (input.reason !== null && !validLine(input.reason, 200))
    return refuse(
      "BAD_TEXT",
      "--reason must be one line of up to 200 characters.",
    );
  if (input.n > 0 && c.value >= c.segments)
    return refuse(
      "CLOCK_FULL",
      `${c.name} is full (${c.value}/${c.segments}).`,
      "Tick it back with a negative tick (bardo clock tick <id> -1), or remove it.",
    );
  const after = Math.max(0, Math.min(c.segments, c.value + input.n));
  if (after === c.value)
    return { noop: true, output: { clock: c, before: c.value, filled: false } };
  const filled = after === c.segments;
  const { filled: _f, filledAt: _a, ...open } = c;
  const next: ProgressClock = {
    ...(filled ? { ...c, filled: ctx.seq, filledAt: ctx.minute } : open),
    value: after,
    // a clock taken back below full counts its next span from now
    ...(!filled && c.filled !== undefined && c.every !== undefined
      ? { next: ctx.minute + c.every }
      : {}),
  };
  const change = progressChange(c, after, world, ctx.seq);
  return plan({
    command: "clock",
    summary: `${clockLine(c.name, c.value, after, c.segments) ?? c.name}${input.gm || c.gm ? " [GM]" : ""}${input.reason ? ` (${input.reason})` : ""}`,
    data: {
      action: "tick",
      id: c.id,
      name: c.name,
      segments: c.segments,
      n: input.n,
      gm: input.gm,
      ...(c.gm ? { clockGm: true } : {}),
      ...(filled ? { filled: true } : {}),
      reason: input.reason,
      changes: [change],
      witnesses: seers(c, input.gm, world.config.party),
    },
    state: {
      ...engine,
      clocks: clocks.map((x) => (x.id === c.id ? next : x)),
    },
    output: { clock: next, before: c.value, filled },
  });
}

/** `bardo clock remove`. */
export function decideClockRemove(
  input: { readonly id: string },
  _world: ClockWorld,
  ctx: CommitContext,
): Plan<ProgressClock> | Refusal {
  const engine = engineOf(ctx);
  const clocks = engine.clocks ?? [];
  const c = clocks.find((x) => x.id === input.id);
  if (!c) return refuse("UNKNOWN_CLOCK", `No clock has the id “${input.id}”.`);
  return plan({
    command: "clock",
    summary: `Clock removed: ${c.name}${c.gm ? " [GM]" : ""}`,
    data: { action: "remove", id: c.id, name: c.name, gm: c.gm === true },
    state: { ...engine, clocks: clocks.filter((x) => x.id !== c.id) },
    output: c,
  });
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

/**
 * The clocks that tick as the clock runs to `to`, of those `pick` lets through (the caps of the
 * schedule they go through): each one segment for every span of its --every that ends by then,
 * up to full. Returns what ticked and the clocks after.
 */
export function tickClocks(
  clocks: readonly ProgressClock[],
  pick: ReadonlySet<string>,
  to: number,
  party: readonly string[],
  ctx: CommitContext,
): { ticked: Ticked[]; clocks: ProgressClock[] } {
  const ticked: Ticked[] = [];
  const after = clocks.map((c) => {
    if (
      !pick.has(c.id) ||
      c.every === undefined ||
      c.next === undefined ||
      c.next > to ||
      c.value >= c.segments
    )
      return c;
    const spans = Math.floor((to - c.next) / c.every) + 1;
    const value = Math.min(c.segments, c.value + spans);
    const filled = value === c.segments;
    ticked.push({
      id: c.id,
      name: c.name,
      segments: c.segments,
      gm: c.gm === true,
      before: c.value,
      after: value,
      ...(filled ? { filled: true as const } : {}),
      witnesses: c.gm ? [] : [...party],
    });
    return {
      ...c,
      value,
      next: c.next + spans * c.every,
      ...(filled
        ? {
            filled: ctx.seq,
            filledAt: Math.min(to, c.next + (value - c.value - 1) * c.every),
          }
        : {}),
    };
  });
  return { ticked, clocks: after };
}

/** How long a clock may stand full, with nothing done about it, before check asks (CLOCK_STALE): days. */
export const CLOCK_STALE_DAYS = 7;

/**
 * The GM's warnings about clocks, for `check --gm` alone: a clock full for CLOCK_STALE_DAYS of
 * game time or more with no clock command on it since it filled (CLOCK_STALE), and a clock
 * attached to a quest, faction or thread that is gone (CLOCK_DETACHED), and a clock whose id an
 * entity holds too (CLOCK_ID_CLASH).
 */
export function clockWarnings(
  engine: EngineState,
  world: {
    readonly events: readonly EventLine[];
    readonly quests: readonly { readonly id: string }[];
    readonly threads: readonly { readonly id: string }[];
    readonly entities: ReadonlyMap<string, Entity>;
    readonly minutesPerDay: number;
    /** The deep world's polities: a clock may belong to one as to a faction. */
    readonly polities?: readonly string[];
  },
): Warning[] {
  const out: Warning[] = [];
  for (const c of engine.clocks ?? []) {
    // made before ids were one space, or by a hand-made file since (review m11 P2-4)
    if (world.entities.has(c.id))
      out.push({
        code: "CLOCK_ID_CLASH",
        message: `Clock ${c.id} (${c.name}) shares its id with an entity: learn --secret ${c.id}:progress reaches the clock, and tell --about ${c.id} the entity. Give the entity another id in its file (and every reference to it), then run bardo check --accept.`,
      });
    if (
      c.filled !== undefined &&
      c.filledAt !== undefined &&
      engine.clock - c.filledAt >= CLOCK_STALE_DAYS * world.minutesPerDay &&
      !world.events.some(
        (e) =>
          e.seq > (c.filled ?? 0) &&
          e.undoes === null &&
          e.command === "clock" &&
          e.data.id === c.id,
      )
    )
      out.push({
        code: "CLOCK_STALE",
        message: `Clock ${c.id} (${c.name}) has been full for ${CLOCK_STALE_DAYS} days or more and nothing was done: let what it counted toward happen, tick it back, or remove it.`,
      });
    const gone = [
      c.quest !== undefined && !world.quests.some((q) => q.id === c.quest)
        ? `quest ${c.quest}`
        : null,
      c.thread !== undefined && !world.threads.some((t) => t.id === c.thread)
        ? `thread ${c.thread}`
        : null,
      c.faction !== undefined &&
      world.entities.get(c.faction)?.header.kind !== "faction" &&
      !(world.polities ?? []).includes(c.faction)
        ? `faction ${c.faction}`
        : null,
    ].filter((x): x is string => x !== null);
    if (gone.length)
      out.push({
        code: "CLOCK_DETACHED",
        message: `Clock ${c.id} is attached to ${gone.join(" and ")}, which is gone: remove the clock, or add it again attached to what it belongs to.`,
      });
  }
  return out;
}
