// Ported from bardo_old apps/web/tests/unit rule-keep-dice, rule-dice-pool, rule-opposed-check and
// rule-outcome-bands: the resolution and tiling parts. The old prose readers (which re-read a
// procedure from quoted rulebook words) are not ported, because a rule file states its roll and
// bands as data. Seeded assertions became scripted-Rng assertions: a die shows 1 + the value.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseExpr, rollExpr } from "../src/dice/expr.ts";
import { scriptedRng } from "../src/rng.ts";
import { bandIndexFor, bandIssues, parseBand } from "../src/rules/bands.ts";
import { resolveCheck, resolveOpposed } from "../src/rules/resolve.ts";
import {
  approveRuleText,
  parseRuleFile,
  type Rule,
  ruleApproval,
  ruleHash,
  serializeRule,
} from "../src/rules/rule.ts";
import { lcgRng } from "./helpers.ts";

const expr = (t: string) => {
  const r = parseExpr(t);
  if (!r.ok) throw new Error(r.code);
  return r.expr;
};
const rule = (text: string): Rule => {
  const r = parseRuleFile(text);
  if (!r.ok || !r.rule) throw new Error(JSON.stringify(r));
  return r.rule;
};

describe("keep dice (ported from rule-keep-dice)", () => {
  it("keeps the stated dice and totals the kept ones", () => {
    // 4d6kh3: dice 2, 6, 1, 5 -> keep 6, 5, 2
    const r = rollExpr(scriptedRng([1, 5, 0, 4]), expr("4d6kh3"), {});
    const t = r.terms[0];
    expect(t?.kind === "dice" && t.dice).toEqual([2, 6, 1, 5]);
    expect(t?.kind === "dice" && t.kept).toEqual([0, 1, 3]);
    expect(r.total).toBe(13);
  });
  it("keep-low never totals more than keep-high on the same dice", () => {
    for (let i = 0; i < 200; i++) {
      const hi = rollExpr(lcgRng(i), expr("4d6kh3"), {}).total;
      const lo = rollExpr(lcgRng(i), expr("4d6kl3"), {}).total;
      expect(lo).toBeLessThanOrEqual(hi);
    }
  });
  it("refuses an impossible keep", () => {
    expect(parseExpr("4d6kh9")).toEqual({ ok: false, code: "KEEP_RANGE" });
    expect(parseExpr("2d20kl0")).toEqual({ ok: false, code: "KEEP_RANGE" });
  });
});

describe("dice pools (ported from rule-dice-pool)", () => {
  it("counts the dice showing the target or more, from the dice it reports", () => {
    // 5d6>=5: dice 5, 2, 6, 1, 5 -> 3 successes
    const r = rollExpr(scriptedRng([4, 1, 5, 0, 4]), expr("5d6>=5"), {});
    const t = r.terms[0];
    expect(t?.kind === "dice" && t.dice).toEqual([5, 2, 6, 1, 5]);
    expect(t?.kind === "dice" && t.kept).toEqual([0, 2, 4]);
    expect(r.total).toBe(3);
    expect(r.expr).toBe("5d6>=5");
  });
  it("adds numbers and stats to the count, and both outcomes occur", () => {
    expect(
      rollExpr(scriptedRng([9, 0]), expr("2d10>=8+WITS"), { WITS: 1 }).total,
    ).toBe(2);
    const counts = new Set(
      Array.from(
        { length: 200 },
        (_, i) => rollExpr(lcgRng(i), expr("6d10>=8"), {}).total,
      ),
    );
    expect(counts.has(0) || counts.has(1)).toBe(true);
    expect([...counts].some((c) => c >= 3)).toBe(true);
  });
  it("refuses an impossible target, and a pool with a keep", () => {
    expect(parseExpr("6d10>=11")).toEqual({ ok: false, code: "TARGET_RANGE" });
    expect(parseExpr("6d10>=0")).toEqual({ ok: false, code: "TARGET_RANGE" });
    expect(parseExpr("6d10kh2>=8").ok).toBe(false);
  });
});

