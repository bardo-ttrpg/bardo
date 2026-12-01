import {
  actionText,
  COST,
  type Effect,
  type EffectAction,
  MAX_EFFECTS,
  parseAction,
  parseEffect,
} from "./effects.ts";
import { type GrowthParse, headerOf } from "./growth.ts";

/** How often a downtime activity rolls: each day, or each week of seven days. */
export type ActivityPeriod = "day" | "week";
export const ACTIVITY_PERIODS: readonly ActivityPeriod[] = ["day", "week"];
export const MAX_ACTIVITY_COSTS = 4;

/**
 * What one period of an activity costs. A counter of the one doing it, by a fixed amount; the
 * purse (module economy) is a kind of cost this Bardo reads but cannot pay yet, so an activity
 * that names one refuses until money comes.
 */
export type ActivityCost =
  | { readonly kind: "counter"; readonly action: EffectAction }
  | { readonly kind: "purse"; readonly amount: number };

/** A downtime activity (`rules/<id>.md`, `bardo: activity`): its check, how often it rolls, its cost and results. */
export interface ActivityRule {
  readonly id: string;
  readonly name: string | null;
  /** The check rule rolled each period (an approved `bardo: rule`, for its dice and bands). */
  readonly check: string;
  readonly every: ActivityPeriod;
  readonly costs: readonly ActivityCost[];
  /** What each band of the check does, as rule effects on `self`. */
  readonly results: readonly Effect[];
}

const ID = /^[a-z][a-z0-9_-]{0,63}$/;
const BLOCKS: ReadonlySet<string> = new Set(["cost", "results"]);

/** One cost line: `self <counter> -n`, or `purse -n` (the economy's). */
export function parseActivityCost(text: string): ActivityCost | null {
  const purse = /^purse -(\d{1,7})$/.exec(text.trim());
  if (purse) return { kind: "purse", amount: Number(purse[1]) };
  const action = parseAction(text);
  if (
    action?.kind !== "counter" ||
    action.who !== "self" ||
    action.change.kind !== "by" ||
    action.change.sign !== -1
  )
    return null;
  return { kind: "counter", action };
}

export const activityCostText = (c: ActivityCost) =>
  c.kind === "purse" ? `purse -${c.amount}` : actionText(c.action);

/** The counter an action changes, or null for a condition. */
const counterOf = (a: EffectAction) =>
  a.kind === "counter" ? a.counter : null;

export function parseActivity(text: string): GrowthParse<ActivityRule> {
  const h = headerOf(text, BLOCKS);
  if (!h.ok) return h;
  const { values, blocks } = h.header;
  const known = new Set(["bardo", "id", "name", "check", "every"]);
  for (const [k, v] of values)
    if (!known.has(k)) return { ok: false, issue: "UNKNOWN_KEY", line: v.line };
  if (values.get("bardo")?.value !== "activity")
    return { ok: false, issue: "BAD_KIND" };
  const id = values.get("id");
  if (!id || !ID.test(id.value))
    return { ok: false, issue: "BAD_ID", ...(id ? { line: id.line } : {}) };
  const check = values.get("check");
  if (!check || !ID.test(check.value))
    return {
      ok: false,
      issue: "BAD_ACTIVITY_CHECK",
      ...(check ? { line: check.line } : {}),
    };
  const every = values.get("every");
  if (!every || !(ACTIVITY_PERIODS as readonly string[]).includes(every.value))
    return {
      ok: false,
      issue: "BAD_PERIOD",
      ...(every ? { line: every.line } : {}),
    };
  const nameLine = values.get("name");
  let name: string | null = null;
  if (nameLine) {
    const v = nameLine.value.startsWith('"')
      ? (() => {
          try {
            const s: unknown = JSON.parse(nameLine.value);
            return typeof s === "string" ? s : null;
          } catch {
            return null;
          }
        })()
      : nameLine.value;
    if (v === null || v.trim() === "" || v.length > 80 || /\p{Cc}/u.test(v))
      return { ok: false, issue: "BAD_NAME", line: nameLine.line };
    name = v;
  }
  const costs: ActivityCost[] = [];
  for (const c of blocks.get("cost") ?? []) {
    const cost = parseActivityCost(c.text);
    if (!cost) return { ok: false, issue: "BAD_ACTIVITY_COST", line: c.line };
    costs.push(cost);
  }
  if (costs.length > MAX_ACTIVITY_COSTS)
    return { ok: false, issue: "TOO_MANY_COSTS" };
  const results: Effect[] = [];
  for (const r of blocks.get("results") ?? []) {
    const e = parseEffect(r.text);
    if (typeof e === "string" || e.band === COST || e.action.who !== "self")
      return { ok: false, issue: "BAD_RESULT", line: r.line };
    results.push(e);
  }
  if (results.length === 0) return { ok: false, issue: "NO_RESULTS" };
  if (results.length > MAX_EFFECTS)
    return { ok: false, issue: "TOO_MANY_RESULTS" };
  // a cost is paid for every period before any is rolled, so no result may change what it takes
  const paid = new Set(
    costs.flatMap((c) => (c.kind === "counter" ? [counterOf(c.action)] : [])),
  );
  if (results.some((r) => paid.has(counterOf(r.action))))
    return { ok: false, issue: "COST_IN_RESULTS" };
  return {
    ok: true,
    rule: {
      id: id.value,
      name,
      check: check.value,
      every: every.value as ActivityPeriod,
      costs,
      results,
    },
  };
}

export const ACTIVITY_ISSUE_TEXT: Readonly<Record<string, string>> = {
  BAD_ACTIVITY_CHECK: "check: names the rule rolled each period (a rule id)",
  BAD_PERIOD: "every: is day or week",
  BAD_ACTIVITY_COST:
    "a cost line is self <counter> -<n> (a fixed amount the one doing it pays each period), or purse -<n>",
  TOO_MANY_COSTS: `it has more than ${MAX_ACTIVITY_COSTS} costs`,
  BAD_RESULT:
    "a result line is <band>: self <what>, as a rule's effect (self skill +1, self gains tired for 1d)",
  NO_RESULTS: "it has no results",
  TOO_MANY_RESULTS: `it has more than ${MAX_EFFECTS} results`,
  COST_IN_RESULTS:
    "a result changes a counter a cost takes: each period's cost is paid from what there is before the first roll",
};
