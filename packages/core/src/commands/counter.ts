import type { Defeat } from "../campaign/config.ts";
import { currencyOfKey } from "../economy/currency.ts";
import {
  CONDITION,
  isManagedKey,
  MAX_CONDITIONS,
  serializeEntityFile,
  validKey,
} from "../entity/entityFile.ts";
import {
  BROKEN,
  CLOSED,
  isContainer,
  wear,
  woreConditions,
} from "../entity/inventory.ts";
import { type Refusal, refuse, type Warning } from "../errors.ts";
import { dueOutOfFight, roundsRefusal } from "../fight/roundsHolder.ts";
import { DEFEATED, defeatAfter, oneSideLeft } from "../fight/tracker.ts";
import {
  conditionWords,
  counterChangeWords,
  isSecretCounter,
} from "../log/heldText.ts";
import { durationText, parseDurationText } from "../rules/effects.ts";
import { MAX_CLOCK_MINUTES, MAX_TIMERS, type Timer } from "../state.ts";
import type { CalendarDef } from "../time/calendar.ts";
import { parseDuration } from "../time/duration.ts";
import {
  conditionChange,
  defeatIn,
  endOf,
  handStep,
  type Layer,
  shownLayer,
  truthLayer,
  withMask,
  withTimer,
} from "../time/masks.ts";
import {
  type EndedSeen,
  endedData,
  endedSummary,
  endedView,
  endedWitnessed,
  endTimed,
} from "../time/timers.ts";
import { partyHolder } from "../views/held.ts";
import { HIDDEN, type Hidden, type Lens } from "../views/lens.ts";
import { presentAt } from "../world/perception.ts";
import type { CommitContext, Entity } from "../world.ts";
import { engineOf, type Plan, plan, validLine } from "./plan.ts";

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
  /** Set with =n, whose value tells the value before it. */
  readonly setValue: boolean;
  /** A party character's counter: the party's to see. Any other is the GM's. */
  readonly party: boolean;
  /** Who was there to see a defeat it caused. */
  readonly present: readonly string[];
  /** The campaign's defeat rule took them out of the running fight (combat.defeat). */
  readonly defeated?: true;
  /** The durations in rounds that defeat ended, and who saw each end. */
  readonly ended?: readonly EndedSeen[];
  /** A thing worn down to broken by it, or mended (the items module): those there saw it. */
  readonly broke?: true;
  readonly mended?: true;
}

/**
 * A counter change as the view may see it: the entity named as the view knows it. A player view
 * shows a party character's counter from the value the party believed (`before`, the belief rule
 * for counters), an NPC's or a thing's only by how much it changed (and not that, for =n). A
 * counter that is also under secret: has no value at all in any view (review m2 F5; scene --gm
 * shows it). Whether it reached 0
 * is then unknown, null: never the string [hidden], which would read as a yes (review m2 r2
 * R7). A defeat shows to a view one of whose viewers was there.
 */
export function counterView(
  o: CounterOutput,
  lens: Lens,
  before: number | null = o.before,
  /** Whether the view knew of a condition just before this event, for the ones that ended. */
  knew?: (holder: string, condition: string) => boolean,
) {
  const who = lens.display(o.id);
  const { present, ended: endedSeen, ...rest } = o;
  const ended = endedSeen?.length ? endedView(endedSeen, lens, knew) : [];
  const player = lens.kind !== "gm";
  const values: {
    before?: Hidden | number | null;
    after?: Hidden;
    delta?: Hidden;
    atOrBelowZero?: null;
  } = o.secret
    ? { before: HIDDEN, after: HIDDEN, delta: HIDDEN, atOrBelowZero: null }
    : !player
      ? {}
      : !o.party
        ? {
            before: HIDDEN,
            after: HIDDEN,
            ...(o.setValue ? { delta: HIDDEN } : {}),
            atOrBelowZero: null,
          }
        : { before };
  const there = !player || present.some((p) => lens.viewers.includes(p));
  const defeated = o.defeated && there;
  const { defeated: _d, broke, mended, ...shown } = rest;
  return {
    ...shown,
    ...values,
    ...(defeated ? { defeated: true as const } : {}),
    ...(broke && there ? { broke } : {}),
    ...(mended && there ? { mended } : {}),
    ...(ended.length ? { ended } : {}),
    id: who.id,
    name: who.name,
  };
}
export type CounterView = ReturnType<typeof counterView>;

/** COUNTER_AT_ZERO when the view sees a counter reach 0 or below. */
export const counterWarnings = (v: CounterView): Warning[] =>
  v.atOrBelowZero === true
    ? [
        {
          code: "COUNTER_AT_ZERO",
          message: `${v.counter} is ${String(v.after)}. What that means is the campaign's rules' call, not Bardo's.`,
        },
      ]
    : [];

