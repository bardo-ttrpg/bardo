import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { MAX_EXPLOSIONS } from "../src/dice/dice.ts";
import {
  canonicalExpr,
  exprRange,
  parseExpr,
  type RolledTerm,
  rollExpr,
} from "../src/dice/expr.ts";
import type { Rng } from "../src/rng.ts";
import { scriptedRng } from "../src/rng.ts";

const expr = (t: string) => {
  const r = parseExpr(t);
  if (!r.ok) throw new Error(`${t}: ${r.code}`);
  return r.expr;
};
const code = (t: string) => {
  const r = parseExpr(t);
  return r.ok ? "OK" : r.code;
};
const only = (t: string, draws: number[]) => {
  const r = rollExpr(scriptedRng(draws), expr(t), {});
  const [term] = r.terms;
  if (term?.kind !== "dice") throw new Error("no dice term");
  return { r, term };
};

describe("exploding dice", () => {
  it("rolls one more die for each die showing its highest face, and logs every face", () => {
    const { r, term } = only("3d6!", [5, 2, 1, 3]);
    expect(term.dice).toEqual([6, 3, 2, 4]);
    expect(term.explodedAt).toEqual([1]);
    expect(term.kept).toEqual([0, 1, 2, 3]);
    expect(r.total).toBe(15);
    expect(canonicalExpr(expr("d6!"))).toBe("1d6!");
  });
  it("stops after a die has explodedAt ten times, so a roll always ends", () => {
    const sixes = Array.from({ length: MAX_EXPLOSIONS + 1 }, () => 5);
    const { term } = only("1d6!", sixes);
    expect(term.dice).toHaveLength(MAX_EXPLOSIONS + 1);
    expect(term.value).toBe(6 * (MAX_EXPLOSIONS + 1));
  });
  it("counts explodedAt dice in a success pool", () => {
    const { term } = only("2d10!>=8", [9, 7, 2]);
    expect(term.dice).toEqual([10, 8, 3]);
    expect(term.value).toBe(2);
  });
  it("refuses keeping with exploding dice", () => {
    expect(code("4d6!kh3")).toBe("BAD_COMBINATION");
  });
});

describe("Fudge dice", () => {
  it("show -1, 0 or +1", () => {
    const { r, term } = only("4dF", [0, 1, 2, 2]);
    expect(term.dice).toEqual([-1, 0, 1, 1]);
    expect(r.total).toBe(1);
    expect(canonicalExpr(expr("dF+2"))).toBe("1dF+2");
    expect(exprRange(expr("4dF+1"))).toEqual({ min: -3, max: 5 });
  });
  it("take no other modifier", () => {
    for (const t of ["4dF!", "4dFr1", "4dFkh2", "4dF>=1"])
      expect(code(t)).toBe("BAD_COMBINATION");
  });
});

describe("rerolls", () => {
  it("reroll once each die showing the threshold or less, keeping both faces in the log", () => {
    const { r, term } = only("2d6r1", [0, 3, 0, 4]);
    expect(term.dice).toEqual([1, 4, 1, 5]);
    expect(term.rerolledAt).toEqual([0, 2]);
    expect(term.kept).toEqual([1, 3]);
    expect(r.total).toBe(9);
  });
  it("rerolls only once, even when the new face is low again", () => {
    const { term } = only("1d6r2", [0, 1]);
    expect(term.dice).toEqual([1, 2]);
    expect(term.value).toBe(2);
  });
  it("keeps after rerolling", () => {
    const { term } = only("4d6r1kh3", [0, 5, 2, 3, 1]);
    expect(term.dice).toEqual([1, 6, 3, 4, 2]);
    expect(term.kept).toEqual([1, 2, 3]);
    expect(term.value).toBe(13);
  });
  it("refuses a threshold that would reroll every face", () => {
    expect(code("2d6r6")).toBe("REROLL_RANGE");
    expect(code("2d6r0")).toBe("REROLL_RANGE");
    expect(code("2d6r5")).toBe("OK");
  });
});

describe("every form that worked before reads and rolls as before", () => {
  it.each([
    ["2d6+1", [0, 5], "2d6+1", 8],
    ["d20+3", [9], "1d20+3", 13],
    ["4d6kh3", [0, 5, 2, 3], "4d6kh3", 13],
    ["2d20kl1", [3, 9], "2d20kl1", 4],
    ["6d10>=8", [9, 7, 0, 1, 2, 3], "6d10>=8", 2],
  ] as const)("%s", (t, draws, canon, total) => {
    const e = expr(t);
    expect(canonicalExpr(e)).toBe(canon);
    const r = rollExpr(scriptedRng(draws), e, {});
    expect(r.total).toBe(total);
    const [term] = r.terms;
    expect(term && "explodedAt" in term).toBe(false);
    expect(term && "rerolledAt" in term).toBe(false);
  });
});

