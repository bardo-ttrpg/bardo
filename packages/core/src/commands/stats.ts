import { type Refusal, refuse } from "../errors.ts";
import type { Entity } from "../world.ts";

/** The largest stat (fact or counter) a roll may add or subtract. */
export const MAX_STAT = 1_000_000;

/** The roller's value for each named stat, or why one cannot be used. */
export function statsOf(
  names: readonly string[],
  roller: Entity | null,
): Record<string, number> | Refusal {
  const stats: Record<string, number> = {};
  if (!names.length) return stats;
  if (!roller) return refuse("STAT_NEEDS_WHO");
  for (const name of names) {
    const key = name.toLowerCase();
    const value = roller.header.facts[key] ?? roller.header.counters[key];
    if (value === undefined)
      return refuse(
        "UNKNOWN_STAT",
        `${roller.header.id} has no fact or counter “${key}”.`,
      );
    if (typeof value !== "number" || !Number.isSafeInteger(value))
      return refuse(
        "STAT_NOT_NUMBER",
        `${roller.header.id}'s “${key}” is not a whole number.`,
      );
    if (Math.abs(value) > MAX_STAT)
      return refuse(
        "BAD_DICE",
        Object.hasOwn(roller.header.secret, key)
          ? `${roller.header.id}'s secret “${key}” is out of range; a stat added to a roll must be between -1,000,000 and 1,000,000.`
          : `${roller.header.id}'s “${key}” is ${value}; a stat added to a roll must be between -1,000,000 and 1,000,000.`,
      );
    stats[name] = value;
  }
  return stats;
}

/**
 * Whether a roll adds one of the roller's secret stats (a fact or counter that is also under
 * secret:): its total gives the value away, so summaries leave the total out (review m2 F5).
 */
export const addsSecretStat = (
  names: readonly string[],
  roller: Entity | null,
): boolean =>
  roller !== null &&
  names.some((n) => Object.hasOwn(roller.header.secret, n.toLowerCase()));

/** The id of the n-th roll (0-based) an event makes: r-<seq>, then r-<seq>-2, ... */
export const rollIdFor = (seq: number, n: number) =>
  n === 0 ? `r-${seq}` : `r-${seq}-${n + 1}`;