describe("outcome bands (ported from rule-outcome-bands)", () => {
  const sky = ["9+:clear", "6-8:overcast", "-5:storm"].map(
    (b) => parseBand(b) as NonNullable<ReturnType<typeof parseBand>>,
  );
  it("reads the four forms", () => {
    expect(parseBand("10+: success")).toEqual({
      min: 10,
      max: null,
      label: "success",
    });
    expect(parseBand("7-9:partial")).toEqual({
      min: 7,
      max: 9,
      label: "partial",
    });
    expect(parseBand("-6: miss")).toEqual({ min: null, max: 6, label: "miss" });
    expect(parseBand("7: exact")).toEqual({ min: 7, max: 7, label: "exact" });
    for (const bad of ["10+", "9-7:x", "ten+:x", "5+:", "5+:Bad!", "1+2:x"])
      expect(parseBand(bad)).toBeNull();
  });
  it("puts every total in exactly one band; boundaries land in the stated band", () => {
    expect(bandIssues(sky, expr("2d6"))).toBeNull();
    for (let t = 2; t <= 12; t++) {
      const hits = sky.filter(
        (x) => (x.min === null || t >= x.min) && (x.max === null || t <= x.max),
      );
      expect(hits).toHaveLength(1);
    }
    expect(sky[bandIndexFor(sky, 5)]?.label).toBe("storm");
    expect(sky[bandIndexFor(sky, 6)]?.label).toBe("overcast");
    expect(sky[bandIndexFor(sky, 8)]?.label).toBe("overcast");
    expect(sky[bandIndexFor(sky, 9)]?.label).toBe("clear");
  });
  const issue = (bands: string[], e = "2d6") =>
    bandIssues(
      bands.map(
        (b) => parseBand(b) as NonNullable<ReturnType<typeof parseBand>>,
      ),
      expr(e),
    );
  it("refuses a gap, an overlap and out-of-order bands", () => {
    expect(issue(["9+:clear", "7-8:overcast", "-5:storm"])).toBe(
      "BAND_GAP_OR_OVERLAP",
    );
    expect(issue(["9+:clear", "5-8:overcast", "-5:storm"])).toBe(
      "BAND_GAP_OR_OVERLAP",
    );
    expect(issue(["-5:storm", "6-8:overcast", "9+:clear"])).toBe(
      "BAND_GAP_OR_OVERLAP",
    );
  });
  it("refuses bands that leave reachable totals uncovered, or that no total reaches", () => {
    expect(issue(["9+:clear", "6-8:overcast", "4-5:storm"])).toBe(
      "BANDS_DO_NOT_COVER_RANGE",
    );
    expect(issue(["13+:clear", "6-12:overcast", "-5:storm"])).toBe(
      "BAND_UNREACHABLE",
    );
  });
  it("needs open outer bands when the roll adds a named stat", () => {
    expect(issue(["10+:hit", "7-9:partial", "-6:miss"], "2d6+WITS")).toBeNull();
    expect(issue(["10-12:hit", "7-9:partial", "-6:miss"], "2d6+WITS")).toBe(
      "BANDS_DO_NOT_COVER_RANGE",
    );
  });
  it("counts successes against bands for a pool", () => {
    expect(issue(["2+:pass", "-1:fail"], "5d6>=5")).toBeNull();
    expect(issue(["6+:pass", "-5:fail"], "5d6>=5")).toBe("BAND_UNREACHABLE");
  });
  it("a hand-built gapped list is refused at resolution, not approximated", () => {
    const gapped = ["5+:high", "-2:low"].map(
      (b) => parseBand(b) as NonNullable<ReturnType<typeof parseBand>>,
    );
    expect(bandIndexFor(gapped, 3)).toBe(-1);
  });
});

const NOTICE = `---
bardo: rule
id: notice
status: draft            # draft | approved
roll: 2d6+WITS
bands:
  - 10+: success
  - 7-9: partial
  - -6: miss
---

# Notice

Roll when a character looks for something hidden.

## GM only

The cellar is always worth a look.
`;

