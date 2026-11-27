// The noninterference plays' dice: a fixed sequence, set before each step, that the --gm changes
// inserted between steps do not use up. Each play file mocks node:crypto's randomInt with it.
import type * as Crypto from "node:crypto";

export const dice = { n: 1 };

export const seeded = (real: typeof Crypto): typeof Crypto => ({
  ...real,
  randomInt: ((max: number) => {
    dice.n = (dice.n * 48271) % 2147483647;
    return dice.n % max;
  }) as typeof Crypto.randomInt,
});