export interface ConditionOutput {
  readonly id: string;
  readonly condition: string;
  readonly op: "add" | "remove";
  readonly conditions: readonly string[];
  /** How long the condition added lasts (`2r`, `10m`), when it has a duration. */
  readonly lasts?: string;
  /** Who saw it: whoever is where the holder is. */
  readonly present: readonly string[];
  /** The end a --gm change had given the truth, which this public add dropped (the GM's alone). */
  readonly replacedEnd?: string;
}

/**
 * A condition change as the view may see it: the entity named as the view knows it, whether one
 * of its viewers saw it, and its conditions as the view believes them (`known`, the belief rule
 * for conditions).
 */
export function conditionView(
  o: ConditionOutput,
  lens: Lens,
  known: readonly string[] = o.conditions,
) {
  const who = lens.display(o.id);
  const { present, replacedEnd, ...rest } = o;
  const gm = lens.kind === "gm";
  return {
    ...rest,
    // the hidden end a public add dropped is the GM's to read (review m17 fixes-1 P3-1)
    ...(gm && replacedEnd !== undefined ? { replacedEnd } : {}),
    conditions: gm ? o.conditions : known,
    partySaw: gm || present.some((p) => lens.viewers.includes(p)),
    id: who.id,
    name: who.name,
  };
}
export type ConditionView = ReturnType<typeof conditionView>;

