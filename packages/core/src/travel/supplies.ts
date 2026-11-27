import type { Warning } from "../errors.ts";
import type { SuppliesRule } from "../rules/supplies.ts";
import { carrierOf } from "../world/perception.ts";
import type { Entity } from "../world.ts";

/**
 * What one journey spends of the party's supplies (rules/supplies.ts): each calendar day it
 * touches, from the day it sets out to the day it arrives, that no journey spent already (the
 * engine's `supplied`), spends the rule's amounts from the stock's counters, once whoever
 * travels takes the stock along (it travels, or a traveller carries it). A counter never goes
 * below 0; running short and running low are warnings, never a refusal.
 */
export interface SupplySpend {
  readonly stock: string;
  /** The days (0-based) it paid for. */
  readonly days: readonly number[];
  readonly counters: readonly {
    readonly counter: string;
    readonly before: number;
    readonly after: number;
    /** How much it lacked. */
    readonly short?: number;
  }[];
  /** The stock's counters are the party's (a party character, or a thing one of them carries). */
  readonly party: boolean;
}

export interface SuppliesOut {
  readonly spent: SupplySpend | null;
  /** The new `supplied`: the last day paid. */
  readonly supplied: number | undefined;
  readonly warnings: readonly Warning[];
  /** The stock entity as it is after (its counters changed), when it spent. */
  readonly stock: Entity | null;
}

/** Whether the stock's counters are the party's: the stock is a party character or one of them carries it. */
export const partyHoldsStock = (
  stock: Entity,
  standing: ReadonlyMap<string, Entity>,
  party: readonly string[],
) =>
  party.includes(stock.header.id) ||
  (stock.header.kind === "thing" &&
    party.includes(carrierOf(stock, standing) ?? ""));

const RULE_PATH = "rules/supplies.md";

/** A warning about the stock, for the party's view only where its counters are the party's. */
const warning = (code: string, message: string, party: boolean): Warning => ({
  code,
  message,
  path: RULE_PATH,
  ...(party ? {} : { view: "gm" as const }),
});

/** How many days the stock's counters last at the rule's spend: the fewest over its counters. */
export const daysLeft = (
  rule: SuppliesRule,
  counters: Readonly<Record<string, number | string | boolean>>,
) =>
  Math.min(
    ...rule.spend.map((s) => {
      const v = counters[s.counter];
      return typeof v === "number" ? Math.floor(Math.max(0, v) / s.n) : 0;
    }),
  );

/** The SUPPLIES_LOW warning, when the counters last fewer days than the rule's `low`. */
export function lowWarning(
  rule: SuppliesRule,
  counters: Readonly<Record<string, number | string | boolean>>,
  name: string,
  party: boolean,
): Warning | null {
  const left = daysLeft(rule, counters);
  return left < rule.low
    ? warning(
        "SUPPLIES_LOW",
        `${name}'s supplies are low: ${rule.spend.map((s) => `${s.counter} ${counters[s.counter] ?? 0}`).join(", ")}, ${left} day(s) of travel left.`,
        party,
      )
    : null;
}

export function spendSupplies(input: {
  readonly rule: SuppliesRule | null;
  /** The entities as they stand as the journey sets out. */
  readonly standing: ReadonlyMap<string, Entity>;
  readonly movers: ReadonlySet<string>;
  readonly party: readonly string[];
  readonly supplied: number | undefined;
  readonly firstDay: number;
  readonly lastDay: number;
  /** How the reply's view names the stock (its lens): never a name it has not learned. */
  readonly name?: (id: string) => string;
}): SuppliesOut {
  const none = {
    spent: null,
    supplied: input.supplied,
    warnings: [],
    stock: null,
  };
  const rule = input.rule;
  if (rule === null) return none;
  const stock = input.standing.get(rule.stock);
  // the supplies are the party's: a journey no party character goes on spends none (review m14 P3-7)
  if (!stock || ![...input.movers].some((m) => input.party.includes(m)))
    return none;
  const named = input.name?.(stock.header.id) ?? stock.header.name;
  const party = partyHoldsStock(stock, input.standing, input.party);
  const goes =
    input.movers.has(stock.header.id) ||
    (stock.header.kind === "thing" &&
      input.movers.has(carrierOf(stock, input.standing) ?? ""));
  const days: number[] = [];
  for (let d = input.firstDay; d <= input.lastDay; d++)
    if (input.supplied === undefined || d > input.supplied) days.push(d);
  if (days.length === 0) return none;
  if (!goes)
    return {
      ...none,
      warnings: [
        warning(
          "SUPPLIES_SHORT",
          `The party travelled ${days.length} day(s) without its supplies (${named} stayed behind): nothing was spent.`,
          // that they set out without it the party knows; its counters it is not told
          true,
        ),
      ],
    };
  const counters = rule.spend.map((s) => {
    const was = stock.header.counters[s.counter];
    const before = typeof was === "number" ? was : 0;
    const need = s.n * days.length;
    const after = Math.max(0, before - need);
    return {
      counter: s.counter,
      before,
      after,
      ...(need > before ? { short: need - before } : {}),
    };
  });
  const after = {
    ...stock.header.counters,
    ...Object.fromEntries(counters.map((c) => [c.counter, c.after])),
  };
  const warnings: Warning[] = [];
  const short = counters.filter((c) => c.short !== undefined);
  if (short.length)
    warnings.push(
      warning(
        "SUPPLIES_SHORT",
        `${named} ran short on the way: ${short.map((c) => `${c.counter} lacked ${c.short}`).join(", ")}. What going without does is the rules' (or yours).`,
        party,
      ),
    );
  const low = lowWarning(rule, after, named, party);
  if (low && !short.length) warnings.push(low);
  return {
    spent: { stock: stock.header.id, days, counters, party },
    supplied: days.at(-1),
    warnings,
    stock: { ...stock, header: { ...stock.header, counters: after } },
  };
}
