import { isManagedKey, validKey } from "../entity/entityFile.ts";
import { groupAt } from "../guards.ts";
import { type GrowthParse, headerOf } from "./growth.ts";

/**
 * The campaign's supplies rule (`rules/supplies.md`, `bardo: supplies`), written by the agent
 * from the rulebook in its own words: whose counters hold the party's supplies (`stock`), what
 * one day of travel spends of each (`spend`), and how many days' worth left is low (`low`).
 * travel/supplies.ts spends them.
 */
export interface SuppliesRule {
  readonly id: string;
  /** The thing or character whose counters are the supplies. */
  readonly stock: string;
  readonly spend: readonly { readonly counter: string; readonly n: number }[];
  /** Fewer days' worth left than this warns SUPPLIES_LOW. */
  readonly low: number;
}

export const MAX_SUPPLY_COUNTERS = 8;
export const MAX_SUPPLY_SPEND = 1000;
export const MAX_SUPPLY_LOW = 30;
const ID = /^[a-z][a-z0-9_-]{0,63}$/;

export const SUPPLIES_ISSUE_TEXT: Readonly<Record<string, string>> = {
  BAD_STOCK: "stock is the id of the thing or character that holds them",
  BAD_SUPPLY:
    "each spend line is  - <counter>: <whole number from 1 to 1000>, a counter at most once",
  NO_SPEND: "spend lists at least one counter, at most 8",
  BAD_LOW: "low is a whole number of days from 0 to 30",
};

export function parseSupplies(text: string): GrowthParse<SuppliesRule> {
  const h = headerOf(text);
  if (!h.ok) return h;
  const { values, blocks } = h.header;
  for (const [k, v] of values)
    if (!["bardo", "id", "stock", "low"].includes(k))
      return { ok: false, issue: "UNKNOWN_KEY", line: v.line };
  for (const [k, items] of blocks)
    if (k !== "spend")
      return { ok: false, issue: "UNKNOWN_KEY", line: items[0]?.line };
  if (values.get("bardo")?.value !== "supplies")
    return { ok: false, issue: "BAD_HEADER" };
  const id = values.get("id")?.value ?? "";
  if (!ID.test(id))
    return { ok: false, issue: "BAD_ID", line: values.get("id")?.line };
  const stock = values.get("stock");
  if (!stock || !ID.test(stock.value))
    return { ok: false, issue: "BAD_STOCK", line: stock?.line };
  const low = values.get("low");
  const lowN = low === undefined ? 2 : Number(low.value);
  if (
    low !== undefined &&
    (!/^\d{1,2}$/.test(low.value) || lowN > MAX_SUPPLY_LOW)
  )
    return { ok: false, issue: "BAD_LOW", line: low.line };
  const items = blocks.get("spend") ?? [];
  if (items.length < 1 || items.length > MAX_SUPPLY_COUNTERS)
    return { ok: false, issue: "NO_SPEND" };
  const spend: { counter: string; n: number }[] = [];
  for (const item of items) {
    const m = /^([a-z][a-z0-9_.-]{0,79}): ?(\d{1,4})$/.exec(item.text);
    const counter = m ? groupAt(m, 1) : "";
    const n = m ? Number(groupAt(m, 2)) : 0;
    if (
      !m ||
      !validKey(counter) ||
      isManagedKey(counter) ||
      n < 1 ||
      n > MAX_SUPPLY_SPEND ||
      spend.some((x) => x.counter === counter)
    )
      return { ok: false, issue: "BAD_SUPPLY", line: item.line };
    spend.push({ counter, n });
  }
  return { ok: true, rule: { id, stock: stock.value, spend, low: lowN } };
}