/** Who sees a change to `e` happen (presentAt), or the entity alone when the world to tell is not given. */
const presentOf = (
  e: Entity,
  world: {
    readonly entities?: ReadonlyMap<string, Entity>;
    readonly calendar?: CalendarDef | null;
    readonly party?: readonly string[];
  },
  minute: number,
) =>
  world.entities
    ? presentAt(
        e,
        world.entities,
        world.calendar ?? null,
        minute,
        world.party ?? [],
      )
    : isPerson(e)
      ? [e.header.id]
      : [];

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
    /** The party, whose characters' counters the party sees. */
    readonly party?: readonly string[];
    /** Who is where, for who sees a defeat; the entity alone when absent. */
    readonly entities?: ReadonlyMap<string, Entity>;
    readonly calendar?: CalendarDef | null;
    /** The items module is on: a thing's durability stays within its maximum, and at 0 it is broken. */
    readonly items?: boolean;
    /** The economy module is on: the pack's currency ids, which a purse counter must name. */
    readonly currencies?: readonly string[];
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
  // =-5 sets a counter below 0, as -10 takes it there (#77)
  const m = /^([+-]|=-?)(\d{1,10})$/.exec(input.change.trim());
  if (!m)
    return refuse(
      "USAGE",
      "The change looks like +3, -3, =10 or =-2 (use -- before a change that starts with - if your shell needs it).",
    );
  if (input.reason !== null && !validLine(input.reason, 200))
    return refuse(
      "BAD_TEXT",
      "--reason must be one line of up to 200 characters.",
    );
  const n = m[1] === "=-" ? -Number(m[2]) : Number(m[2]);
  const before = Object.hasOwn(e.header.counters, name)
    ? (e.header.counters[name] ?? null)
    : null;
  const sign = m[1] === "=-" ? "=" : m[1];
  if (before === null && sign !== "=")
    return refuse(
      "UNKNOWN_COUNTER",
      `${e.header.id} has no counter “${name}”.`,
      `Set it first: bardo counter ${e.header.id} ${name} =<value>.`,
    );
  const raw =
    sign === "=" || before === null ? n : before + (sign === "+" ? n : -n);
  const worn = world.items
    ? wear(e.header, name, raw)
    : { after: raw, broke: false, mended: false };
  const after = worn.after;
  // a purse holds an amount of a currency of the pack, never less than nothing (review m13 P3-4)
  const currency = currencyOfKey(name);
  if (world.currencies && currency !== null) {
    if (!world.currencies.includes(currency))
      return refuse(
        "UNKNOWN_CURRENCY",
        `The world pack names no currency “${currency}”: ${world.currencies.join(", ")}.`,
      );
    if (after < 0)
      return refuse(
        "NOT_ENOUGH_MONEY",
        "A purse never holds less than nothing: that change would take it below 0.",
      );
  }
  if (Math.abs(after) > MAX_COUNTER)
    return refuse(
      "USAGE",
      "A counter stays between -1,000,000,000 and 1,000,000,000.",
    );
  const engine = engineOf(ctx);
  const out = defeatAfter(engine.fight, world.defeat ?? null, [
    { id: e.header.id, counter: name, before, after },
  ]);
  const defeated = out.defeated.length > 0;
  const worn_ = woreConditions(e.header.conditions, worn);
  const header = {
    ...e.header,
    counters: { ...e.header.counters, [name]: after },
    conditions:
      defeated && !worn_.includes(DEFEATED) ? [...worn_, DEFEATED] : worn_,
  };
  const secret = isSecretCounter(e.header, name);
  const warnings: Warning[] = [];
  const why = input.reason ? ` (${input.reason})` : "";
  if (defeated) warnings.push(...oneSideLeft(out.fight));
  // those there see it change, by how much (counterSeen), and see the defeat it causes
  const present = presentOf(e, world, ctx.minute);
  // a thing a party character carries is theirs to see, as their own counters are
  const holder = partyHolder(
    e.header.id,
    world.entities ?? new Map([[e.header.id, e]]),
    world.party ?? [],
  );
  const change = { path: e.path, content: serializeEntityFile(header, e.body) };
  // a defeat takes its holder out of the fight, and their durations in rounds end with it
  const fallen = defeated
    ? defeatIn(engine, e.header.id, DEFEATED)
    : { timers: engine.timers ?? [], masks: engine.masks ?? [] };
  const entities = world.entities ?? new Map([[e.header.id, e]]);
  const part = {
    entities,
    calendar: world.calendar ?? null,
    clock: engine.clock,
  };
  const left = { ...fallen, told: engine.told ?? [] };
  const done = defeated
    ? endTimed(
        left,
        dueOutOfFight(
          left,
          { ...part, fight: engine.fight },
          { ...part, fight: out.fight },
        ),
        entities,
        [change],
      )
    : null;
  const ended = done
    ? endedWitnessed(
        done.ended,
        entities,
        done.changes,
        world.calendar ?? null,
        engine.clock,
        world.party ?? [],
      )
    : [];
  const shown = `${e.header.name}: ${counterChangeWords(name, before, after, secret)}${why}${defeated ? `; ${e.header.name} is defeated and out of the fight` : ""}${
    worn.broke
      ? `; ${e.header.name} is now ${BROKEN}`
      : worn.mended
        ? `; ${e.header.name} is no longer ${BROKEN}`
        : ""
  }`;
  return plan({
    command: "counter",
    summary: `${shown}${endedSummary(ended, (id) => entities.get(id)?.header.name ?? id)}`,
    data: {
      id: e.header.id,
      name,
      before,
      after,
      reason: input.reason,
      witnesses: isPerson(e) ? [e.header.id] : holder !== null ? [holder] : [],
      ...(sign === "=" ? { set: true } : {}),
      ...(secret ? { secret: true } : {}),
      present,
      ...(defeated ? { defeated: true } : {}),
      ...(worn.broke ? { broke: true } : {}),
      ...(worn.mended ? { mended: true } : {}),
      ...(ended.length ? { ended: endedData(ended), shown } : {}),
    },
    changes: done ? done.changes : [change],
    ...(done
      ? {
          state: {
            ...engine,
            fight: out.fight,
            // the party's world sees the defeat too, whatever a --gm change did
            timers: done.timers,
            masks: done.masks,
            told: done.told,
          },
        }
      : {}),
    output: {
      id: e.header.id,
      counter: name,
      before,
      after,
      delta: after - (before ?? 0),
      atOrBelowZero: after <= 0,
      reason: input.reason,
      secret,
      setValue: sign === "=",
      party: holder !== null,
      present,
      ...(defeated ? { defeated: true as const } : {}),
      ...(ended.length ? { ended } : {}),
      ...(worn.broke ? { broke: true as const } : {}),
      ...(worn.mended ? { mended: true as const } : {}),
    },
    warnings,
  });
}

/** What a timed condition needs: the engine (from the commit), and whether rounds can count. */
export interface ConditionWorld {
  readonly entity: Entity | null;
  /** Who is where, for who sees the change: those at the holder's place; the holder alone when absent. */
  readonly entities?: ReadonlyMap<string, Entity>;
  readonly calendar?: CalendarDef | null;
  /** The party: a thing one of them carries is seen by those where they stand (presentAt). */
  readonly party?: readonly string[];
  /** Whether the combat module is on: a duration in rounds needs it. */
  readonly combatOn?: boolean;
  readonly minutesPerDay?: number;
}

/**
 * The timer a duration gives a condition from now: the clock minute it ends, or the fight round
 * whose start ends it. A refusal for a duration that cannot be kept.
 */
