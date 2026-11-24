import type { Defeat } from "../campaign/config.ts";
import {
  canonicalExpr,
  type Expr,
  exprRange,
  rollExpr,
  statNames,
} from "../dice/expr.ts";
import {
  CONDITION,
  type EntityHeader,
  MAX_CONDITIONS,
} from "../entity/entityFile.ts";
import { isRefusal, type Refusal, refuse, type Warning } from "../errors.ts";
import { inFight, leaveFight } from "../fight/tracker.ts";
import type { Rng } from "../rng.ts";
import {
  COST,
  type Effect,
  type EffectAction,
  effectText,
} from "../rules/effects.ts";
import type { Rule } from "../rules/rule.ts";
import {
  type EngineState,
  type Fight,
  MAX_CLOCK_MINUTES,
  MAX_TIMERS,
  type Timer,
} from "../state.ts";
import { parseDuration } from "../time/duration.ts";
import { dropTimer, setTimer, withHeaderEdits } from "../time/timers.ts";
import { HIDDEN, type Hidden, type Lens } from "../views/lens.ts";
import type { Entity } from "../world.ts";
import { MAX_COUNTER } from "./counter.ts";
import type { FileWrite, RollDraft } from "./plan.ts";
import { addsSecretStat, rollIdFor, statsOf } from "./stats.ts";

/** The condition Bardo adds to a combatant whom the campaign's defeat rule takes out of a fight. */
export const DEFEATED = "defeated";

/** What a check's effects may read and change besides the two sides. */
export interface EffectWorld {
  readonly engine: EngineState;
  /** Whether the combat module is on: round durations need it. */
  readonly combatOn: boolean;
  /** The campaign's defeat rule (bardo.json combat.defeat), applied while a fight runs. */
  readonly defeat: Defeat | null;
  readonly minutesPerDay: number;
}

/** One effect as it was applied. */
export type AppliedEffect =
  | {
      readonly kind: "counter";
      /** The band whose effect it is, or "cost". */
      readonly band: string;
      readonly who: string;
      readonly effect: string;
      readonly counter: string;
      /** The id of the roll of its dice, for a change that rolls them. */
      readonly roll: string | null;
      readonly amount: number;
      readonly before: number | null;
      readonly after: number;
      readonly secret: boolean;
    }
  | {
      readonly kind: "condition";
      readonly band: string;
      readonly who: string;
      readonly effect: string;
      readonly condition: string;
      readonly op: "add" | "remove";
      /** How long it lasts (`2r`, `10m`); null: until it is removed. */
      readonly lasts: string | null;
      /** False when the holder already had it (or, to remove, did not). */
      readonly changed: boolean;
    };

/** Who an effect's `self` and `target` are for one way the check can come out. */
export interface Sides {
  readonly self: Entity | null;
  readonly target: Entity | null;
}

const costsOf = (rule: Rule) => rule.effects.filter((e) => e.band === COST);
const bandEffects = (rule: Rule, band: string | null) =>
  band === null ? [] : rule.effects.filter((e) => e.band === band);

export const namesTarget = (rule: Rule) =>
  rule.effects.some((e) => e.action.who === "target");
export const namesSelf = (rule: Rule) =>
  rule.effects.some((e) => e.action.who === "self");

/** The dice expression with the holder's stat values in place of their names. */
function withStats(expr: Expr, stats: Readonly<Record<string, number>>): Expr {
  return {
    terms: expr.terms.map((t) => {
      if (t.kind !== "stat") return t;
      const v = stats[t.name] ?? 0;
      return {
        kind: "number" as const,
        sign: (v < 0 ? -t.sign : t.sign) as 1 | -1,
        value: Math.abs(v),
      };
    }),
  };
}

const whoOf = (a: EffectAction, s: Sides) =>
  a.who === "self" ? s.self : s.target;

/**
 * Why the effects cannot be applied for one way the check can come out (its band, its sides), or
 * null: every refusal comes here, before any die is rolled.
 */
