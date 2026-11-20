// Re-review m5-sec P2-2: `withoutComment` and `joinLines` replace two quadratic regular
// expressions (`/\s+#.*$/` in rule.ts, `/\s*\n\s*/g` in scene.ts). Each is pinned against the
// expression it replaces, on every string of a small alphabet and on random longer ones, and
// timed on a 60 kB line.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { joinLines, withoutComment } from "../src/lineText.ts";
import { budget, fastest, skipTiming } from "./timing.ts";

const oldComment = (s: string) => s.replace(/\s+#.*$/, "");
const oldJoin = (s: string) => s.replace(/\s*\n\s*/g, " ");

// Built from char codes, because Biome rewrites an escape for an invisible character into the
// character itself.
const LS = String.fromCharCode(0x2028);
const PS = String.fromCharCode(0x2029);
const NBSP = String.fromCharCode(0xa0);
const BOM = String.fromCharCode(0xfeff);

const small = [" ", "\n", "#", "a", "\r"];
const words = (alphabet: readonly string[], max: number) => {
  let layer = [""];
  const all = [""];
  for (let n = 0; n < max; n++) {
    layer = layer.flatMap((s) => alphabet.map((c) => s + c));
    all.push(...layer);
  }
  return all;
};

const wide = fc
  .array(
    fc.constantFrom(" ", "\t", "\n", "\r", LS, PS, NBSP, BOM, "#", "a", "x"),
    { maxLength: 40 },
  )
  .map((a) => a.join(""));

describe("withoutComment", () => {
  it("is /\\s+#.*$/ replaced by nothing, on every string of 5 characters up to length 7", () => {
    for (const s of words(small, 7))
      expect(withoutComment(s), s).toBe(oldComment(s));
  });
  it("is /\\s+#.*$/ replaced by nothing, on random strings with every kind of line break and blank", () => {
    fc.assert(
      fc.property(wide, (s) => withoutComment(s) === oldComment(s)),
      { numRuns: 5000 },
    );
  });
  it("cuts a comment after a blank and keeps a hash that touches a word", () => {
    expect(withoutComment("2d6 # five")).toBe("2d6");
    expect(withoutComment("2d6#five")).toBe("2d6#five");
    expect(withoutComment("a#b #c")).toBe("a#b");
    expect(withoutComment("x #a\ny #b")).toBe("x #a\ny");
  });
});

describe("joinLines", () => {
  it("is /\\s*\\n\\s*/g replaced by one space, on every string of 5 characters up to length 7", () => {
    for (const s of words(small, 7)) expect(joinLines(s), s).toBe(oldJoin(s));
  });
  it("is /\\s*\\n\\s*/g replaced by one space, on random strings", () => {
    fc.assert(
      fc.property(wide, (s) => joinLines(s) === oldJoin(s)),
      { numRuns: 5000 },
    );
  });
  it("joins lines and leaves blanks inside a line alone", () => {
    expect(joinLines("a  \n \n  b")).toBe("a b");
    expect(joinLines("a  b\tc")).toBe("a  b\tc");
  });
});

describe.skipIf(skipTiming)("a 60 kB line takes well under 100 ms", () => {
  const SIZE = 60_000;
  it("withoutComment", () => {
    for (const s of [
      `2d6${" ".repeat(SIZE)}x`,
      `2d6${" #".repeat(SIZE / 2)}${LS}x`,
      `a${"\t".repeat(SIZE)}`,
      `#${" ".repeat(SIZE)}`,
      "#".repeat(SIZE),
    ])
      expect(fastest(() => withoutComment(s))).toBeLessThan(budget(100));
  });
  it("joinLines", () => {
    for (const s of [
      `a${" ".repeat(SIZE)}b`,
      `a${" \t".repeat(SIZE / 2)}b`,
      `a${" ".repeat(SIZE)}\nb`,
      `${" \n".repeat(SIZE / 2)}b`,
    ])
      expect(fastest(() => joinLines(s))).toBeLessThan(budget(100));
  });
});
