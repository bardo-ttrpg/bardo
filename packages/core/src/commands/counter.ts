import type { Defeat } from "../campaign/config.ts";
import {
  CONDITION,
  isManagedKey,
  MAX_CONDITIONS,
  serializeEntityFile,
  validKey,
} from "../entity/entityFile.ts";
import { type Refusal, refuse, type Warning } from "../errors.ts";
import { leaveFight, oneSideLeft } from "../fight/tracker.ts";
import { durationText, parseDurationText } from "../rules/effects.ts";
import { MAX_CLOCK_MINUTES, MAX_TIMERS, type Timer } from "../state.ts";
import { parseDuration } from "../time/duration.ts";
import { dropTimer, setTimer, timerOf } from "../time/timers.ts";
import { HIDDEN, type Hidden, type Lens } from "../views/lens.ts";
import type { CommitContext, Entity } from "../world.ts";
import { engineOf, type Noop, type Plan, plan, validLine } from "./plan.ts";

export const MAX_COUNTER = 1_000_000_000;

const isPerson = (e: Entity) =>
  e.header.kind === "character" || e.header.kind === "npc";

export interface CounterOutput {
  readonly id: string;
  readonly counter: string;
  readonly before: number | null;
  readonly after: number;
  readonly delta: number;
  readonly atOrBelowZero: boolean;
  readonly reason: string | null;
  readonly secret: boolean;
  /** The campaign's defeat rule took them out of the running fight (combat.defeat). */
  readonly defeated?: true;
}

/**
 * A counter change as the view may see it: the entity named as the view knows it, and a counter
 * that is also under secret: with no value at all (review m2 F5). Whether it reached 0 is then
 * unknown, null: never the string [hidden], which would read as a yes (review m2 r2 R7).
 */
export function counterView(o: CounterOutput, lens: Lens) {
  const who = lens.display(o.id);
  const values: {
    before?: Hidden;
    after?: Hidden;
    delta?: Hidden;
    atOrBelowZero?: null;
  } = o.secret
    ? { before: HIDDEN, after: HIDDEN, delta: HIDDEN, atOrBelowZero: null }
    : {};
  return { ...o, ...values, id: who.id, name: who.name };
}
export type CounterView = ReturnType<typeof counterView>;

export interface ConditionOutput {
  readonly id: string;
  readonly condition: string;
  readonly op: "add" | "remove";
  readonly conditions: readonly string[];
  /** How long the condition added lasts (`2r`, `10m`), when it has a duration. */
  readonly lasts?: string;
}

/** A condition change as the view may see it: the entity named as the view knows it. */
export function conditionView(o: ConditionOutput, lens: Lens) {
  const who = lens.display(o.id);
  return { ...o, id: who.id, name: who.name };
}
export type ConditionView = ReturnType<typeof conditionView>;