function bandRefusal(
  items: readonly { readonly e: Effect; readonly sides: Sides }[],
  world: EffectWorld,
): Refusal | null {
  const counters = new Map<string, { lo: number; hi: number } | null>();
  const conditions = new Map<string, Set<string>>();
  let timers = world.engine.timers?.length ?? 0;
  for (const { e, sides } of items) {
    const a = e.action;
    const holder = whoOf(a, sides);
    if (holder === null)
      return a.who === "self"
        ? refuse(
            "USAGE",
            `The check's effects name self; give --who, the one who rolls.`,
          )
        : refuse("TARGET_REQUIRED");
    const id = holder.header.id;
    if (a.kind === "condition") {
      const held = conditions.get(id) ?? new Set(holder.header.conditions);
      conditions.set(id, held);
      if (a.op === "remove") {
        held.delete(a.condition);
        continue;
      }
      held.add(a.condition);
      if (held.size > MAX_CONDITIONS)
        return refuse(
          "TOO_LARGE",
          `${holder.header.name} would hold more than ${MAX_CONDITIONS} conditions.`,
        );
      if (a.duration?.kind === "rounds") {
        if (!world.combatOn)
          return refuse(
            "MODULE_OFF",
            `The check's effect “${effectText(e)}” lasts rounds of a fight, and the combat module is off.`,
            "Switch it on with bardo module on combat.",
          );
        if (!world.engine.fight)
          return refuse(
            "NO_FIGHT",
            `The check's effect “${effectText(e)}” lasts rounds of a fight, and no fight is running.`,
            "Start one with bardo fight start, or roll it in a fight.",
          );
      }
      if (a.duration?.kind === "clock") {
        const d = parseDuration(a.duration.text, world.minutesPerDay);
        if (!d.ok || world.engine.clock + d.minutes > MAX_CLOCK_MINUTES)
          return refuse(
            "BAD_DURATION",
            `The check's effect “${effectText(e)}” has a duration this calendar cannot hold.`,
          );
      }
      if (a.duration && ++timers > MAX_TIMERS)
        return refuse(
          "TOO_LARGE",
          `At most ${MAX_TIMERS} conditions with a duration at once.`,
        );
      continue;
    }
    const key = `${id}\u0000${a.counter}`;
    const has = Object.hasOwn(holder.header.counters, a.counter);
    const start = counters.has(key)
      ? (counters.get(key) ?? null)
      : has
        ? {
            lo: holder.header.counters[a.counter] ?? 0,
            hi: holder.header.counters[a.counter] ?? 0,
          }
        : null;
    const c = a.change;
    let next: { lo: number; hi: number };
    if (c.kind === "set") next = { lo: c.value, hi: c.value };
    else {
      if (start === null)
        return e.band === COST
          ? refuse(
              "COST_UNPAID",
              `${holder.header.name} has no counter “${a.counter}” to pay the check's cost (${effectText(e)}).`,
            )
          : refuse(
              "UNKNOWN_COUNTER",
              `${holder.header.name} has no counter “${a.counter}”, which the check's effect “${effectText(e)}” changes.`,
              `Set it first: bardo counter ${id} ${a.counter} =<value>.`,
            );
      let lo: number;
      let hi: number;
      if (c.kind === "by") lo = hi = c.amount;
      else {
        const stats = statsOf(statNames(c.expr), sides.self);
        if (isRefusal(stats)) return stats;
        const r = exprRange(withStats(c.expr, stats));
        if (r === null) return refuse("BAD_DICE");
        lo = Math.max(0, r.min);
        hi = Math.max(0, r.max);
      }
      next =
        c.sign === 1
          ? { lo: start.lo + lo, hi: start.hi + hi }
          : { lo: start.lo - hi, hi: start.hi - lo };
      if (e.band === COST && next.lo < 0)
        return refuse(
          "COST_UNPAID",
          `${holder.header.name} has ${start.lo} ${a.counter}, and the check costs ${c.kind === "by" ? c.amount : "more"}.`,
        );
    }
    if (Math.abs(next.lo) > MAX_COUNTER || Math.abs(next.hi) > MAX_COUNTER)
      return refuse(
        "USAGE",
        `The check's effect “${effectText(e)}” could take ${a.counter} beyond -1,000,000,000 to 1,000,000,000.`,
      );
    counters.set(key, next);
  }
  return null;
}

/**
 * Why a check's effects could not be applied whichever way it comes out, or null. `outcomes`
 * lists the sides for each way (one for a check, two for an opposed one: either side may win);
 * every band of the rule is tried with each, after the cost. Nothing is rolled.
 */
export function effectsRefusal(
  rule: Rule,
  payer: Entity | null,
  outcomes: readonly Sides[],
  world: EffectWorld,
): Refusal | null {
  if (rule.effects.length === 0) return null;
  const labels = rule.bands.map((b) => b.label);
  for (const sides of outcomes)
    for (const band of labels.length ? labels : [null]) {
      const r = bandRefusal(
        [
          ...costsOf(rule).map((e) => ({
            e,
            sides: { ...sides, self: payer },
          })),
          ...bandEffects(rule, band).map((e) => ({ e, sides })),
        ],
        world,
      );
      if (r) return r;
    }
  return null;
}

