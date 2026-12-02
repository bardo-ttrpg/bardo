import { canonicalExpr, statNames } from "../dice/expr.ts";
import { isRefusal, type Refusal, refuse } from "../errors.ts";
import { takesPart } from "../fight/roundsHolder.ts";
import type { Rng } from "../rng.ts";
import {
  ACTIVITY_ISSUE_TEXT,
  type ActivityRule,
  activityCostText,
  parseActivity,
} from "../rules/activity.ts";
import { COST, type Effect, effectText } from "../rules/effects.ts";
import { GROWTH_ISSUE_TEXT } from "../rules/growth.ts";
import { resolveCheck } from "../rules/resolve.ts";
import type { Rule } from "../rules/rule.ts";
import type { SimRecord } from "../sim/output.ts";
import type { EngineState } from "../state.ts";
import { minutesPerDay } from "../time/calendar.ts";
import { type ClockView, clockView } from "../time/clock.ts";
import { formatDuration, parseDuration } from "../time/duration.ts";
import type { Fired } from "../time/schedule.ts";
import { entitiesAfter } from "../time/timers.ts";
import type { Lens } from "../views/lens.ts";
import { fightSeenBy, presentAt } from "../world/perception.ts";
import { standingAt } from "../world/whereabouts.ts";
import type { CommitContext, Entity } from "../world.ts";
import {
  type AppliedEffect,
  type AppliedView,
  appliedView,
  applyEffects,
  type EffectWorld,
  effectsRefusal,
} from "./effects.ts";
import {
  engineOf,
  type FileWrite,
  type Plan,
  plan,
  type RollDraft,
} from "./plan.ts";
import { checkRule, type RollWorld } from "./roll.ts";
import { rollIdFor, statsOf } from "./stats.ts";
import {
  decideTimeAdvance,
  firedView,
  passedData,
  type TimeWorld,
} from "./time.ts";

/** The most periods one downtime rolls: a month of days, or thirty weeks. */
export const MAX_DOWNTIME_PERIODS = 30;
/** The most characters who spend one downtime together (--with). */
export const MAX_DOERS = 8;

/** An activity file as the CLI read it, or null when there is none. */
export type ActivityLookup = { readonly text: string } | null;

export interface DowntimeInput {
  readonly who: string;
  /** Others who spend the same span on the same activity, in the same event (--with). */
  readonly with: readonly string[];
  readonly activity: string;
  readonly duration: string;
  readonly reason: string | null;
}

/** One period of a downtime as it went: the roll, its band, and what its results and cost did. */
export interface DowntimePeriod {
  readonly n: number;
  readonly who: string;
  readonly roll: string;
  readonly total: number;
  readonly band: string | null;
  readonly applied: readonly AppliedEffect[];
}

export interface DowntimeOutput {
  readonly who: string;
  readonly doers: readonly string[];
  readonly activity: string;
  readonly activityName: string | null;
  readonly check: string;
  readonly every: string;
  readonly duration: string;
  readonly minutes: number;
  readonly from: ClockView;
  readonly to: ClockView;
  readonly reason: string | null;
  readonly periods: readonly DowntimePeriod[];
  /** What the clock passing fired, as time advance lists it. */
  readonly fired: readonly Fired[];
  /** What the world did on its own meanwhile (module simulation): the GM's reply's alone. */
  readonly sim?: SimRecord;
}

export interface DowntimeWorld extends TimeWorld {
  readonly activity: (id: string) => ActivityLookup;
  readonly rule: RollWorld["rule"];
  readonly recorded: RollWorld["recorded"];
  readonly combatOn: boolean;
}

const ACTIVITY_ID = /^[a-z][a-z0-9_-]{0,63}$/;

