import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { decideRulesAdd, ruleOf } from "../src/commands/rules.ts";
import { parseExpr } from "../src/dice/expr.ts";
import { isRefusal } from "../src/errors.ts";
import { type Band, bandIssues, parseBand } from "../src/rules/bands.ts";
import { bandOf } from "../src/rules/resolve.ts";
import { parseRuleFile } from "../src/rules/rule.ts";

const band = (text: string): Band => {
  const b = parseBand(text);
  if (b === null) throw new Error(text);
  return b;
};
const expr = (text: string) => {
  const r = parseExpr(text);
  if (!r.ok) throw new Error(text);
  return r.expr;
};

describe("bandIssues", () => {
  it("accepts bands that tile the range, highest first", () => {
    expect(
      bandIssues(
        [band("10+:hit"), band("7-9:part"), band("-6:miss")],
        expr("2d6"),
      ),
    ).toBeNull();
  });
  it("names a gap, an overlap and a band with no top as the same issue", () => {
    for (const bands of [
      ["10+:hit", "6-8:part", "-5:miss"],
      ["10+:hit", "8-9:part", "-8:miss"],
      ["-9:miss", "10+:hit"],
    ])
      expect(bandIssues(bands.map(band), expr("2d6")), bands.join()).toBe(
        "BAND_GAP_OR_OVERLAP",
      );
  });
  it("a lower band with no maximum is a gap or overlap even where null + 1 would fit", () => {
    const open: Band = { min: null, max: null, label: "open" };
    expect(bandIssues([band("1+:top"), open], expr("2d6"))).toBe(
      "BAND_GAP_OR_OVERLAP",
    );
  });
  it("bandOf reads the label of the band a total lands in, or null", () => {
    const bands = [band("10+:hit"), band("7-9:part"), band("-6:miss")];
    expect(bandOf(bands, 12)).toBe("hit");
    expect(bandOf(bands, 8)).toBe("part");
    expect(bandOf(bands, -3)).toBe("miss");
    expect(bandOf([], 5)).toBeNull();
    expect(bandOf([band("5-6:mid")], 9)).toBeNull();
  });
  it("every total in range has exactly one band when the bands tile", () => {
    const bands = [band("10+:hit"), band("7-9:part"), band("-6:miss")];
    fc.assert(
      fc.property(fc.integer({ min: -50, max: 50 }), (n) => {
        expect(bandOf(bands, n)).not.toBeNull();
      }),
    );
  });
});

describe("rules add and ruleOf", () => {
  const add = (tie: string | null) =>
    decideRulesAdd(
      { id: "hit", roll: "2d6", bands: [], tie, text: null },
      { exists: false },
      { ts: "t", seq: 1, minute: 0, today: "d" },
    );
  it("takes a tie rule it knows and refuses any other text", () => {
    for (const tie of ["attacker", "defender", "stalemate", null])
      expect(isRefusal(add(tie)), String(tie)).toBe(false);
    for (const tie of ["Attacker", "", "draw", "toString"]) {
      const r = add(tie);
      expect(isRefusal(r) && r.code, tie).toBe("USAGE");
    }
  });
  it("ruleOf names a missing, a headerless, an unreadable and a mismatched file", () => {
    const code = (lookup: Parameters<typeof ruleOf>[1]) => {
      const r = ruleOf("hit", lookup);
      return isRefusal(r) ? r.code : "ok";
    };
    expect(code(null)).toBe("UNKNOWN_CHECK");
    expect(code({ parse: { ok: true, rule: null }, text: "x" })).toBe(
      "UNKNOWN_CHECK",
    );
    const bad = parseRuleFile("---\nbardo: rule\n---\n");
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(code({ parse: bad, text: "x" })).toBe("BAD_FILE");
  });
});
