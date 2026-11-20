// bardo counter <id> <name> <+n|-n|=n> [--reason] and bardo condition <id> add|remove <name>.
// Generic trackers, inside and outside fights: an integer in the entity's counters (hp,
// stress, ammo, torches) and a list of conditions. Bardo gives them no meaning: it reports
// when a counter reaches 0 or below, and the campaign's rules say what that means.
import {
  CONDITION,
  isManagedKey,
  MAX_CONDITIONS,
  serializeEntityFile,
  validKey,
} from "../entity/entityFile.ts";
import { type Refusal, refuse, type Warning } from "../errors.ts";
import { HIDDEN, type Hidden, type Lens } from "../views/lens.ts";
import type { CommitContext, Entity } from "../world.ts";
import { type Noop, type Plan, plan, validLine } from "./plan.ts";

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
  world: { readonly entity: Entity | null },
  _ctx: CommitContext,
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
    ? (e.header.counters[name] as number)
    : null;
  if (before === null && m[1] !== "=")
    return refuse(
      "UNKNOWN_COUNTER",
      `${e.header.id} has no counter “${name}”.`,
      `Set it first: bardo counter ${e.header.id} ${name} =<value>.`,
    );
  const after = m[1] === "=" ? n : (before as number) + (m[1] === "+" ? n : -n);
  if (Math.abs(after) > MAX_COUNTER)
    return refuse(
      "USAGE",
      "A counter stays between -1,000,000,000 and 1,000,000,000.",
    );
  const header = {
    ...e.header,
    counters: { ...e.header.counters, [name]: after },
  };
  // A counter that is also under secret: is the GM's (the scene sheet hides it): no value of it
  // goes into the summary or a warning, and player views hide its values (review m2 F5).
  const secret = Object.hasOwn(e.header.secret, name);
  const warnings: Warning[] = [];
  if (after <= 0 && !secret)
    warnings.push({
      code: "COUNTER_AT_ZERO",
      message: `${name} is ${after}. What that means is the campaign's rules' call, not Bardo's.`,
    });
  const why = input.reason ? ` (${input.reason})` : "";
  return plan({
    command: "counter",
    summary: secret
      ? `${e.header.name}: the secret counter ${name} changed${why}`
      : `${e.header.name}: ${name} ${before ?? "unset"} to ${after}${why}`,
    data: {
      id: e.header.id,
      name,
      before,
      after,
      reason: input.reason,
      witnesses: isPerson(e) ? [e.header.id] : [],
    },
    changes: [{ path: e.path, content: serializeEntityFile(header, e.body) }],
    output: {
      id: e.header.id,
      counter: name,
      before,
      after,
      delta: after - (before ?? 0),
      atOrBelowZero: after <= 0,
      reason: input.reason,
      secret,
    },
    warnings,
  });
}

export function decideCondition(
  input: {
    readonly id: string;
    readonly op: "add" | "remove";
    readonly name: string;
  },
  world: { readonly entity: Entity | null },
  _ctx: CommitContext,
): Plan<ConditionOutput> | Noop<ConditionOutput> | Refusal {
  const e = world.entity;
  if (!e) return refuse("UNKNOWN_ENTITY", `Nothing has the id “${input.id}”.`);
  const name = input.name.trim().toLowerCase();
  if (!CONDITION.test(name))
    return refuse(
      "USAGE",
      "A condition is lowercase letters, digits, - or _ (for example prone, on-fire).",
    );
  const has = e.header.conditions.includes(name);
  const conditions =
    input.op === "add"
      ? has
        ? e.header.conditions
        : [...e.header.conditions, name]
      : e.header.conditions.filter((c) => c !== name);
  const output: ConditionOutput = {
    id: e.header.id,
    condition: name,
    op: input.op,
    conditions,
  };
  if (has === (input.op === "add")) return { noop: true, output };
  if (conditions.length > MAX_CONDITIONS)
    return refuse("TOO_LARGE", "An entity holds at most 32 conditions.");
  const header = { ...e.header, conditions };
  return plan({
    command: "condition",
    summary: `${e.header.name} ${input.op === "add" ? "is now" : "is no longer"} ${name}`,
    data: {
      id: e.header.id,
      op: input.op,
      name,
      witnesses: isPerson(e) ? [e.header.id] : [],
    },
    changes: [{ path: e.path, content: serializeEntityFile(header, e.body) }],
    output,
  });
}
