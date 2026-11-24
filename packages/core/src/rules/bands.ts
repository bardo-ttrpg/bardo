import type { Expr } from "../dice/expr.ts";
import { exprRange } from "../dice/expr.ts";
import { elementAt } from "../guards.ts";

export const MAX_BANDS = 8;
export const MAX_BOUND = 1000;
const LABEL = /^[a-z][a-z0-9' _-]{0,39}$/;

export interface Band {
  readonly min: number | null;
  readonly max: number | null;
  readonly label: string;
}

const RANGE = /^(?:(\d{1,4})\+|(\d{1,4})-(\d{1,4})|-(\d{1,4})|(\d{1,4}))$/;

/** "10+:success" (or "10+: success") -> a band; null when it is not one. */
export function parseBand(text: string): Band | null {
  if (typeof text !== "string" || text.length > 64) return null;
  const colon = text.indexOf(":");
  if (colon < 0) return null;
  const range = text.slice(0, colon).trim();
  const label = text.slice(colon + 1).trim();
  if (!LABEL.test(label)) return null;
  const m = RANGE.exec(range);
  if (!m) return null;
  const n = (s: string | undefined) => (s === undefined ? null : Number(s));
  let min: number | null;
  let max: number | null;
  if (m[1] !== undefined) [min, max] = [n(m[1]), null];
  else if (m[2] !== undefined) [min, max] = [n(m[2]), n(m[3])];
  else if (m[4] !== undefined) [min, max] = [null, n(m[4])];
  else [min, max] = [n(m[5]), n(m[5])];
  if ((min ?? 0) > MAX_BOUND || (max ?? 0) > MAX_BOUND) return null;
  if (min !== null && max !== null && min > max) return null;
  return { min, max, label };
}

export const bandText = (b: Band) =>
  `${b.min !== null && b.max !== null ? (b.min === b.max ? `${b.min}` : `${b.min}-${b.max}`) : b.min !== null ? `${b.min}+` : `-${b.max}`}: ${b.label}`;

export type BandIssue =
  | "TOO_MANY_BANDS"
  | "DUPLICATE_LABEL"
  | "BAND_GAP_OR_OVERLAP"
  | "BANDS_DO_NOT_COVER_RANGE"
  | "BAND_UNREACHABLE";

/**
 * Whether bands written highest first tile every total `expr` can make: each band starts one
 * above the next, the outer bands reach the expression's extremes (open-ended when the roll adds
 * a named stat, whose value is unknown here), and no band lies out of reach. A rule's allowed
 * modifiers widen the totals it can make.
 */
export function bandIssues(
  bands: readonly Band[],
  expr: Expr,
  modifiers: { readonly min: number; readonly max: number } | null = null,
): BandIssue | null {
  if (bands.length < 2 || bands.length > MAX_BANDS) return "TOO_MANY_BANDS";
  if (new Set(bands.map((b) => b.label)).size !== bands.length)
    return "DUPLICATE_LABEL";
  for (const [i, b] of bands.entries()) {
    if (i > 0 && b.max === null) return "BAND_GAP_OR_OVERLAP";
    if (i < bands.length - 1 && b.min === null) return "BAND_GAP_OR_OVERLAP";
    const lower = bands[i + 1];
    if (lower && (lower.max === null || lower.max + 1 !== b.min))
      return "BAND_GAP_OR_OVERLAP";
  }
  const top = elementAt(bands, 0);
  const bottom = elementAt(bands, bands.length - 1);
  const rolled = exprRange(expr);
  const range =
    rolled === null
      ? null
      : {
          min: rolled.min + (modifiers?.min ?? 0),
          max: rolled.max + (modifiers?.max ?? 0),
        };
  if (range === null)
    return top.max === null && bottom.min === null
      ? null
      : "BANDS_DO_NOT_COVER_RANGE";
  if (
    (top.max !== null && top.max < range.max) ||
    (bottom.min !== null && bottom.min > range.min)
  )
    return "BANDS_DO_NOT_COVER_RANGE";
  for (const b of bands)
    if (
      (b.max !== null && b.max < range.min) ||
      (b.min !== null && b.min > range.max)
    )
      return "BAND_UNREACHABLE";
  return null;
}

/** The index of the band `total` lands in, or -1 (only for bands that do not tile). */
export function bandIndexFor(bands: readonly Band[], total: number): number {
  return bands.findIndex(
    (b) =>
      (b.min === null || total >= b.min) && (b.max === null || total <= b.max),
  );
}
