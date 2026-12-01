import type { Defeat } from "../campaign/config.ts";
import {
  canonicalExpr,
  type Expr,
  exprRange,
  rollExpr,
  statNames,
} from "../dice/expr.ts";
import { type EntityHeader, MAX_CONDITIONS } from "../entity/entityFile.ts";
import {
  BROKEN,
  DURABILITY,
  wear,
  woreConditions,
} from "../entity/inventory.ts";
import { isRefusal, type Refusal, refuse, type Warning } from "../errors.ts";
import { dueOutOfFight, roundsRefusal } from "../fight/roundsHolder.ts";
import {
  DEFEATED,
  defeatAfter,
  inFight,
  oneSideLeft,
} from "../fight/tracker.ts";
import type { Rng } from "../rng.ts";
import {
  COST,
  type Duration,
  durationText,
  type Effect,
  type EffectAction,
  effectText,
} from "../rules/effects.ts";
import type { Rule } from "../rules/rule.ts";
import {
  type EngineState,
  type Fight,
  MAX_CLOCK_MINUTES,
  MAX_MASKS,
  MAX_TIMERS,
  type Mask,
  type Timer,
  type Told,
} from "../state.ts";
import type { CalendarDef } from "../time/calendar.ts";
import { parseDuration } from "../time/duration.ts";
import {
  conditionChange,
  defeatIn,
  effectStep,
  endOf,
  type Layer,
  shownLayer,
  truthLayer,
  withMask,
  withTimer,
} from "../time/masks.ts";
import { type Ended, endTimed, withHeaderEdits } from "../time/timers.ts";
import { partyHolder } from "../views/held.ts";
import { HIDDEN, type Hidden, type Lens } from "../views/lens.ts";
import type { Entity } from "../world.ts";
import { MAX_COUNTER } from "./counter.ts";
import type { FileWrite, RollDraft } from "./plan.ts";
import { addsSecretStat, rollIdFor, statsOf } from "./stats.ts";

/** What a check's effects may read and change besides the two sides. */
export interface EffectWorld {
  readonly engine: EngineState;
  /** Whether the combat module is on: round durations need it. */
  readonly combatOn: boolean;
  /** The campaign's defeat rule (bardo.json combat.defeat), applied while a fight runs. */
  readonly defeat: Defeat | null;
  readonly minutesPerDay: number;
  /** The party, whose characters' counters the party sees. */
  readonly party?: readonly string[];
  /** Who is where: what decides whether a holder takes part in the running fight (fight/roundsHolder.ts). */
  readonly entities?: ReadonlyMap<string, Entity>;
  readonly calendar?: CalendarDef | null;
  /** A --gm check: it may not take anyone out of the running fight, which every view shows. */
  readonly gm?: boolean;
  /** The items module is on: a thing's durability stays within its maximum, and at 0 it is broken. */
  readonly items?: boolean;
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
      /** A party character's counter: the party's to see. Any other is the GM's. */
      readonly party: boolean;
      /** Set with =n, whose amount tells the value before it. */
      readonly setValue: boolean;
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
      /** Whether the party's world had it before, where a --gm change left the truth otherwise (time/masks.ts). */
      readonly shownHad?: boolean;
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
  const startOf = new Map<string, number | null>();
  let timers = world.engine.timers?.length ?? 0;
  // a --gm check's conditions can each leave the party's world otherwise (time/masks.ts)
  let masks = world.engine.masks?.length ?? 0;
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
      if (world.gm && ++masks > MAX_MASKS)
        return refuse(
          "TOO_LARGE",
          `At most ${MAX_MASKS} conditions a --gm change leaves hidden at once.`,
          "Show some of them to the party first: bardo condition <id> add|remove <name> in front of them.",
        );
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
        const no = roundsRefusal(
          holder,
          {
            fight: world.engine.fight,
            clock: world.engine.clock,
            entities: world.entities ?? new Map([[id, holder]]),
            calendar: world.calendar ?? null,
            party: world.party ?? [],
          },
          `The check's effect “${effectText(e)}”`,
          "Roll it in a fight its holder takes part in (bardo fight start).",
        );
        if (no !== null) return no;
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
    if (!startOf.has(key))
      startOf.set(
        key,
        has ? (holder.header.counters[a.counter] ?? null) : null,
      );
  }
  const d = world.defeat;
  const fight = world.engine.fight;
  if (world.gm && d && fight) {
    const inIt = new Set(inFight(fight).map((c) => c.id));
    for (const [key, range] of counters) {
      const [id, counter] = key.split("\u0000") as [string, string];
      const start = startOf.get(key) ?? null;
      if (
        counter === d.counter &&
        inIt.has(id) &&
        range !== null &&
        range.lo <= d.atMost &&
        (start === null || start > d.atMost)
      )
        return refuse(
          "GM_DEFEAT",
          `This --gm check could bring ${id}'s ${counter} to the defeat rule's ${counter}<=${d.atMost} and take them out of the fight, which every view of it shows.`,
          "Roll it without --gm, or leave the fight out of it.",
        );
    }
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
  readonly masks: Mask[];
  readonly told: Told[];
  /** The durations in rounds the defeated held, which end as the defeat takes them out of the fight. */
  readonly ended: Ended[];
  readonly fight: Fight | null;
  readonly applied: AppliedEffect[];
  readonly rolls: RollDraft[];
  readonly defeated: string[];
  readonly warnings: Warning[];
}

