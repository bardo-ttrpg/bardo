/** A source of fair integers. `int(n)` returns an integer in [0, n). The CLI passes
 * `crypto.randomInt`; tests pass a scripted sequence. Core never makes its own randomness. */
export interface Rng {
  readonly int: (n: number) => number;
}

/** A test Rng that returns the given values in order, then fails loudly. */
export const scriptedRng = (values: readonly number[]): Rng => {
  let i = 0;
  return {
    int: (n) => {
      if (i >= values.length) throw new Error("scriptedRng: out of values");
      const v = values[i++] as number;
      if (!Number.isInteger(v) || v < 0 || v >= n)
        throw new Error(`scriptedRng: ${v} is not in [0, ${n})`);
      return v;
    },
  };
};
