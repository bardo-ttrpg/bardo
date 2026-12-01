import { isRecord } from "../guards.ts";
import { hasControl } from "../text.ts";

/** One coin of a currency: its worth in the currency's smallest coin. */
export interface Coin {
  /** What an amount writes it as: `2s6p` (lowercase letters). */
  readonly id: string;
  readonly name: string;
  readonly worth: number;
}

/**
 * A kind of money in the world pack: its coins, smallest first (worth 1), and its exchange rate:
 * `rate: [a, b]`, a of its smallest coins are worth b of the base currency's smallest coins. The
 * first currency of the pack is the base, at [1, 1].
 */
export interface Currency {
  readonly id: string;
  readonly name: string;
  readonly coins: readonly Coin[];
  readonly rate?: readonly [number, number];
}

/** An exchange rate: a of a currency's smallest coins are worth b of the base's. */
export type Rate = readonly [number, number];

/** The currency a pack without currencies has (an older pack): one coin, worth 1. */
export const DEFAULT_CURRENCY: Currency = {
  id: "coin",
  name: "Coins",
  coins: [{ id: "c", name: "coin", worth: 1 }],
};

export const MAX_CURRENCIES = 8;
export const MAX_COINS = 6;
export const MAX_COIN_WORTH = 1_000_000;
export const MAX_RATE_PART = 1_000_000;
/** The most an amount, a price or a purse holds: a counter's bound. */
export const MAX_AMOUNT = 1_000_000_000;

const CURRENCY_ID = /^[a-z][a-z0-9-]{0,23}$/;
const COIN_ID = /^[a-z]{1,8}$/;

/** The counter a purse keeps a currency in, on its holder: `purse.<currency>`. */
export const PURSE_PREFIX = "purse.";
export const purseKey = (currency: string) => `${PURSE_PREFIX}${currency}`;
export const currencyOfKey = (key: string): string | null =>
  key.startsWith(PURSE_PREFIX) ? key.slice(PURSE_PREFIX.length) : null;

const smallestFirst = (c: Currency) =>
  [...c.coins].sort((a, b) => a.worth - b.worth);

/** An amount in a currency's coins, largest first: `2s 6p`; `0p` for none. */
export function amountText(n: number, c: Currency): string {
  const coins = smallestFirst(c).reverse();
  const smallest = coins.at(-1);
  if (n === 0 || smallest === undefined) return `0${smallest?.id ?? ""}`;
  const parts: string[] = [];
  let left = Math.abs(n);
  for (const coin of coins) {
    const k = Math.floor(left / coin.worth);
    if (k > 0) parts.push(`${k}${coin.id}`);
    left -= k * coin.worth;
  }
  return `${n < 0 ? "-" : ""}${parts.join(" ")}`;
}

/** An amount with its currency's name: `2s 6p (Crowns)`. */
export const moneyText = (n: number, c: Currency) =>
  `${amountText(n, c)} (${c.name})`;

/**
 * An amount as typed: a whole number of the smallest coin (`30`), or coins by their ids (`2s6p`,
 * `2s 6p`). Null when it is not one, or names a coin the currency lacks, or is too large.
 */
export function parseAmount(text: string, c: Currency): number | null {
  const t = text.trim().toLowerCase();
  if (/^\d{1,10}$/.test(t)) {
    const n = Number(t);
    return n <= MAX_AMOUNT ? n : null;
  }
  const parts = [...t.replace(/\s+/g, "").matchAll(/(\d{1,10})([a-z]{1,8})/g)];
  if (
    parts.length === 0 ||
    parts.map((m) => m[0]).join("") !== t.replace(/\s+/g, "")
  )
    return null;
  let n = 0;
  const used = new Set<string>();
  for (const m of parts) {
    const coin = c.coins.find((x) => x.id === m[2]);
    if (!coin || used.has(coin.id)) return null;
    used.add(coin.id);
    n += Number(m[1]) * coin.worth;
  }
  return n <= MAX_AMOUNT ? n : null;
}

/**
 * An amount in currency `from` changed into currency `to` at their rates, rounded so that whoever
 * changes money never gains by the rounding: `up` for what a buyer pays (the seller gets at
 * least the price), `down` for what a seller is paid.
 */