export function timerFor(
  holder: Entity,
  condition: string,
  text: string,
  ctx: CommitContext,
  world: Omit<ConditionWorld, "entity">,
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
    // the rounds of a fight its holder takes no part in are none of theirs: a fight elsewhere
    // changes nothing (review m10-fixes-8 P2-1, m10-fixes-9 P2-3)
    const no = roundsRefusal(
      holder,
      { fight: engine.fight, clock: engine.clock, ...world },
      "A duration in rounds",
      "Give a clock duration (10m), or start the fight first (bardo fight start).",
    );
    if (no !== null || !engine.fight) return no ?? refuse("NO_FIGHT");
    return {
      holder: holder.header.id,
      condition,
      round: engine.fight.round + d.rounds,
    };
  }
  const p = parseDuration(d.text, world.minutesPerDay);
  if (!p.ok || engine.clock + p.minutes > MAX_CLOCK_MINUTES)
    return refuse("BAD_DURATION", "That duration is too long.");
  return {
    holder: holder.header.id,
    condition,
    minute: engine.clock + p.minutes,
  };
}

/**
 * Adds or removes a condition, in the truth and in the party's world alike (time/masks.ts).
 * `--for` gives the one added a duration (a timer in the engine state); adding it again with
 * `--for` sets its duration anew, and without it keeps the end it has (a condition the holder
 * lacked lasts until it is removed). Removing it removes its timer too. It is an event, and it
 * writes the holder's file, whatever it changed: what the party sees of it never depends on what
 * the truth was (review m9-fixes-2 P2-1, P2-2).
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
): Plan<ConditionOutput> | Refusal {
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
    forText === null ? null : timerFor(e, name, forText, ctx, world);
  if (timer !== null && "_tag" in timer) return timer;
  const end = timer === null ? null : endOf(timer);
  const truthBefore = truthLayer(e.header.conditions, engine.timers, id, name);
  const shownBefore = shownLayer(engine, e.header.conditions, id, name);
  // bardo condition is a public change (time/masks.ts conditionChange)
  const { truth, shown, replaced } = conditionChange(
    truthBefore,
    shownBefore,
    (l) => handStep(l, input.op, end),
    false,
  );
  const has = truthBefore.held;
  const conditions = truth.held
    ? has
      ? e.header.conditions
      : [...e.header.conditions, name]
    : e.header.conditions.filter((c) => c !== name);
  const parsed =
    forText === null ? null : parseDurationText(forText.trim().toLowerCase());
  const lasts = parsed === null ? null : durationText(parsed);
  const present = presentOf(e, world, ctx.minute);
  const output: ConditionOutput = {
    id,
    condition: name,
    op: input.op,
    conditions,
    ...(lasts === null || input.op === "remove" ? {} : { lasts }),
    ...(replaced === null
      ? {}
      : { replacedEnd: endText(replaced, ctx.minute) }),
    present,
  };
  const timers = withTimer(engine.timers, id, name, truth);
  const masks = withMask(engine.masks, id, name, shown, truth);
  if (conditions.length > MAX_CONDITIONS)
    return refuse("TOO_LARGE", "An entity holds at most 32 conditions.");
  if (timers.length > MAX_TIMERS)
    return refuse(
      "TOO_LARGE",
      `At most ${MAX_TIMERS} conditions with a duration at once.`,
    );
  const want = input.op === "add";
  const header = { ...e.header, conditions };
  return plan({
    command: "condition",
    summary: conditionWords(
      e.header.name,
      name,
      has,
      want,
      lasts !== null && want ? lasts : null,
    ),
    data: {
      id,
      op: input.op,
      name,
      ...(lasts !== null && input.op === "add" ? { lasts } : {}),
      had: has,
      // a container's closed or open: building the scene, as add is (review m13 P2-4)
      ...(name === CLOSED && isContainer(e) ? { container: true } : {}),
      // what the party's world had, where a --gm change left the truth otherwise
      ...(shownBefore.held !== has ? { shownHad: shownBefore.held } : {}),
      witnesses: present,
    },
    changes: [{ path: e.path, content: serializeEntityFile(header, e.body) }],
    state: { ...engine, timers, masks },
    output,
  });
}

/** An end as the GM reads it: the time it had left, or the round it came at. */
const endText = (end: NonNullable<Layer["end"]>, minute: number) => {
  if ("round" in end) return `until round ${end.round}`;
  const left = Math.max(0, end.minute - minute);
  return left % 1440 === 0 && left > 0
    ? `${left / 1440}d left`
    : left % 60 === 0 && left > 0
      ? `${left / 60}h left`
      : `${left}m left`;
};