/** The activity `id`, or why it cannot be done. */
export function activityOf(
  id: string,
  lookup: (id: string) => ActivityLookup,
): ActivityRule | Refusal {
  if (!ACTIVITY_ID.test(id))
    return refuse("UNKNOWN_ACTIVITY", `“${id}” is not an activity id.`);
  const f = lookup(id);
  if (!f)
    return refuse(
      "UNKNOWN_ACTIVITY",
      `No activity file rules/${id}.md.`,
      "Write one (bardo: activity, with its check, every, cost and results), then run bardo check --accept.",
    );
  const p = parseActivity(f.text);
  if (!p.ok)
    return p.issue === "BAD_KIND"
      ? refuse(
          "UNKNOWN_ACTIVITY",
          `rules/${id}.md is not an activity (bardo: activity).`,
        )
      : refuse(
          "BAD_FILE",
          `rules/${id}.md does not read: ${ACTIVITY_ISSUE_TEXT[p.issue] ?? GROWTH_ISSUE_TEXT[p.issue] ?? p.issue}${p.line ? ` (line ${p.line})` : ""}.`,
          "Fix the file by hand, then run bardo check --accept.",
        );
  if (p.rule.id !== id)
    return refuse("BAD_FILE", `rules/${id}.md names a different id.`);
  return p.rule;
}

/**
 * The check the activity rolls, with its results and costs as the check's effects: its bands
 * decide, and the check's own effects are not the activity's (a training roll is not a hit).
 */
const asRule = (check: Rule, a: ActivityRule, periods: number): Rule => ({
  ...check,
  effects: [
    ...a.costs.flatMap((c): Effect[] =>
      c.kind === "counter"
        ? [
            {
              band: COST,
              action:
                periods === 1 ||
                c.action.kind !== "counter" ||
                c.action.change.kind !== "by"
                  ? c.action
                  : {
                      ...c.action,
                      change: {
                        ...c.action.change,
                        amount: c.action.change.amount * periods,
                      },
                    },
            },
          ]
        : [],
    ),
    ...a.results,
  ],
});

/** Durations are written as time advance's, and `2w` for whole weeks. */
const weeks = (d: string) =>
  d.trim().replace(/^(\d{1,2})w$/i, (_, n) => `${Number(n) * 7}d`);

/**
 * `bardo downtime <who> <activity> --for <duration>`: one event. The clock runs the whole span (what
 * is scheduled on the way fires, as with time advance), then each period's check is rolled and
 * its cost and the results of its band applied, in order, as the downtime ends. Every refusal
 * comes before the first die: the activity, the check (approved), the span (whole periods, at
 * most MAX_DOWNTIME_PERIODS), the stats, and every period's cost, paid from what there is now.
 */
