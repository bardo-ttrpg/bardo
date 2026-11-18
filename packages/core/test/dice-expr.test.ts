import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseDice } from "../src/dice/dice.ts";
import {
  canonicalExpr,
  parseExpr,
  rollExpr,
  statNames,
} from "../src/dice/expr.ts";
import { scriptedRng } from "../src/rng.ts";

const expr = (t: string) => {
  const r = parseExpr(t);
  if (!r.ok) throw new Error(r.code);
  return r.expr;
};

describe("roll expressions", () => {
  it("adds dice terms, numbers and named stats", () => {
    const e = expr("2d6+1d4+2");
    expect(canonicalExpr(e)).toBe("2d6+1d4+2");
    const r = rollExpr(scriptedRng([0, 5, 3]), e, {});
    expect(r.total).toBe(1 + 6 + 4 + 2);
    expect(r.terms.map((t) => t.value)).toEqual([7, 4, 2]);
    const s = expr("d20 + STR - 1");
    expect(statNames(s)).toEqual(["STR"]);
    expect(canonicalExpr(s)).toBe("1d20+STR-1");
    expect(rollExpr(scriptedRng([9]), s, { STR: 3 }).total).toBe(10 + 3 - 1);
    expect(
      rollExpr(scriptedRng([0, 1, 0]), expr("-1d4+2d1000kh1"), {}).total,
    ).toBe(-1 + 2);
  });
  it("refuses with a named reason", () => {
    const code = (t: string) => {
      const r = parseExpr(t);
      return r.ok ? "OK" : r.code;
    };
    expect(code("")).toBe("BAD_NOTATION");
    expect(code("+2d6")).toBe("BAD_NOTATION");
    expect(code("2d6++1")).toBe("BAD_NOTATION");
    expect(code("2")).toBe("NO_DICE");
    expect(code("STR")).toBe("NO_DICE");
    expect(code("d6+d6+d6+d6+d6+d6+d6+d6+d6")).toBe("TOO_MANY_TERMS");
    expect(code("50d6+50d6+1d6")).toBe("COUNT_RANGE");
    expect(code("2d6+1001")).toBe("MODIFIER_RANGE");
    expect(code("x".repeat(65))).toBe("TOO_LONG");
    expect(code("2d6;rm")).toBe("BAD_NOTATION");
  });
  it("never throws on arbitrary input (property)", () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.string(), fc.string({ unit: "binary" }), fc.anything()),
        (input) => {
          const r = parseExpr(input);
          expect(typeof r.ok).toBe("boolean");
          if (typeof input === "string") {
            const d = parseDice(input);
            expect(typeof d.ok).toBe("boolean");
          }
        },
      ),
      { numRuns: 2000 },
    );
    fc.assert(
      fc.property(
        fc.array(
          fc.constantFrom(
            "d",
            "2",
            "6",
            "k",
            "h",
            "l",
            "+",
            "-",
            "S",
            "T",
            "R",
            " ",
            "0",
          ),
          {
            maxLength: 40,
          },
        ),
        (chars) => {
          const r = parseExpr(chars.join(""));
          if (r.ok)
            expect(canonicalExpr(expr(canonicalExpr(r.expr)))).toBe(
              canonicalExpr(r.expr),
            );
        },
      ),
      { numRuns: 3000 },
    );
  });
});
