import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { summarize } from "../src/stats.ts";

const samples = fc.array(fc.double({ min: 0, max: 1e6, noNaN: true }), {
  minLength: 1,
  maxLength: 200,
});

describe("summarize", () => {
  it("orders min ≤ median ≤ p90 ≤ max, all drawn from the samples' range", () => {
    fc.assert(
      fc.property(samples, (xs) => {
        const s = summarize(xs);
        expect(s.runs).toBe(xs.length);
        expect(s.min).toBe(Math.min(...xs));
        expect(s.max).toBe(Math.max(...xs));
        expect(s.min).toBeLessThanOrEqual(s.median);
        expect(s.median).toBeLessThanOrEqual(s.p90);
        expect(s.p90).toBeLessThanOrEqual(s.max);
        expect(xs).toContain(s.p90);
      }),
    );
  });

  it("does not depend on the samples' order", () => {
    fc.assert(
      fc.property(samples, fc.integer(), (xs, seed) => {
        const shuffled = [...xs].sort(
          (a, b) => ((a * 7919 + seed) % 13) - ((b * 7919 + seed) % 13),
        );
        expect(summarize(shuffled)).toEqual(summarize(xs));
      }),
    );
  });

  it("gives the textbook median and nearest-rank p90", () => {
    expect(summarize([5, 1, 3])).toMatchObject({ median: 3, p90: 5 });
    expect(summarize([4, 1, 3, 2])).toMatchObject({ median: 2.5, p90: 4 });
    expect(summarize([...Array(10).keys()].map((i) => i + 1)).p90).toBe(9);
  });

  it("refuses an empty run rather than reporting NaN", () => {
    expect(() => summarize([])).toThrow(/no samples/);
  });
});
