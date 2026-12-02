import type { RollDraft } from "../commands/plan.ts";
import type { Rng } from "../rng.ts";
import { rngFrom, subSeed, type WorldDna } from "../world/dna.ts";

/** The seed's DNA for the world's ticks: one generator, so a later version can change its dice. */
export const tickDna = (seed: string): WorldDna => ({
  seed,
  generators: { tick: 1 },
  constraints: {},
});

/** Dice of one stream: what a rule rolls for one subject. */
export interface Dice {
  /** A d100: 1 to 100. */
  readonly d100: () => number;
  /** One of `xs`, by a die of as many sides; undefined for none. */
  readonly pick: <T>(xs: readonly T[]) => T | undefined;
  /** The underlying source, for what rolls its own dice (an encounter check). */
  readonly rng: Rng;
}

/**
 * One tick's dice, from the seed and the day alone (never the event, so the same day of the same
 * campaign rolls the same, ADR 0006). Each rule rolls for each subject from its own stream
 * (`for("market")`, `for("faction:<clock>")`): how many dice one rolls never shifts another's, so
 * what only the GM knows (a hidden clock, a goal) decides no die of what the party may perceive.
 * Every die is kept, in the order rolled, so the tick logs them as one GM-only roll.
 */
export interface TickDice {
  readonly for: (part: string) => Dice;
  /** Logs a die rolled elsewhere from the seed (a rumour's way: sim/rumours.ts rumourDays). */
  readonly note: (sides: number, face: number) => void;
  /** The dice rolled so far, in order: [sides, face]. */
  readonly faces: () => readonly (readonly [number, number])[];
}

export function tickDice(seed: string, day: number): TickDice {
  const dna = tickDna(seed);
  const faces: [number, number][] = [];
  const streams = new Map<string, Dice>();
  return {
    for: (part) => {
      const known = streams.get(part);
      if (known) return known;
      const r = rngFrom(subSeed(dna, "tick", [String(day), part]));
      const die = (sides: number) => {
        const f = 1 + r.int(sides);
        faces.push([sides, f]);
        return f;
      };
      const d: Dice = {
        d100: () => die(100),
        pick: (xs) => (xs.length === 0 ? undefined : xs[die(xs.length) - 1]),
        rng: { int: (n) => r.int(n) },
      };
      streams.set(part, d);
      return d;
    },
    note: (sides, face) => {
      faces.push([sides, face]);
    },
    faces: () => faces,
  };
}

/**
 * Randomized rounding of `days` × `percent`/100: how many times something with that chance a day
 * happens over the days, from one d100, so a long span costs one die and its mean is exact.
 */
export const timesIn = (days: number, percent: number, d100: number) =>
  Math.floor((days * Math.max(0, Math.min(100, percent)) + d100 - 1) / 100);

/**
 * The id of the world's `n`th roll (0-based) in event `seq`: `r-<seq>-w<n+1>`, a space of its own,
 * so no roll id of the event's own (a downtime's checks, which the party reads) counts the world's
 * GM-only dice (review m16 P1-2).
 */
export const tickRollId = (seq: number, n: number) => `r-${seq}-w${n + 1}`;

/** A tick's d100s as one GM-only roll of its event. Null when it rolled none. */
export function tickRoll(
  dice: TickDice,
  seq: number,
  n: number,
  reason: string,
): RollDraft | null {
  const faces = dice.faces();
  if (faces.length === 0) return null;
  // runs of dice of the same sides, in the order rolled: 3d100+1d7+2d100
  const runs: { sides: number; dice: number[] }[] = [];
  for (const [sides, f] of faces) {
    const last = runs.at(-1);
    if (last?.sides === sides) last.dice.push(f);
    else runs.push({ sides, dice: [f] });
  }
  const terms = runs.map((x) => {
    const notation = `${x.dice.length}d${x.sides}`;
    const value = x.dice.reduce((a, b) => a + b, 0);
    return {
      kind: "dice" as const,
      sign: 1 as const,
      notation,
      dice: x.dice,
      kept: x.dice.map((_, i) => i),
      value,
    };
  });
  return {
    id: tickRollId(seq, n),
    expr: terms.map((t) => t.notation).join("+"),
    who: null,
    reason,
    check: null,
    terms,
    total: terms.reduce((a, t) => a + t.value, 0),
    gm: true,
    seeded: true,
  };
}
