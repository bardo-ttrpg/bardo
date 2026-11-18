// Ported from bardo_old apps/web/tests/unit/gameplay-dice.test.ts. Seeded assertions became
// scripted-Rng ones: a roll is now a draw from the Rng it is given.
import { describe, expect, it } from "vitest";
import {
  canonical,
  check,
  type DiceSpec,
  MAX_DICE,
  MAX_MODIFIER,
  MAX_NOTATION_CHARS,
  MAX_SIDES,
  parseDice,
  range,
  roll,
} from "../src/dice/dice.ts";
import { scriptedRng } from "../src/rng.ts";
import { lcgRng } from "./helpers.ts";

const spec = (n: string): DiceSpec => {
  const r = parseDice(n);
  if (!r.ok) throw new Error(r.code);
  return r.spec;
};

describe("dice notation", () => {
  it("parses the closed grammar", () => {
    expect(spec("3d6")).toEqual({
      count: 3,
      sides: 6,
      keep: null,
      modifier: 0,
    });
    expect(spec("d20")).toEqual({
      count: 1,
      sides: 20,
      keep: null,
      modifier: 0,
    });
    expect(spec("4d6kh3+2")).toEqual({
      count: 4,
      sides: 6,
      keep: { mode: "high", n: 3 },
      modifier: 2,
    });
    expect(spec("2d20kl1-5")).toEqual({
      count: 2,
      sides: 20,
      keep: { mode: "low", n: 1 },
      modifier: -5,
    });
  });

  it("round-trips through the canonical form", () => {
    for (const n of ["3d6", "d20", "4d6kh3+2", "2d20kl1-5", "50d1000kh50+1000"])
      expect(canonical(spec(canonical(spec(n))))).toBe(canonical(spec(n)));
    expect(canonical(spec("d20"))).toBe("1d20");
  });

  it("rejects anything outside the grammar or the limits with a named reason", () => {
    const code = (n: string) => {
      const r = parseDice(n);
      return r.ok ? "OK" : r.code;
    };
    for (const bad of [
      "",
      "d",
      "2d",
      "d6+",
      "2d6+-1",
      " 2d6",
      "2D6",
      "2d6 ",
      "2d6+1+1",
      "1e3d6",
      "0x2d6",
      "2d6kx1",
      "2d6k1",
      "-2d6",
      "2d6;",
      "2d6\n",
    ])
      expect(code(bad)).toBe("BAD_NOTATION");
    expect(code("x".repeat(MAX_NOTATION_CHARS + 1))).toBe("TOO_LONG");
    expect(code("0d6")).toBe("COUNT_RANGE");
    expect(code(`${MAX_DICE + 1}d6`)).toBe("COUNT_RANGE");
    expect(code("2d1")).toBe("SIDES_RANGE");
    expect(code(`2d${MAX_SIDES + 1}`)).toBe("SIDES_RANGE");
    expect(code("2d6kh0")).toBe("KEEP_RANGE");
    expect(code("2d6kh3")).toBe("KEEP_RANGE");
    expect(code(`2d6+${MAX_MODIFIER + 1}`)).toBe("MODIFIER_RANGE");
    expect(code(`2d6-${MAX_MODIFIER + 1}`)).toBe("MODIFIER_RANGE");
    expect(parseDice(null as never)).toEqual({ ok: false, code: "TOO_LONG" });
    expect(code(`${MAX_DICE}d${MAX_SIDES}+${MAX_MODIFIER}`)).toBe("OK");
  });
});

describe("rolling", () => {
  it("draws every die from the Rng, in order, and keeps the right ones", () => {
    // Rng values are 0-based: 2,5,0,3 are the faces 3,6,1,4.
    const r = roll(scriptedRng([2, 5, 0, 3]), spec("4d6kh3+2"));
    expect(r).toEqual({ dice: [3, 6, 1, 4], kept: [0, 1, 3], total: 15 });
    expect(roll(scriptedRng([2, 5, 0, 3]), spec("4d6kl1"))).toEqual({
      dice: [3, 6, 1, 4],
      kept: [2],
      total: 1,
    });
    // ties keep the earlier die
    expect(roll(scriptedRng([4, 4]), spec("2d20kh1")).kept).toEqual([0]);
    expect(roll(scriptedRng([19]), spec("d20-3")).total).toBe(17);
    // the Rng is asked for exactly one value per die, with the die's size
    const asked: number[] = [];
    roll(
      {
        int: (n) => {
          asked.push(n);
          return 0;
        },
      },
      spec("3d8"),
    );
    expect(asked).toEqual([8, 8, 8]);
  });

  it("stays inside the range, keeps the right dice and sums them (property)", () => {
    const rng = lcgRng(7);
    for (const n of [
      "1d2",
      "3d6",
      "d20",
      "4d6kh3",
      "4d6kl1+3",
      "2d20kh1",
      "2d20kl1-4",
      "50d1000kh25",
      "10d10kh10",
    ]) {
      const s = spec(n);
      const { min, max } = range(s);
      for (let i = 0; i < 300; i++) {
        const r = roll(rng, s);
        expect(r.dice).toHaveLength(s.count);
        expect(
          r.dice.every((d) => Number.isInteger(d) && d >= 1 && d <= s.sides),
        ).toBe(true);
        expect(r.kept).toHaveLength(s.keep ? s.keep.n : s.count);
        expect(new Set(r.kept).size).toBe(r.kept.length);
        expect(r.total).toBeGreaterThanOrEqual(min);
        expect(r.total).toBeLessThanOrEqual(max);
        expect(r.total).toBe(
          r.kept.reduce((a, k) => a + (r.dice[k] as number), 0) + s.modifier,
        );
        if (s.keep) {
          const keep = s.keep;
          const keptVals = r.kept.map((k) => r.dice[k] as number);
          const rest = r.dice.filter((_, k) => !r.kept.includes(k));
          for (const k of keptVals)
            for (const o of rest)
              expect(keep.mode === "high" ? k >= o : k <= o).toBe(true);
        }
      }
    }
  });

  it("is roughly uniform: every face of a d6 shows up, none dominates", () => {
    const counts = new Array(7).fill(0) as number[];
    const s = spec("d6");
    const rng = lcgRng(11);
    for (let i = 0; i < 6000; i++) {
      const t = roll(rng, s).total;
      counts[t] = (counts[t] as number) + 1;
    }
    for (let f = 1; f <= 6; f++) {
      expect(counts[f]).toBeGreaterThan(800);
      expect(counts[f]).toBeLessThan(1200);
    }
  });
});

describe("checks", () => {
  it("compares the total with the difficulty and flags natural extremes", () => {
    const s = spec("d20");
    expect(check(roll(scriptedRng([19]), s), s, 12)).toEqual({
      success: true,
      degree: "critical_success",
    });
    expect(check(roll(scriptedRng([0]), s), s, 12)).toEqual({
      success: false,
      degree: "critical_failure",
    });
    expect(check(roll(scriptedRng([11]), s), s, 12)).toEqual({
      success: true,
      degree: "success",
    });
    expect(check(roll(scriptedRng([10]), s), s, 12)).toEqual({
      success: false,
      degree: "failure",
    });
    const rng = lcgRng(3);
    for (let i = 0; i < 400; i++) {
      const r = roll(rng, s);
      const c = check(r, s, 12);
      expect(c.success).toBe(r.total >= 12);
      if (r.total === 20) expect(c.degree).toBe("critical_success");
      else if (r.total === 1) expect(c.degree).toBe("critical_failure");
      else expect(c.degree).toBe(c.success ? "success" : "failure");
    }
  });
});