describe("rule files", () => {
  it("parse the front matter as data and keep the body", () => {
    const r = rule(NOTICE);
    expect(r).toMatchObject({
      id: "notice",
      status: "draft",
      roll: "2d6+WITS",
      tie: null,
      approvedHash: null,
    });
    expect(r.bands.map((b) => b.label)).toEqual(["success", "partial", "miss"]);
    expect(r.body).toContain("## GM only");
  });
  it("a note without a bardo: rule header is prose, not a check", () => {
    expect(parseRuleFile("# Combat\n\nWe fight with words.\n")).toEqual({
      ok: true,
      rule: null,
    });
  });
  it("refuses what it cannot read, with an issue code", () => {
    const issue = (t: string) => {
      const r = parseRuleFile(t);
      return r.ok ? "OK" : r.issue;
    };
    expect(issue(NOTICE.replace("roll: 2d6+WITS\n", ""))).toBe("MISSING_ROLL");
    expect(issue(NOTICE.replace("2d6+WITS", "2x6"))).toBe("BAD_ROLL");
    expect(issue(NOTICE.replace("7-9: partial", "8-9: partial"))).toBe(
      "BAND_GAP_OR_OVERLAP",
    );
    expect(issue(NOTICE.replace("status: draft", "status: yes"))).toBe(
      "BAD_STATUS",
    );
    expect(issue(NOTICE.replace("id: notice", "id: notice\nid: again"))).toBe(
      "DUPLICATE_KEY",
    );
    expect(issue(NOTICE.replace("id: notice", "id: notice\nmood: grim"))).toBe(
      "UNKNOWN_KEY",
    );
    expect(issue(NOTICE.replace("id: notice", "id: notice\ntie: nobody"))).toBe(
      "BAD_TIE",
    );
  });
  it("a new draft round-trips through the parser", () => {
    const r = rule(NOTICE);
    const text = serializeRule(r, "\n# Notice\n");
    expect(rule(text)).toMatchObject({
      id: "notice",
      roll: "2d6+WITS",
      status: "draft",
      bands: r.bands,
    });
  });
});

describe("approval", () => {
  it("approving changes only the status and hash lines, and the hash stays valid", () => {
    const approved = approveRuleText(NOTICE);
    expect(ruleHash(approved)).toBe(ruleHash(NOTICE));
    const r = rule(approved);
    expect(r.status).toBe("approved");
    expect(r.approvedHash).toBe(ruleHash(NOTICE));
    expect(ruleApproval(r, approved, null)).toBe("approved");
    const strip = (t: string) =>
      t
        .split("\n")
        .filter((l) => !/^(status|approved_hash):/.test(l))
        .join("\n");
    expect(strip(approved)).toBe(strip(NOTICE));
    // approving twice is the same file
    expect(approveRuleText(approved)).toBe(approved);
  });
  it("any edit after approval shows as changed; a draft is a draft", () => {
    const approved = approveRuleText(NOTICE);
    const edited = approved.replace("2d6+WITS", "2d6+WITS+1");
    expect(ruleApproval(rule(edited), edited, null)).toBe("changed");
    const prose = approved.replace("hidden.", "hidden!");
    expect(ruleApproval(rule(prose), prose, null)).toBe("changed");
    expect(ruleApproval(rule(NOTICE), NOTICE, null)).toBe("draft");
    // marked approved by hand, without the hash
    const byHand = NOTICE.replace("status: draft", "status: approved");
    expect(ruleApproval(rule(byHand), byHand, null)).toBe("changed");
  });
  it("needs the approval recorded by bardo rules approve when the log is given", () => {
    const approved = approveRuleText(NOTICE);
    const r = rule(approved);
    expect(ruleApproval(r, approved, new Set())).toBe("changed");
    expect(
      ruleApproval(r, approved, new Set([`notice:${ruleHash(NOTICE)}`])),
    ).toBe("approved");
  });
  it("the hash ignores only the status and approved_hash lines (property)", () => {
    const approved = approveRuleText(NOTICE);
    const lines = approved.split("\n");
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: approved.length }),
        fc.string({ minLength: 1, maxLength: 4 }),
        fc.constantFrom("draft", "approved"),
        fc.stringMatching(/^[0-9a-f]{64}$/),
        (at, junk, status, hex) => {
          // Changing the two excluded lines never changes the hash.
          const relabelled = lines
            .map((l) =>
              l.startsWith("status:")
                ? `status: ${status}`
                : l.startsWith("approved_hash:")
                  ? `approved_hash: ${hex}`
                  : l,
            )
            .join("\n");
          expect(ruleHash(relabelled)).toBe(ruleHash(approved));
          // Inserting anything anywhere else does (unless it lands inside those lines).
          const lineStart = approved.lastIndexOf("\n", at - 1) + 1;
          const line = approved.slice(lineStart).split("\n")[0] ?? "";
          if (/^(status|approved_hash):/.test(line)) return;
          if (/^(status|approved_hash):/.test(junk)) return;
          const edited = approved.slice(0, at) + junk + approved.slice(at);
          const editedLine = edited.slice(lineStart).split("\n")[0] ?? "";
          if (/^(status|approved_hash):/.test(editedLine)) return;
          expect(ruleHash(edited)).not.toBe(ruleHash(approved));
        },
      ),
      { numRuns: 1000 },
    );
  });
});