/** Uniform faces from a seed, so a property can roll as many dice as it needs. */
const seeded = (seed: number): Rng => {
  let s = seed >>> 0 || 1;
  return {
    int: (n) => {
      s = (Math.imul(s, 1103515245) + 12345) >>> 0;
      return (s >>> 8) % n;
    },
  };
};
/** An Rng that rolls every die's highest face: the longest an exploding roll can run. */
const highest: Rng = { int: (n) => n - 1 };

const sides = fc.constantFrom(2, 3, 4, 6, 8, 10, 12, 20, 100);
const diceTerm = fc
  .record({
    count: fc.integer({ min: 1, max: 12 }),
    sides,
    form: fc.constantFrom(
      "plain",
      "explode",
      "reroll",
      "keep",
      "pool",
      "fudge",
    ),
    keepHigh: fc.boolean(),
    pick: fc.nat(),
  })
  .map(({ count, sides: s, form, keepHigh, pick }) => {
    if (form === "fudge") return `${count}dF`;
    if (form === "explode")
      return pick % 2 ? `${count}d${s}!` : `${count}d${s}!>=${1 + (pick % s)}`;
    if (form === "reroll")
      return `${count}d${s}r${1 + (pick % (s - 1))}${pick % 3 === 0 ? `k${keepHigh ? "h" : "l"}${1 + (pick % count)}` : ""}`;
    if (form === "keep")
      return `${count}d${s}k${keepHigh ? "h" : "l"}${1 + (pick % count)}`;
    if (form === "pool") return `${count}d${s}>=${1 + (pick % s)}`;
    return `${count}d${s}`;
  });
const expression = fc
  .tuple(
    fc.array(fc.tuple(fc.boolean(), diceTerm), { minLength: 1, maxLength: 4 }),
    fc.option(fc.integer({ min: -20, max: 20 }), { nil: undefined }),
  )
  .map(([terms, n]) => {
    const body = terms
      .map(([neg, t], i) => (neg ? `-${t}` : i === 0 ? t : `+${t}`))
      .join("");
    return n === undefined || n === 0
      ? body
      : `${body}${n < 0 ? "-" : "+"}${Math.abs(n)}`;
  });

const termValue = (t: RolledTerm) => {
  if (t.kind !== "dice") return t.value;
  const faces = t.kept.map((i) => t.dice[i] ?? Number.NaN);
  return t.pool === undefined ? faces.reduce((a, b) => a + b, 0) : faces.length;
};

describe("dice properties", () => {
  it("every total lies within the expression's bounds, and the log reproduces it", () => {
    fc.assert(
      fc.property(expression, fc.nat(), fc.boolean(), (text, seed, high) => {
        const e = expr(text);
        const r = rollExpr(high ? highest : seeded(seed), e, {});
        const range = exprRange(e);
        expect(range).not.toBeNull();
        if (range) {
          expect(r.total).toBeGreaterThanOrEqual(range.min);
          expect(r.total).toBeLessThanOrEqual(range.max);
        }
        for (const t of r.terms) expect(termValue(t)).toBe(t.value);
        expect(r.terms.reduce((s, t) => s + t.sign * termValue(t), 0)).toBe(
          r.total,
        );
      }),
      { numRuns: 1500 },
    );
  });
  it("every face logged is one the die has, and a rerolledAt face is at most its threshold", () => {
    fc.assert(
      fc.property(expression, fc.nat(), (text, seed) => {
        const e = expr(text);
        const r = rollExpr(seeded(seed), e, {});
        e.terms.forEach((spec, i) => {
          const t = r.terms[i];
          if (spec.kind !== "dice" || t?.kind !== "dice") return;
          const { fudge, sides: n, reroll } = spec.spec;
          for (const f of t.dice)
            if (fudge) expect([-1, 0, 1]).toContain(f);
            else expect(f >= 1 && f <= n).toBe(true);
          for (const at of t.rerolledAt ?? [])
            expect(t.dice[at] ?? 0).toBeLessThanOrEqual(reroll ?? 0);
          for (const at of t.explodedAt ?? []) expect(t.dice[at - 1]).toBe(n);
          expect(t.dice.length).toBeLessThanOrEqual(
            spec.spec.count * (MAX_EXPLOSIONS + 2),
          );
        });
      }),
      { numRuns: 1500 },
    );
  });
  it("parsing round-trips through the canonical notation", () => {
    fc.assert(
      fc.property(expression, (text) => {
        const e = expr(text);
        const again = expr(canonicalExpr(e));
        expect(again).toEqual(e);
        expect(canonicalExpr(again)).toBe(canonicalExpr(e));
      }),
      { numRuns: 1500 },
    );
  });
});