/** When a condition an effect adds for `d` ends: a clock minute, or a round of the running fight; null for none. */
function endFor(d: Duration | null, world: EffectWorld): Layer["end"] {
  if (d === null) return null;
  if (d.kind === "rounds")
    return world.engine.fight
      ? { round: world.engine.fight.round + d.rounds }
      : null;
  const p = parseDuration(d.text, world.minutesPerDay);
  return p.ok ? endOf({ minute: world.engine.clock + p.minutes }) : null;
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
  let masks = [...(world.engine.masks ?? [])];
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
      // the truth, and the party's world (time/masks.ts conditionChange): a --gm check changes the
      // truth alone, a public one makes the truth what the party sees
      const truthBefore = truthLayer(h.conditions, timers, id, a.condition);
      const shownBefore = shownLayer(
        { timers, masks },
        h.conditions,
        id,
        a.condition,
      );
      const end = endFor(a.duration, world);
      const { truth, shown } = conditionChange(
        truthBefore,
        shownBefore,
        (l) => effectStep(l, a.op, end),
        roll.gm === true,
      );
      const has = truthBefore.held;
      headers.set(id, {
        ...h,
        conditions: truth.held
          ? has
            ? h.conditions
            : [...h.conditions, a.condition]
          : h.conditions.filter((c) => c !== a.condition),
      });
      timers = withTimer(timers, id, a.condition, truth);
      masks = withMask(masks, id, a.condition, shown, truth);
      applied.push({
        kind: "condition",
        band: e.band,
        who: id,
        effect: text,
        condition: a.condition,
        op: a.op,
        lasts: a.duration === null ? null : durationText(a.duration),
        changed: has !== (a.op === "add"),
        ...(!roll.gm && shownBefore.held !== has
          ? { shownHad: shownBefore.held }
          : {}),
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
    // worn down to broken, or mended, by the rule (the items module): a condition, as an
    // effect's is, in the truth and the party's world alike (a --gm check's in the truth alone)
    const worn = world.items
      ? wear(h, a.counter, after)
      : { after, broke: false, mended: false };
    after = worn.after;
    headers.set(id, {
      ...h,
      counters: { ...h.counters, [a.counter]: after },
      conditions: woreConditions(h.conditions, worn),
    });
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
      party: partyHolder(id, world.entities, world.party ?? []) !== null,
      setValue: c.kind === "set",
    });
    if (worn.broke || worn.mended) {
      const op = worn.broke ? "add" : "remove";
      const truthBefore = truthLayer(h.conditions, timers, id, BROKEN);
      const shownBefore = shownLayer(
        { timers, masks },
        h.conditions,
        id,
        BROKEN,
      );
      const truth = effectStep(truthBefore, op, null);
      const shown = roll.gm ? shownBefore : effectStep(shownBefore, op, null);
      timers = withTimer(timers, id, BROKEN, truth);
      masks = withMask(masks, id, BROKEN, shown, truth);
      applied.push({
        kind: "condition",
        band: e.band,
        who: id,
        effect: `${DURABILITY} ${after}: ${op === "add" ? "" : "no longer "}${BROKEN}`,
        condition: BROKEN,
        op,
        lasts: null,
        changed: true,
        ...(!roll.gm && shownBefore.held !== truthBefore.held
          ? { shownHad: shownBefore.held }
          : {}),
      });
    }
  }
  const touched = [...headers.keys()];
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
    // the party's world sees the defeat too, whatever a --gm change did
    ({ timers, masks } = defeatIn({ timers, masks }, id, DEFEATED));
  }
  if (defeat.defeated.length) warnings.push(...oneSideLeft(defeat.fight));
  const ids = [...new Set([...touched, ...defeat.defeated])];
  const edited = withHeaderEdits(
    [],
    world.entities,
    ids,
    (h) => headers.get(h.id) ?? null,
  );
  const left = { timers, masks, told: world.engine.told ?? [] };
  const part = {
    entities: world.entities,
    calendar: world.calendar ?? null,
    clock: world.engine.clock,
  };
  const fallen = defeat.defeated.length
    ? endTimed(
        left,
        dueOutOfFight(
          left,
          { ...part, fight: world.engine.fight },
          { ...part, fight: defeat.fight },
        ),
        world.entities,
        edited,
      )
    : null;
  return {
    changes: fallen?.changes ?? edited,
    timers: fallen?.timers ?? timers,
    masks: fallen?.masks ?? masks,
    told: fallen?.told ?? [...(world.engine.told ?? [])],
    ended: fallen?.ended ?? [],
    fight: defeat.fight,
    applied,
    rolls,
    defeated: defeat.defeated,
    warnings,
  };
}

/**
 * One applied effect as a view may see it: its holder as the view names them. A player view
 * shows a party character's counter from the value the party believed (`before`), an NPC's or a
 * thing's only by how much it changed (not that, for =n), and a secret counter not at all.
 */
export function appliedView(
  a: AppliedEffect,
  lens: Lens,
  before: number | null = a.kind === "counter" ? a.before : null,
) {
  const who = lens.display(a.who);
  if (a.kind === "condition") {
    const { shownHad: _, ...rest } = a;
    return { ...rest, who };
  }
  const player = lens.kind !== "gm";
  const hide: {
    amount?: Hidden;
    before?: Hidden | number | null;
    after?: Hidden;
    roll?: null;
  } = !player
    ? {}
    : a.secret
      ? { amount: HIDDEN, before: HIDDEN, after: HIDDEN, roll: null }
      : !a.party
        ? {
            before: HIDDEN,
            after: HIDDEN,
            ...(a.setValue ? { amount: HIDDEN } : {}),
          }
        : { before };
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