/** What applying a check's effects does: files, timers, the fight, and what it reports. */
export interface EffectsApplied {
  readonly changes: FileWrite[];
  readonly timers: Timer[];
  readonly fight: Fight | null;
  readonly applied: AppliedEffect[];
  readonly rolls: RollDraft[];
  readonly defeated: string[];
  readonly warnings: Warning[];
}

/**
 * Applies a check's cost (paid by `payer`) and the effects of `band` (none for a stalemate) to
 * the sides, rolling each effect's dice in order as rolls `firstRoll`, `firstRoll + 1`, ... of
 * event `seq`. `effectsRefusal` has said yes already.
 */
export function applyEffects(
  rng: Rng,
  rule: Rule,
  band: string | null,
  payer: Entity | null,
  sides: Sides,
  world: EffectWorld & { readonly entities: ReadonlyMap<string, Entity> },
  roll: {
    readonly seq: number;
    readonly firstRoll: number;
    readonly reason: string | null;
    readonly gm: boolean;
  },
): EffectsApplied {
  const headers = new Map<string, EntityHeader>();
  const head = (e: Entity) => headers.get(e.header.id) ?? e.header;
  let timers = [...(world.engine.timers ?? [])];
  const applied: AppliedEffect[] = [];
  const rolls: RollDraft[] = [];
  const warnings: Warning[] = [];
  const counterBefore = new Map<string, number | null>();
  const list = [
    ...costsOf(rule).map((e) => ({ e, sides: { ...sides, self: payer } })),
    ...bandEffects(rule, band).map((e) => ({ e, sides })),
  ];
  for (const { e, sides: s } of list) {
    const a = e.action;
    const holder = whoOf(a, s);
    if (holder === null) continue;
    const id = holder.header.id;
    const h = head(holder);
    const text = effectText(e);
    if (a.kind === "condition") {
      const has = h.conditions.includes(a.condition);
      if (a.op === "remove") {
        if (has)
          headers.set(id, {
            ...h,
            conditions: h.conditions.filter((c) => c !== a.condition),
          });
        timers = dropTimer(timers, id, a.condition);
      } else {
        const timedBefore = timers.some(
          (t) => t.holder === id && t.condition === a.condition,
        );
        if (!has)
          headers.set(id, { ...h, conditions: [...h.conditions, a.condition] });
        const d = a.duration;
        // A condition held with no end keeps none; a timed one gets the new end.
        if (d !== null && (!has || timedBefore)) {
          if (d.kind === "rounds" && world.engine.fight)
            timers = setTimer(timers, {
              holder: id,
              condition: a.condition,
              round: world.engine.fight.round + d.rounds,
            });
          else if (d.kind === "clock") {
            const p = parseDuration(d.text, world.minutesPerDay);
            if (p.ok)
              timers = setTimer(timers, {
                holder: id,
                condition: a.condition,
                minute: world.engine.clock + p.minutes,
              });
          }
        } else if (d === null && timedBefore)
          timers = dropTimer(timers, id, a.condition);
      }
      applied.push({
        kind: "condition",
        band: e.band,
        who: id,
        effect: text,
        condition: a.condition,
        op: a.op,
        lasts:
          a.duration === null
            ? null
            : a.duration.kind === "rounds"
              ? `${a.duration.rounds}r`
              : a.duration.text,
        changed: has !== (a.op === "add"),
      });
      continue;
    }
    const before = Object.hasOwn(h.counters, a.counter)
      ? (h.counters[a.counter] ?? null)
      : null;
    const key = `${id}\u0000${a.counter}`;
    if (!counterBefore.has(key)) counterBefore.set(key, before);
    const c = a.change;
    const secret = Object.hasOwn(h.secret, a.counter);
    let after: number;
    let rollId: string | null = null;
    if (c.kind === "set") after = c.value;
    else if (c.kind === "by") after = (before ?? 0) + c.sign * c.amount;
    else {
      const names = statNames(c.expr);
      const stats = statsOf(names, s.self);
      const r = rollExpr(rng, c.expr, isRefusal(stats) ? {} : stats);
      const amount = Math.max(0, r.total);
      after = (before ?? 0) + c.sign * amount;
      rollId = rollIdFor(roll.seq, roll.firstRoll + rolls.length);
      rolls.push({
        id: rollId,
        expr: canonicalExpr(c.expr),
        who: s.self?.header.id ?? null,
        reason: roll.reason,
        check: rule.id,
        terms: r.terms,
        total: r.total,
        effect: text,
        secretStat: addsSecretStat(names, s.self),
        // The dice of a secret counter's change would give its value away.
        ...(roll.gm || secret ? { gm: true as const } : {}),
      });
    }
    headers.set(id, { ...h, counters: { ...h.counters, [a.counter]: after } });
    applied.push({
      kind: "counter",
      band: e.band,
      who: id,
      effect: text,
      counter: a.counter,
      roll: rollId,
      amount: after - (before ?? 0),
      before,
      after,
      secret,
    });
  }
  const touched = [...headers.keys()];
  for (const [key] of counterBefore) {
    const [id, counter] = key.split("\u0000") as [string, string];
    const h = headers.get(id);
    const after = h?.counters[counter];
    if (
      after !== undefined &&
      after <= 0 &&
      !Object.hasOwn(h?.secret ?? {}, counter)
    )
      warnings.push({
        code: "COUNTER_AT_ZERO",
        message: `${h?.name ?? id}'s ${counter} is ${after}. What that means is the campaign's rules' call, not Bardo's.`,
      });
  }
  const defeat = defeatAfter(
    world.engine.fight,
    world.defeat,
    [...counterBefore].map(([key, before]) => {
      const [id, counter] = key.split("\u0000") as [string, string];
      return {
        id,
        counter,
        before,
        after: headers.get(id)?.counters[counter] ?? null,
      };
    }),
  );
  for (const id of defeat.defeated) {
    const e = world.entities.get(id);
    const h = headers.get(id) ?? e?.header;
    if (h && !h.conditions.includes(DEFEATED))
      headers.set(id, { ...h, conditions: [...h.conditions, DEFEATED] });
  }
  const ids = [...new Set([...touched, ...defeat.defeated])];
  const changes = withHeaderEdits(
    [],
    world.entities,
    ids,
    (h) => headers.get(h.id) ?? null,
  );
  return {
    changes,
    timers,
    fight: defeat.fight,
    applied,
    rolls,
    defeated: defeat.defeated,
    warnings,
  };
}

