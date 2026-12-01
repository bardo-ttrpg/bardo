/**
 * The simulation's weights and caps (module simulation, ADR 0006). The world pack may tune each
 * one (`simulation` in rules/world/pack.json); a pack without it, or a part it leaves out, has
 * Bardo's defaults.
 */
export interface SimTuning {
  /** Percent a faction's goal clock gains a segment on a day, before its resources and allies. */
  readonly factionChance: number;
  /** Percent added for each point of a faction's resources (0 to 5). */
  readonly resourceStep: number;
  /** Percent added for each faction friendly, loyal or devoted toward it. */
  readonly allyStep: number;
  /** Percent a hostile faction sets one of its rival's clocks back a segment on a day. */
  readonly setbackChance: number;
  /** Percent an NPC's personal clock gains a segment on a day. */
  readonly npcChance: number;
  /** Percent an NPC with a place to go takes one leg toward it on a day. */
  readonly moveChance: number;
  /** The most NPCs that act on one day. */
  readonly npcActions: number;
  /** Per mille a market has a shortage, glut or caravan on a day. */
  readonly marketEvents: number;
  /** Percent of a market's stock off its usual that comes back to it each day. */
  readonly recovery: number;
  /** A price follows stock between these percents of its usual. */
  readonly priceMin: number;
  readonly priceMax: number;
  /** Percent under its price a market pays for what it buys from a trader. */
  readonly sellMargin: number;
  /** The most an exchange rate drifts on a day, and in all, per mille of the pack's rate. */
  readonly rateDrift: number;
  readonly rateCap: number;
  /** Percent a rumour spreads from a place it reached to each place next to it, on a day. */
  readonly rumourChance: number;
  /** Days a rumour keeps spreading. */
  readonly rumourDays: number;
}

export const SIM_DEFAULTS: SimTuning = {
  factionChance: 15,
  resourceStep: 5,
  allyStep: 5,
  setbackChance: 5,
  npcChance: 20,
  moveChance: 50,
  npcActions: 8,
  marketEvents: 12,
  recovery: 10,
  priceMin: 50,
  priceMax: 200,
  sellMargin: 20,
  rateDrift: 5,
  rateCap: 250,
  rumourChance: 60,
  rumourDays: 12,
};

/** Each tunable's range, as the pack validator checks it. */
export const SIM_RANGES: Readonly<
  Record<keyof SimTuning, readonly [number, number]>
> = {
  factionChance: [0, 100],
  resourceStep: [0, 50],
  allyStep: [0, 50],
  setbackChance: [0, 100],
  npcChance: [0, 100],
  moveChance: [0, 100],
  npcActions: [0, 50],
  marketEvents: [0, 1000],
  recovery: [0, 100],
  priceMin: [10, 100],
  priceMax: [100, 1000],
  sellMargin: [0, 90],
  rateDrift: [0, 100],
  rateCap: [0, 900],
  rumourChance: [0, 100],
  rumourDays: [1, 100],
};

export type PackSimulation = Partial<SimTuning>;

/** The pack's `simulation` block's problems, as field paths (never values). */
export function simulationIssues(
  raw: unknown,
  bad: (at: string, message: string) => void,
): void {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    bad("simulation", "must be an object");
    return;
  }
  for (const [k, v] of Object.entries(raw)) {
    const range = Object.hasOwn(SIM_RANGES, k)
      ? SIM_RANGES[k as keyof SimTuning]
      : undefined;
    if (range === undefined)
      bad(`simulation.${k}`, "is not a simulation field");
    else if (
      typeof v !== "number" ||
      !Number.isSafeInteger(v) ||
      v < range[0] ||
      v > range[1]
    )
      bad(
        `simulation.${k}`,
        `must be a whole number from ${range[0]} to ${range[1]}`,
      );
  }
}

/** The tuning a pack gives: its own values over the defaults. */
export const simTuning = (s: PackSimulation | undefined): SimTuning => ({
  ...SIM_DEFAULTS,
  ...(s ?? {}),
});