export function decideCounter(
  input: {
    readonly id: string;
    readonly name: string;
    readonly change: string;
    readonly reason: string | null;
  },
  world: {
    readonly entity: Entity | null;
    /** The campaign's defeat rule, while the combat module is on. */
    readonly defeat?: Defeat | null;
  },
  ctx: CommitContext,
): Plan<CounterOutput> | Refusal {
  const e = world.entity;
  if (!e) return refuse("UNKNOWN_ENTITY", `Nothing has the id “${input.id}”.`);
  const name = input.name.trim().toLowerCase();
  if (!validKey(name) || isManagedKey(name))
    return refuse(
      "USAGE",
      `“${input.name}” is not a counter name Bardo can use.`,
    );
  const m = /^([+=-])(\d{1,10})$/.exec(input.change.trim());
  if (!m)
    return refuse(
      "USAGE",
      "The change looks like +3, -3 or =10 (use -- before a negative change if your shell needs it).",
    );
  if (input.reason !== null && !validLine(input.reason, 200))
    return refuse(
      "BAD_TEXT",
      "--reason must be one line of up to 200 characters.",
    );
  const n = Number(m[2]);
  const before = Object.hasOwn(e.header.counters, name)
    ? (e.header.counters[name] ?? null)
    : null;
  const sign = m[1];
  if (before === null && sign !== "=")
    return refuse(
      "UNKNOWN_COUNTER",
      `${e.header.id} has no counter “${name}”.`,
      `Set it first: bardo counter ${e.header.id} ${name} =<value>.`,
    );
  const after =
    sign === "=" || before === null ? n : before + (sign === "+" ? n : -n);
  if (Math.abs(after) > MAX_COUNTER)
    return refuse(
      "USAGE",
      "A counter stays between -1,000,000,000 and 1,000,000,000.",
    );
  const engine = engineOf(ctx);
  const fight = engine.fight;
  const d = world.defeat ?? null;
  const defeated =
    fight !== null &&
    d !== null &&
    name === d.counter &&
    after <= d.atMost &&
    (before === null || before > d.atMost) &&
    fight.order.some((c) => c.id === e.header.id && c.left === null);
  const header = {
    ...e.header,
    counters: { ...e.header.counters, [name]: after },
    ...(defeated && !e.header.conditions.includes(DEFEATED_CONDITION)
      ? { conditions: [...e.header.conditions, DEFEATED_CONDITION] }
      : {}),
  };
  const secret = Object.hasOwn(e.header.secret, name);
  const warnings: Warning[] = [];
  if (after <= 0 && !secret)
    warnings.push({
      code: "COUNTER_AT_ZERO",
      message: `${name} is ${after}. What that means is the campaign's rules' call, not Bardo's.`,
    });
  const why = input.reason ? ` (${input.reason})` : "";
  const afterFight =
    defeated && fight
      ? leaveFight(fight, e.header.id, DEFEATED_CONDITION)
      : null;
  if (afterFight) warnings.push(...oneSideLeft(afterFight));
  return plan({
    command: "counter",
    summary: `${
      secret
        ? `${e.header.name}: the secret counter ${name} changed${why}`
        : `${e.header.name}: ${name} ${before === null ? "set" : before} to ${after}${why}`
    }${defeated ? `; ${e.header.name} is defeated and out of the fight` : ""}`,
    data: {
      id: e.header.id,
      name,
      before,
      after,
      reason: input.reason,
      witnesses: isPerson(e) ? [e.header.id] : [],
      ...(sign === "=" ? { set: true } : {}),
      ...(defeated ? { defeated: true } : {}),
    },
    changes: [{ path: e.path, content: serializeEntityFile(header, e.body) }],
    ...(afterFight ? { state: { ...engine, fight: afterFight } } : {}),
    output: {
      id: e.header.id,
      counter: name,
      before,
      after,
      delta: after - (before ?? 0),
      atOrBelowZero: after <= 0,
      reason: input.reason,
      secret,
      ...(defeated ? { defeated: true as const } : {}),
    },
    warnings,
  });
}

/** The condition Bardo adds to a combatant whom the campaign's defeat rule takes out of a fight. */
export const DEFEATED = "defeated";
const DEFEATED_CONDITION = DEFEATED;

/** What a timed condition needs: the engine (from the commit), and whether rounds can count. */
export interface ConditionWorld {
  readonly entity: Entity | null;
  /** Whether the combat module is on: a duration in rounds needs it. */
  readonly combatOn?: boolean;
  readonly minutesPerDay?: number;
}

/**
 * The timer a duration gives a condition from now: the clock minute it ends, or the fight round
 * whose start ends it. A refusal for a duration that cannot be kept.
 */