export function decideDowntime(
  input: DowntimeInput,
  world: DowntimeWorld,
  ctx: CommitContext,
  rng: Rng,
): Plan<DowntimeOutput> | Refusal {
  const ids = [...new Set([input.who, ...input.with])];
  if (ids.length > MAX_DOERS)
    return refuse("USAGE", `At most ${MAX_DOERS} spend one downtime together.`);
  const doers: Entity[] = [];
  for (const id of ids) {
    const e = world.entities.get(id);
    if (!e || (e.header.kind !== "character" && e.header.kind !== "npc"))
      return refuse(
        "UNKNOWN_ENTITY",
        `No character or NPC has the id “${id}”.`,
      );
    doers.push(e);
  }
  const who = doers[0] as Entity;
  const party = world.config.party.includes(who.header.id);
  if (doers.some((d) => world.config.party.includes(d.header.id) !== party))
    return refuse(
      "USAGE",
      "An NPC's downtime is the GM's and a party character's the party's: spend them in two downtimes.",
    );
  const a = activityOf(input.activity, world.activity);
  if (isRefusal(a)) return a;
  if (a.costs.some((c) => c.kind === "purse"))
    return refuse(
      "BAD_FILE",
      `rules/${a.id}.md costs from the purse, which this campaign has no money for yet.`,
      "Write the cost as a counter (self <counter> -<n>) until the economy module keeps purses.",
    );
  const check = checkRule(a.check, world);
  if (isRefusal(check)) return check;
  const bands = new Set(check.bands.map((b) => b.label));
  const stray = a.results.find((r) => !bands.has(r.band));
  if (stray)
    return refuse(
      "BAD_FILE",
      `rules/${a.id}.md names the band “${stray.band}”, which the check ${check.id} does not have.`,
      `Its bands: ${[...bands].join(", ") || "none"}.`,
    );
  const engine0 = engineOf(ctx);
  // downtime is time away from a fight: refused while the party's views show one (m10-fixes-8's
  // rule, as roundsRefusal reads it) or one of its own doers is in it; a fight the party does
  // not see runs on as time passes, as under time advance, and never decides the reply (review
  // m15 NONINTERFERENCE_RUNS=40: any running fight was refused, which told of a far one)
  const fight = engine0.fight;
  const standing = fight
    ? standingAt(world.entities, world.calendar, engine0.clock)
    : null;
  if (
    fight &&
    standing &&
    (doers.some((d) => takesPart(fight, d, standing)) ||
      fightSeenBy(world.config.party, fight, standing, world.config.party))
  )
    return refuse(
      "FIGHT_ACTIVE",
      "A fight is running: downtime is time away from it.",
      "End the fight with bardo fight end first.",
    );
  const perDay = minutesPerDay(world.calendar);
  const d = parseDuration(weeks(input.duration), perDay);
  const period = a.every === "week" ? 7 * perDay : perDay;
  if (!d.ok)
    return refuse(
      "BAD_DURATION",
      "The span looks like 3d, 7d or 2w: at most 100 days.",
      "Split a longer one into several downtimes.",
    );
  if (d.minutes % period !== 0 || d.minutes === 0)
    return refuse(
      "BAD_DURATION",
      `${a.id} rolls every ${a.every}, so it runs for whole ${a.every}s: --for ${a.every === "week" ? "7d or 2w" : "1d or 3d"}.`,
    );
  const periods = d.minutes / period;
  if (periods > MAX_DOWNTIME_PERIODS)
    return refuse(
      "BAD_DURATION",
      `At most ${MAX_DOWNTIME_PERIODS} ${a.every}s of downtime at once.`,
      "Split it into several downtimes.",
    );
  if (
    input.reason !== null &&
    (input.reason.length > 200 || /\p{Cc}/u.test(input.reason))
  )
    return refuse(
      "BAD_TEXT",
      "--reason must be one line of up to 200 characters.",
    );
  const time = decideTimeAdvance(
    { duration: `${d.minutes}m`, reason: input.reason },
    world,
    ctx,
  );
  if (isRefusal(time)) return time;
  const after = time.state ?? engine0;
  let entities = entitiesAfter(world.entities, time.changes);
  const effectWorld: EffectWorld & { entities: ReadonlyMap<string, Entity> } = {
    engine: after,
    combatOn: world.combatOn,
    defeat: null,
    minutesPerDay: perDay,
    party: world.config.party,
    entities,
    calendar: world.calendar,
    // an NPC's downtime is the GM's: its dice, its counters and its conditions
    gm: !party,
  };
  const names = statNames(check.expr);
  for (const d0 of doers) {
    const self = entities.get(d0.header.id) ?? d0;
    const stats0 = statsOf(names, self);
    if (isRefusal(stats0)) return stats0;
    // every period's cost, paid from what there is now; every band's results, once
    const all = effectsRefusal(
      asRule(check, a, periods),
      self,
      [{ self, target: null }],
      effectWorld,
    );
    if (all) return all;
  }
  const one = asRule(check, a, 1);
  const rolls: RollDraft[] = [];
  const writes = new Map<string, FileWrite>(
    time.changes.map((c) => [c.path, c]),
  );
  let engine: EngineState = after;
  const done: DowntimePeriod[] = [];
  const reason = input.reason ?? `downtime: ${a.id}`;
  for (let n = 1; n <= periods; n++)
    for (const doer of doers) {
      const id0 = doer.header.id;
      const now = entities.get(id0) ?? doer;
      const stats = statsOf(names, now);
      if (isRefusal(stats)) return stats;
      const r = resolveCheck(rng, check, stats);
      const id = rollIdFor(ctx.seq, rolls.length);
      rolls.push({
        id,
        expr: canonicalExpr(check.expr),
        who: id0,
        reason: `${reason} (${n} of ${periods})`,
        check: check.id,
        terms: r.roll.terms,
        total: r.roll.total,
        band: r.band,
        ...(r.natural ? { naturalBand: r.natural } : {}),
        ...(party ? {} : { gm: true as const }),
      });
      const applied = applyEffects(
        rng,
        one,
        r.band,
        now,
        { self: now, target: null },
        { ...effectWorld, engine, entities },
        { seq: ctx.seq, firstRoll: rolls.length, reason, gm: !party },
      );
      rolls.push(...applied.rolls);
      for (const c of applied.changes) writes.set(c.path, c);
      entities = entitiesAfter(entities, applied.changes);
      engine = {
        ...engine,
        timers: applied.timers,
        masks: applied.masks,
        told: applied.told,
      };
      done.push({
        n,
        who: id0,
        roll: id,
        total: r.roll.total,
        band: r.band,
        applied: applied.applied,
      });
    }
  const span = formatDuration(d.minutes, perDay);
  const name = doers.map((x) => x.header.name).join(", ");
  const outcome = done
    .map(
      (p) =>
        `${doers.length > 1 ? `${p.who} ` : ""}${p.total}${p.band ? ` ${p.band}` : ""}`,
    )
    .join(", ");
  const changed = done.flatMap((p) => p.applied.map((x) => x.effect));
  const witnesses = party
    ? [
        ...new Set(
          doers.flatMap((x) =>
            presentAt(
              x,
              world.entities,
              world.calendar,
              engine0.clock,
              world.config.party,
            ),
          ),
        ),
      ]
    : [];
  return plan({
    command: "downtime",
    summary: `${name} spent ${span} on ${a.name ?? a.id} (${check.id}, every ${a.every}): ${outcome}${changed.length ? `; ${[...new Set(changed)].join("; ")}` : ""}. ${time.summary}`,
    data: {
      action: "spend",
      who: input.who,
      doers: ids,
      party,
      activity: a.id,
      check: check.id,
      every: a.every,
      minutes: d.minutes,
      from: engine0.clock,
      to: after.clock,
      reason: input.reason,
      periods: done.map((p) => ({
        n: p.n,
        who: p.who,
        roll: p.roll,
        total: p.total,
        band: p.band,
      })),
      effects: { applied: done.flatMap((p) => p.applied) },
      seen: witnesses,
      ...(party ? {} : { gm: true }),
      ...passedData(d.minutes, after.clock, world.calendar),
      fired: time.data.fired,
      ...(time.data.ticked ? { ticked: time.data.ticked } : {}),
      ...(time.data.ended
        ? { ended: time.data.ended, shown: time.data.shown }
        : {}),
      ...(time.data.met ? { met: time.data.met } : {}),
      ...(time.data.sim ? { sim: time.data.sim } : {}),
    },
    changes: [...writes.values()],
    // the checks the party reads, then the world's dice, numbered in their own space
    rolls: [...rolls, ...time.rolls],
    state: engine,
    output: {
      who: input.who,
      doers: ids,
      activity: a.id,
      activityName: a.name,
      check: check.id,
      every: a.every,
      duration: span,
      minutes: d.minutes,
      from: clockView(engine0.clock, world.calendar),
      to: clockView(after.clock, world.calendar),
      reason: input.reason,
      periods: done,
      fired: time.output.fired,
      ...(time.output.sim ? { sim: time.output.sim } : {}),
    },
    warnings: time.warnings,
  });
}

/** A downtime as the GM's reply shows it: every period, every result, names as known. */
export const downtimeView = (o: DowntimeOutput, lens: Lens) => ({
  ...o,
  fired: firedView(lens, o.fired).fired,
  who: lens.display(o.who),
  doers: o.doers.map((d) => lens.display(d)),
  periods: o.periods.map((p) => ({
    n: p.n,
    who: lens.display(p.who),
    roll: p.roll,
    total: p.total,
    band: p.band,
    applied: p.applied.map((x): AppliedView => appliedView(x, lens)),
  })),
});
export type DowntimeView = ReturnType<typeof downtimeView>;

/** The cost lines of an activity, as written. */
export const activityCosts = (a: ActivityRule) => a.costs.map(activityCostText);
export { effectText };
