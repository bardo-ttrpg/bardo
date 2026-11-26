/** The people a roll's line may name, and the key of its data that records who perceived each. */
const SEEN_BY = { who: "whoSeen", vs: "vsSeen", target: "targetSeen" } as const;
export type RollSide = keyof typeof SEEN_BY;

/**
 * Whether one of `viewers` perceived `id` at a roll, as its data records it: they are that
 * person, or perceived them then (world/perception.ts) as its roller, opponent or target. Every
 * holder of a check's effect is one of these. A roll made before Bardo kept who perceived each
 * side recorded only who saw it (`seen`): for one that cannot have been forced, whose sides all
 * stood together, that is who perceived each of them. One that may have been forced, whose sides
 * may have stood apart, reads as perceived by no one but the person themself: `forced`, or a
 * reason, which a forced roll needs, since main before M10 left `forced` off a forced check
 * without effects (docs/perception.md, "Old events").
 */
export function rollPerceives(
  data: Readonly<Record<string, unknown>>,
  viewers: readonly string[],
  id: string,
): boolean {
  if (viewers.includes(id)) return true;
  const sides = Object.keys(SEEN_BY) as RollSide[];
  const viewed = (seen: unknown) =>
    Array.isArray(seen) &&
    seen.some((w) => typeof w === "string" && viewers.includes(w));
  if (sides.every((side) => data[SEEN_BY[side]] === undefined))
    return (
      data.forced !== true &&
      (data.reason === undefined || data.reason === null) &&
      sides.some((side) => data[side] === id) &&
      viewed(data.seen)
    );
  return sides.some((side) => data[side] === id && viewed(data[SEEN_BY[side]]));
}

/** What a player view's line reads in place of a roller or an opponent none of its viewers perceived. */
export const SOMEONE = "someone";