export function timerFor(
  holder: string,
  condition: string,
  text: string,
  ctx: CommitContext,
  world: { readonly combatOn?: boolean; readonly minutesPerDay?: number },
): Timer | Refusal {
  const d = parseDurationText(text.trim().toLowerCase());
  if (d === null)
    return refuse(
      "BAD_DURATION",
      "--for looks like 10m, 2h, 3d or 1d4h on the clock, or 2r for rounds of the running fight.",
    );
  const engine = engineOf(ctx);
  if (d.kind === "rounds") {
    if (world.combatOn !== true)
      return refuse(
        "MODULE_OFF",
        "A duration in rounds counts the rounds of a fight, and the combat module is off.",
        "Switch it on with bardo module on combat, or give a clock duration (10m).",
      );
    if (!engine.fight)
      return refuse(
        "NO_FIGHT",
        "A duration in rounds counts the rounds of a fight, and no fight is running.",
        "Give a clock duration (10m), or start the fight first.",
      );
    return { holder, condition, round: engine.fight.round + d.rounds };
  }
  const p = parseDuration(d.text, world.minutesPerDay);
  if (!p.ok || engine.clock + p.minutes > MAX_CLOCK_MINUTES)
    return refuse("BAD_DURATION", "That duration is too long.");
  return { holder, condition, minute: engine.clock + p.minutes };
}

/**
 * Adds or removes a condition. `--for` gives the one added a duration (a timer in the engine
 * state); adding it again sets its duration anew, and without `--for` makes it last until it is
 * removed. Removing it removes its timer too.
 */
export function decideCondition(
  input: {
    readonly id: string;
    readonly op: "add" | "remove";
    readonly name: string;
    /** How long it lasts: 10m, 2h, 3d on the clock, or 2r for rounds of the fight. */
    readonly for?: string | null;
  },
  world: ConditionWorld,
  ctx: CommitContext,
): Plan<ConditionOutput> | Noop<ConditionOutput> | Refusal {
  const e = world.entity;
  if (!e) return refuse("UNKNOWN_ENTITY", `Nothing has the id “${input.id}”.`);
  const name = input.name.trim().toLowerCase();
  if (!CONDITION.test(name))
    return refuse(
      "USAGE",
      "A condition is lowercase letters, digits, - or _ (for example prone, on-fire).",
    );
  const forText = input.for ?? null;
  if (forText !== null && input.op === "remove")
    return refuse(
      "USAGE",
      "--for goes with add: how long the condition lasts.",
    );
  const engine = engineOf(ctx);
  const id = e.header.id;
  const timer =
    forText === null ? null : timerFor(id, name, forText, ctx, world);
  if (timer !== null && "_tag" in timer) return timer;
  const had = timerOf(engine.timers, id, name);
  const has = e.header.conditions.includes(name);
  const conditions =
    input.op === "add"
      ? has
        ? e.header.conditions
        : [...e.header.conditions, name]
      : e.header.conditions.filter((c) => c !== name);
  const parsed =
    forText === null ? null : parseDurationText(forText.trim().toLowerCase());
  const lasts = parsed === null ? null : durationText(parsed);
  const output: ConditionOutput = {
    id,
    condition: name,
    op: input.op,
    conditions,
    ...(lasts === null || input.op === "remove" ? {} : { lasts }),
  };
  const timers =
    input.op === "remove" || timer === null
      ? dropTimer(engine.timers ?? [], id, name)
      : setTimer(engine.timers ?? [], timer);
  const sameTimer =
    JSON.stringify(had) === JSON.stringify(input.op === "add" ? timer : null);
  if (has === (input.op === "add") && sameTimer) return { noop: true, output };
  if (conditions.length > MAX_CONDITIONS)
    return refuse("TOO_LARGE", "An entity holds at most 32 conditions.");
  if (timers.length > MAX_TIMERS)
    return refuse(
      "TOO_LARGE",
      `At most ${MAX_TIMERS} conditions with a duration at once.`,
    );
  const header = { ...e.header, conditions };
  return plan({
    command: "condition",
    summary: `${e.header.name} ${input.op === "add" ? (has ? "is still" : "is now") : "is no longer"} ${name}${lasts !== null && input.op === "add" ? ` (for ${lasts})` : ""}`,
    data: {
      id,
      op: input.op,
      name,
      ...(lasts !== null && input.op === "add" ? { lasts } : {}),
      witnesses: isPerson(e) ? [id] : [],
    },
    changes:
      has === (input.op === "add")
        ? []
        : [{ path: e.path, content: serializeEntityFile(header, e.body) }],
    ...(sameTimer ? {} : { state: { ...engine, timers } }),
    output,
  });
}
