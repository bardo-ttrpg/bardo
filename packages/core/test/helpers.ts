import type { Rng } from "../src/rng.ts";

/** A small deterministic Rng for property-style loops (not for play: the CLI uses crypto). */
export const lcgRng = (seed: number): Rng => {
  let s = seed >>> 0;
  return {
    int: (n) => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return Math.floor((s / 2 ** 32) * n);
    },
  };
};
