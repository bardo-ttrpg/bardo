// The tally a fight reports when it ends. Ported from the old rules/encounterTally.ts, which
// counted the three 24XX result tiers; here a band is whatever the campaign's rule calls it,
// and Bardo decides nothing from the counts (what they mean is the rules' and the GM's call).
export interface Tally {
  readonly checks: number;
  readonly bands: Readonly<Record<string, number>>;
  // Checks whose rule has no bands.
  readonly plain: number;
}

export function tally(
  rolls: readonly { readonly band?: string | null }[],
): Tally {
  const bands: Record<string, number> = {};
  let plain = 0;
  for (const r of rolls) {
    if (typeof r.band === "string") bands[r.band] = (bands[r.band] ?? 0) + 1;
    else plain++;
  }
  return { checks: rolls.length, bands, plain };
}

/** "3 checks: 2 prevail, 1 falter" (bands in the order first seen). */
export function tallyText(t: Tally): string {
  if (t.checks === 0) return "no checks";
  const parts = [
    ...Object.entries(t.bands).map(([b, n]) => `${n} ${b}`),
    ...(t.plain ? [`${t.plain} without a band`] : []),
  ];
  return `${t.checks} check${t.checks === 1 ? "" : "s"}: ${parts.join(", ")}`;
}
