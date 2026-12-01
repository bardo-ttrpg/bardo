import type { SimChange, TickKind } from "./results.ts";
import { MAX_SHIFT } from "./state.ts";
import type { SimWorld, Tick } from "./tick.ts";

/**
 * Exchange rates (the economy module): each currency but the base drifts a little a day, by one
 * d100 from -rateDrift to +rateDrift per mille (a summed tick by as much as its days allow), never
 * past rateCap off the pack's rate. The state keeps only the shift; the pack keeps the rate.
 */
export function ratesTick(t: Tick): void {
  const m = t.w.markets;
  if (!m || t.w.tuning.rateDrift === 0) return;
  const { rateDrift, rateCap } = t.w.tuning;
  const cap = Math.min(rateCap, MAX_SHIFT);
  const span = Math.round(rateDrift * Math.sqrt(t.days));
  for (const c of [...m.currencies].sort()) {
    const d = t.dice.for(`rate:${c}`).d100();
    const by = Math.round(((d - 50.5) / 49.5) * span);
    const now = Math.max(-cap, Math.min(cap, (t.shifts[c] ?? 0) + by));
    if (now === 0) delete t.shifts[c];
    else t.shifts[c] = now;
  }
}

/** One result per currency whose rate moved in the event: how far, and where it stands. */
export function rateResults(
  before: Readonly<Record<string, number>>,
  after: Readonly<Record<string, number>>,
  w: SimWorld,
): {
  kind: TickKind;
  text: string;
  changes: SimChange[];
}[] {
  if (!w.markets) return [];
  return [...w.markets.currencies].sort().flatMap((c) => {
    const by = (after[c] ?? 0) - (before[c] ?? 0);
    if (by === 0) return [];
    const pct = (n: number) => `${n >= 0 ? "+" : ""}${(n / 10).toFixed(1)}%`;
    return [
      {
        kind: "rate" as const,
        text: `${c} moved ${pct(by)} against the base (now ${pct(after[c] ?? 0)} off the pack's rate)`,
        changes: [{ kind: "rate" as const, currency: c, by }],
      },
    ];
  });
}
