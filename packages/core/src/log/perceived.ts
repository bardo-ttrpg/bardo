/** The people a roll's line may name, and the key of its data that records who perceived each. */
const SEEN_BY = { who: "whoSeen", vs: "vsSeen", target: "targetSeen" } as const;
export type RollSide = keyof typeof SEEN_BY;

/** The key of a roll's data that records who perceived `side` as the roll was made. */
export const seenKey = (side: RollSide) => SEEN_BY[side];

/**
 * Whether one of `viewers` perceived `id` at a roll, as its data records it: they are that
 * person, or perceived them then (world/perception.ts) as its roller, opponent or target. Every
 * holder of a check's effect is one of these. A roll without the record (made before it was
 * kept) reads as perceived by no one but the person themself.
 */
export function rollPerceives(
  data: Readonly<Record<string, unknown>>,
  viewers: readonly string[],
  id: string,
): boolean {
  if (viewers.includes(id)) return true;
  return (Object.keys(SEEN_BY) as RollSide[]).some((side) => {
    const seen = data[SEEN_BY[side]];
    return (
      data[side] === id &&
      Array.isArray(seen) &&
      seen.some((w) => typeof w === "string" && viewers.includes(w))
    );
  });
}

/** What a player view's line reads in place of a roller or an opponent none of its viewers perceived. */
export const SOMEONE = "someone";