/** A counter that changed in an event: from what, to what. */
export interface CounterMove {
  readonly id: string;
  readonly counter: string;
  readonly before: number | null;
  readonly after: number | null;
}

/**
 * Who the campaign's defeat rule takes out of the running fight after these counter changes: a
 * combatant still in it whose defeat counter the changes brought from above the threshold to it
 * or below. Returns the fight with them out (reason "defeated"), or the fight as it was.
 */
export function defeatAfter(
  fight: Fight | null,
  defeat: Defeat | null,
  moves: readonly CounterMove[],
): { fight: Fight | null; defeated: string[] } {
  if (fight === null || defeat === null) return { fight, defeated: [] };
  const inIt = new Set(inFight(fight).map((c) => c.id));
  const defeated = [
    ...new Set(
      moves
        .filter(
          (m) =>
            m.counter === defeat.counter &&
            inIt.has(m.id) &&
            m.after !== null &&
            m.after <= defeat.atMost &&
            (m.before === null || m.before > defeat.atMost),
        )
        .map((m) => m.id),
    ),
  ];
  let f = fight;
  for (const id of defeated) f = leaveFight(f, id, DEFEATED);
  return { fight: f, defeated };
}

export const isConditionName = (s: string) => CONDITION.test(s);

/** One applied effect as a view may see it: its holder as the view names them, a secret counter's numbers hidden. */
export function appliedView(a: AppliedEffect, lens: Lens) {
  const who = lens.display(a.who);
  if (a.kind === "condition") return { ...a, who };
  const hide: {
    amount?: Hidden;
    before?: Hidden;
    after?: Hidden;
    roll?: null;
  } =
    a.secret && lens.kind !== "gm"
      ? { amount: HIDDEN, before: HIDDEN, after: HIDDEN, roll: null }
      : {};
  return { ...a, ...hide, who };
}
export type AppliedView = ReturnType<typeof appliedView>;

/** One line of history for an applied effect, as the GM's summary says it (a secret counter's numbers left out). */
export function appliedText(
  a: AppliedEffect,
  nameOf: (id: string) => string,
  rolls: readonly RollDraft[],
): string {
  const who = nameOf(a.who);
  if (a.kind === "condition")
    return a.op === "add"
      ? `${who} is ${a.changed ? "now " : "still "}${a.condition}${a.lasts ? ` (${a.lasts})` : ""}`
      : `${who} is no longer ${a.condition}`;
  if (a.secret) return `${who}: the secret counter ${a.counter} changed`;
  const r = a.roll === null ? undefined : rolls.find((x) => x.id === a.roll);
  return `${who} ${a.counter} ${a.before ?? "unset"} to ${a.after}${r ? ` (${r.expr} = ${r.total})` : ""}`;
}
