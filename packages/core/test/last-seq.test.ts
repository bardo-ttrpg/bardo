import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { lastSeq } from "../src/index.ts";

describe("lastSeq", () => {
  it("is the highest seq, or 0 for an empty log (property)", () => {
    fc.assert(
      fc.property(
        fc.array(fc.nat({ max: 1e9 }).map((seq) => ({ seq }))),
        (events) => {
          expect(lastSeq(events)).toBe(
            events.length === 0 ? 0 : Math.max(...events.map((e) => e.seq)),
          );
        },
      ),
    );
  });
  // bardo check spread the whole log into Math.max, which V8 refuses past about 125,000
  // arguments: a long campaign's check failed with INTERNAL (RangeError)
  it("takes a log longer than a call's argument limit", () => {
    const events = Array.from({ length: 500_000 }, (_, i) => ({ seq: i + 1 }));
    expect(() => Math.max(...events.map((e) => e.seq))).toThrow(RangeError);
    expect(lastSeq(events)).toBe(500_000);
  });
});
