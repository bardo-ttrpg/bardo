import type { SeenEvent } from "../sight/sight.ts";
import { seenFacts } from "./beliefs.ts";

/**
 * The progress clocks' values a player view believes, from its sight log alone (seenFacts, the
 * rule every fact follows): of each clock, its latest news. A clock it has no news of is not in it.
 */
export function seenClockValues(
  log: readonly SeenEvent[],
): ReadonlyMap<string, number> {
  const out = new Map<string, number>();
  for (const [k, v] of seenFacts(log)) {
    const at = k.lastIndexOf("#");
    if (k.slice(at + 1) === "progress" && typeof v === "number")
      out.set(k.slice(0, at), v);
  }
  return out;
}

/**
 * The clocks event `seq` ticked that the view saw, from its sight log alone: each clock its sight
 * of the event has news of, from the value it believed before (null: none) to the news.
 */
export function seenTicks(
  log: readonly SeenEvent[],
  seq: number,
): {
  readonly id: string;
  readonly before: number | null;
  readonly after: number;
}[] {
  const here = log.find((s) => s.seq === seq);
  if (here === undefined) return [];
  const before = seenClockValues(log.filter((s) => s.seq < seq));
  return (here.sight.facts ?? []).flatMap((f) =>
    f.key === "progress" && typeof f.after === "number" && f.claim === undefined
      ? [{ id: f.holder, before: before.get(f.holder) ?? null, after: f.after }]
      : [],
  );
}
