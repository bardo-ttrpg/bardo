import { isValidId } from "../campaign/path.ts";
import { isRecord } from "../guards.ts";
import { LINE_CONTROL } from "../text.ts";
import type { Entity } from "../world.ts";

/**
 * A rumour of something the world did, spreading along the ways from the place it started: a
 * place it reaches is told it once, and it stops spreading `rumourDays` after it started.
 */
export interface Rumour {
  /** `u` and 10 hex: made from what it tells of, so it names no count of anything. */
  readonly id: string;
  /**
   * What it tells of: a market's trouble or a faction's filled clock.
   */
  readonly of: "market" | "faction";
  readonly text: string;
  /** The day (0-based) it started. */
  readonly made: number;
  /**
   * The place it started at. Where it has reached since is worked out from this, the day and the
   * seed (sim/rumours.ts rumourDays), never stored: the state stays small whatever the world.
   */
  readonly from: string;
}

/**
 * What the world keeps between ticks (module simulation), in the engine state, so undo restores
 * it: each market's stock off its usual, by good (a good at its usual stock is left out), and the
 * rumours still spreading.
 */
export interface SimState {
  readonly stock?: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly rumours?: readonly Rumour[];
}

/**
 * What a state.json may hold of rumours: bounds of the reader, never a cap the ticks apply (a
 * rumour ends by its days alone). At most 4 market and 100 faction rumours start a day, and each
 * lasts at most 101 days.
 */
export const MAX_RUMOURS = 12_000;
export const MAX_RUMOUR_TEXT = 300;
export const MAX_STOCK_MARKETS = 4000;
export const MAX_STOCK_GOODS = 64;
export const MAX_STOCK = 1_000_000;
/** The most an exchange rate may stand off the pack's, either way, per mille. */
export const MAX_SHIFT = 900;

export const RUMOUR_ID = /^u[0-9a-f]{10}$/;
const GOOD = /^[^|,\p{Cc}]{1,40}$/u;
const nat = (x: unknown): x is number =>
  typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
const int = (x: unknown, max: number): x is number =>
  typeof x === "number" && Number.isSafeInteger(x) && Math.abs(x) <= max;

function parseRumour(x: unknown): Rumour | null {
  if (!isRecord(x)) return null;
  const { id, of, text, made, from } = x;
  if (
    (of !== "market" && of !== "faction") ||
    typeof id !== "string" ||
    !RUMOUR_ID.test(id) ||
    typeof text !== "string" ||
    text.trim() === "" ||
    text.length > MAX_RUMOUR_TEXT ||
    LINE_CONTROL.test(text) ||
    !nat(made) ||
    typeof from !== "string" ||
    !isValidId(from)
  )
    return null;
  return { id, of, text, made, from };
}

/** The `sim` part of a state.json; null when it is not one. */
export function parseSimState(x: unknown): SimState | null {
  if (!isRecord(x)) return null;
  if (Object.keys(x).some((k) => k !== "stock" && k !== "rumours")) return null;
  const stock: Record<string, Record<string, number>> = {};
  if (x.stock !== undefined) {
    if (!isRecord(x.stock)) return null;
    const markets = Object.entries(x.stock);
    if (markets.length > MAX_STOCK_MARKETS) return null;
    for (const [m, goods] of markets) {
      if (!isValidId(m) || !isRecord(goods)) return null;
      const g = Object.entries(goods);
      if (g.length > MAX_STOCK_GOODS) return null;
      const out: Record<string, number> = {};
      for (const [good, n] of g) {
        if (!GOOD.test(good) || !int(n, MAX_STOCK) || n === 0) return null;
        out[good] = n;
      }
      if (g.length) stock[m] = out;
    }
  }
  const rumours: Rumour[] = [];
  if (x.rumours !== undefined) {
    if (!Array.isArray(x.rumours) || x.rumours.length > MAX_RUMOURS)
      return null;
    for (const r of x.rumours) {
      const p = parseRumour(r);
      if (!p) return null;
      rumours.push(p);
    }
    if (new Set(rumours.map((r) => r.id)).size !== rumours.length) return null;
  }
  return simState(stock, rumours);
}

/** A sim state in its canonical form: markets and goods sorted, nothing empty kept. */
export function simState(
  stock: Readonly<Record<string, Readonly<Record<string, number>>>>,
  rumours: readonly Rumour[],
): SimState {
  const markets = Object.keys(stock)
    .sort()
    .flatMap((m) => {
      const goods = Object.entries(stock[m] ?? {})
        .filter(([, n]) => n !== 0)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      return goods.length ? [[m, Object.fromEntries(goods)] as const] : [];
    });
  return {
    ...(markets.length ? { stock: Object.fromEntries(markets) } : {}),
    ...(rumours.length ? { rumours } : {}),
  };
}

export const isEmptySim = (s: SimState | undefined) =>
  s === undefined || (s.stock === undefined && s.rumours === undefined);

/** The rate shifts of a state.json (per mille off the pack's rate, by currency); null when not. */
export function parseShifts(x: unknown): Record<string, number> | null {
  if (!isRecord(x)) return null;
  const out: Record<string, number> = {};
  const entries = Object.entries(x);
  if (entries.length > 8) return null;
  for (const [id, n] of entries) {
    if (!/^[a-z][a-z0-9-]{0,23}$/.test(id) || !int(n, MAX_SHIFT) || n === 0)
      return null;
    out[id] = n;
  }
  return Object.fromEntries(
    Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

export const nameOf = (entities: ReadonlyMap<string, Entity>, id: string) =>
  entities.get(id)?.header.name ?? id;