describe("resolving a check", () => {
  it("rolls the rule with the roller's stats and reports the band", () => {
    const r = rule(NOTICE);
    // dice 4 and 5, +2 wits = 11: success
    const a = resolveCheck(scriptedRng([3, 4]), r, { WITS: 2 });
    expect(a.roll.total).toBe(11);
    expect(a.band).toBe("success");
    expect(resolveCheck(scriptedRng([3, 2]), r, { WITS: 2 }).band).toBe(
      "partial",
    );
    expect(resolveCheck(scriptedRng([0, 0]), r, { WITS: -5 }).band).toBe(
      "miss",
    );
  });
  it("a rule without bands reports no band", () => {
    const r = rule(NOTICE.replace(/bands:\n( {2}- .*\n)+/, ""));
    expect(resolveCheck(scriptedRng([0, 0]), r, { WITS: 0 }).band).toBeNull();
  });
});

describe("opposed checks (ported from rule-opposed-check)", () => {
  const tug = rule(
    "---\nbardo: rule\nid: tug\nroll: 1d10+GRIP\ntie: defender\n---\nThe higher total wins.\n",
  ) as Rule & { tie: "defender" };
  it("totals each side's own dice plus its own stat, in two independent rolls", () => {
    const r = resolveOpposed(
      scriptedRng([4, 1]),
      tug,
      { GRIP: 1 },
      { GRIP: 4 },
    );
    expect(r.attacker.roll.total).toBe(5 + 1);
    expect(r.defender.roll.total).toBe(2 + 4);
    expect(r.winner).toBe("defender"); // 6 = 6: the stated tie rule
  });
  it("the higher total wins, and every winner kind occurs", () => {
    const winners = new Set<string>();
    for (let i = 0; i < 300; i++) {
      const r = resolveOpposed(lcgRng(i), tug, { GRIP: 2 }, { GRIP: 2 });
      winners.add(r.winner);
      const a = r.attacker.roll.total;
      const d = r.defender.roll.total;
      expect(r.winner).toBe(
        a > d ? "attacker" : d > a ? "defender" : "defender",
      );
    }
    expect(winners).toEqual(new Set(["attacker", "defender"]));
    const stale = resolveOpposed(
      scriptedRng([3, 3]),
      { ...tug, tie: "stalemate" },
      { GRIP: 0 },
      { GRIP: 0 },
    );
    expect(stale.winner).toBe("stalemate");
  });
});