export function convert(
  amount: number,
  from: Rate,
  to: Rate,
  round: "up" | "down",
): number {
  // amount × (b_from / a_from) × (a_to / b_to), exact in integers
  const num = BigInt(amount) * BigInt(from[1]) * BigInt(to[0]);
  const den = BigInt(from[0]) * BigInt(to[1]);
  const q = num / den;
  const out = round === "up" && q * den < num ? q + 1n : q;
  // more than any purse holds: the caller refuses it
  return out > BigInt(Number.MAX_SAFE_INTEGER)
    ? Number.POSITIVE_INFINITY
    : Number(out);
}

/** A rate as text: `2 pf = 5 p` reads `2pf = 5p`. */
export const rateText = (r: Rate, c: Currency, base: Currency) =>
  `${amountText(r[0], c)} = ${amountText(r[1], base)}`;

const word = (x: unknown, max: number): x is string =>
  typeof x === "string" &&
  x.length >= 1 &&
  x.length <= max &&
  x === x.trim() &&
  !hasControl(x) &&
  !/[|,]|<!--|-->/.test(x);
const int = (x: unknown, lo: number, hi: number): x is number =>
  typeof x === "number" && Number.isSafeInteger(x) && x >= lo && x <= hi;

/** Validates a pack's `currencies`: ids, names, coins smallest first from worth 1, rates. */
export function validateCurrencies(
  raw: unknown,
  bad: (at: string, message: string) => void,
): readonly string[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_CURRENCIES) {
    bad("currencies", `must be a list of 1 to ${MAX_CURRENCIES} currencies`);
    return [];
  }
  const ids: string[] = [];
  for (const [i, c] of raw.entries()) {
    const at = `currencies[${i}]`;
    if (!isRecord(c)) {
      bad(at, "must be an object");
      continue;
    }
    for (const k of Object.keys(c))
      if (!["id", "name", "coins", "rate"].includes(k))
        bad(`${at}.${k}`, "is not a currency field");
    if (typeof c.id !== "string" || !CURRENCY_ID.test(c.id))
      bad(`${at}.id`, "must be an id: lowercase letters, digits and dashes");
    else if (ids.includes(c.id)) bad(`${at}.id`, "names a currency twice");
    else ids.push(c.id);
    if (!word(c.name, 30)) bad(`${at}.name`, "must be a short name");
    const coins = c.coins;
    if (!Array.isArray(coins) || coins.length < 1 || coins.length > MAX_COINS)
      bad(`${at}.coins`, `must be a list of 1 to ${MAX_COINS} coins`);
    else {
      const seen = new Set<string>();
      let last = 0;
      for (const [j, k] of coins.entries()) {
        const cat = `${at}.coins[${j}]`;
        if (
          !isRecord(k) ||
          Object.keys(k).some((f) => !["id", "name", "worth"].includes(f)) ||
          typeof k.id !== "string" ||
          !COIN_ID.test(k.id) ||
          !word(k.name, 30) ||
          !int(k.worth, 1, MAX_COIN_WORTH)
        ) {
          bad(
            cat,
            'must be {"id": "<1 to 8 lowercase letters>", "name": "<word>", "worth": <whole number from 1>}',
          );
          continue;
        }
        if (seen.has(k.id)) bad(`${cat}.id`, "names a coin twice");
        seen.add(k.id);
        if (j === 0 ? k.worth !== 1 : k.worth <= last)
          bad(
            `${cat}.worth`,
            j === 0
              ? "must be 1: the first coin is the smallest"
              : "must be more than the coin before it",
          );
        last = k.worth;
      }
    }
    if (c.rate !== undefined) {
      const r = c.rate;
      if (
        !Array.isArray(r) ||
        r.length !== 2 ||
        !int(r[0], 1, MAX_RATE_PART) ||
        !int(r[1], 1, MAX_RATE_PART)
      )
        bad(
          `${at}.rate`,
          "must be [a, b]: a of its smallest coins are worth b of the base currency's smallest coins",
        );
      else if (i === 0 && r[0] !== r[1])
        bad(
          `${at}.rate`,
          "must be left out, or [1, 1]: the first currency is the base",
        );
    }
  }
  return ids;
}

/** The rate a currency was given in the pack, the base's [1, 1]. */
export const packRate = (c: Currency): Rate => c.rate ?? [1, 1];

/** A rate as the engine state keeps it, or null when it is not one. */
export const isRate = (x: unknown): x is Rate =>
  Array.isArray(x) &&
  x.length === 2 &&
  int(x[0], 1, MAX_RATE_PART) &&
  int(x[1], 1, MAX_RATE_PART);
