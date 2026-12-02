// Loaded with node --import by tools/build-example.ts, never by Bardo itself: it fixes the clock
// and the dice of one bardo process, so the example campaign builds the same every time.
import crypto from "node:crypto";
import { syncBuiltinESMExports } from "node:module";

const now = Date.parse(process.env.BARDO_EXAMPLE_NOW ?? "");
let state = Number(process.env.BARDO_EXAMPLE_DICE);
if (!Number.isFinite(now) || !Number.isInteger(state) || state < 1)
  throw new Error("BARDO_EXAMPLE_NOW and BARDO_EXAMPLE_DICE must be set");

const RealDate = Date;
globalThis.Date = class extends RealDate {
  constructor(...args) {
    if (args.length === 0) super(now);
    else super(...args);
  }
  static now() {
    return now;
  }
};

crypto.randomInt = (min, max) => {
  const [lo, hi] = max === undefined ? [0, min] : [min, max];
  state = (state * 48271) % 2147483647;
  return lo + (state % (hi - lo));
};
syncBuiltinESMExports();
