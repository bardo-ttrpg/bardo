import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { keptFaces, naturalOf, parseDice, roll } from "../src/dice/dice.ts";
import type { Rng } from "../src/rng.ts";

const rngOf = (values: number[]): Rng => {
  let i = 0;
  return { int: () => values[i++] ?? 0 } as Rng;
};

const spec = (n: string) => {
  const p = parseDice(n);
  if (!p.ok) throw new Error(n);
  return p.spec;
};

describe("keptFaces", () => {
  it("names the faces kept, in dice order", () => {
    const r = roll(rngOf([2, 5, 0, 3]), spec("4d6kh2"));
    expect(r.dice).toEqual([3, 6, 1, 4]);
    expect(r.kept).toEqual([1, 3]);
    expect(keptFaces(r)).toEqual([6, 4]);
  });

  it("holds one face per kept index and sums to the total less the modifier", () => {
    fc.assert(
      fc.property(
        fc.array(fc.nat(19), { minLength: 8, maxLength: 8 }),
        fc.constantFrom("3d20", "4d20kh2", "4d20kl3", "2d20+4", "5d20kh1-2"),
        (draws, notation) => {
          const s = spec(notation);
          const r = roll(rngOf(draws), s);
          const faces = keptFaces(r);
          expect(faces).toHaveLength(r.kept.length);
          expect(faces.reduce((a, b) => a + b, 0) + s.modifier).toBe(r.total);
        },
      ),
    );
  });

  it("a natural face is read from the kept faces", () => {
    const s = spec("2d6kh1");
    const n = { top: 6, bottom: 1 };
    expect(naturalOf(keptFaces(roll(rngOf([5, 0]), s)), n)).toBe("top");
    expect(naturalOf(keptFaces(roll(rngOf([0, 0]), s)), n)).toBe("bottom");
    expect(naturalOf(keptFaces(roll(rngOf([0, 3]), s)), n)).toBeNull();
  });
});
