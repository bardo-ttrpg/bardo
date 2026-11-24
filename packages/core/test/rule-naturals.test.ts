// A rule's natural faces: a kept face that lifts a check to its top band or drops it to its
// bottom band, whatever the total. They are part of the rule, so its approval covers them.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Plan } from "../src/commands/plan.ts";
import { decideRoll, type RuleLookup } from "../src/commands/roll.ts";
import { decideRulesAdd, ruleShow } from "../src/commands/rules.ts";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import { isRefusal, type Refusal } from "../src/errors.ts";
import { scriptedRng } from "../src/rng.ts";
import { approveRuleText, parseRuleFile, ruleHash } from "../src/rules/rule.ts";
import type { CommitContext, Entity } from "../src/world.ts";
import { written } from "./helpers.ts";

const ctx: CommitContext = {
  seq: 5,
  ts: "2026-11-23T10:00:00.000Z",
  today: "2026-11-23",
  minute: 0,
};
const ok = (r: unknown): Plan => {
  if (isRefusal(r)) throw new Error(`${r.code}: ${r.message}`);
  return r as Plan;
};
const code = (r: unknown) => (isRefusal(r) ? (r as Refusal).code : "OK");
const person = (id: string, str: number): Entity => {
  const { header, body } = parseEntityFile(
    `---\nbardo: character\nid: ${id}\nname: "${id}"\nfacts:\n  str: ${str}\n---\n`,
  );
  return { path: `characters/${id}.md`, header: header!, body };
};
const wren = person("wren", 2);
const hollis = person("hollis", 30);

const ruleText = (extra: string, roll = "d20+STR", bands = "") =>
  `---\nbardo: rule\nid: strike\nstatus: draft\nroll: ${roll}\n${extra}tie: defender\nbands:\n${bands || "  - 15+: hit\n  - -14: miss\n"}---\n\n# Strike\n`;
const issue = (text: string) => {
  const p = parseRuleFile(text);
  return p.ok ? "OK" : p.issue;
};

describe("a rule's natural faces", () => {
  it("are read from natural_top and natural_bottom", () => {
    const p = parseRuleFile(ruleText("natural_top: 20\nnatural_bottom: 1\n"));
    expect(p.ok && p.rule?.naturals).toEqual({ top: 20, bottom: 1 });
    const none = parseRuleFile(ruleText(""));
    expect(none.ok && none.rule?.naturals).toEqual({ top: null, bottom: null });
  });
  it("must be a face of the rule's one die term, and need bands", () => {
    expect(issue(ruleText("natural_top: 21\n"))).toBe("BAD_NATURAL");
    expect(issue(ruleText("natural_top: 0\n"))).toBe("BAD_NATURAL");
    expect(issue(ruleText("natural_top: 20\nnatural_bottom: 20\n"))).toBe(
      "BAD_NATURAL",
    );
    expect(issue(ruleText("natural_top: 6\n", "2d6+1d4"))).toBe("BAD_NATURAL");
    expect(
      issue(
        ruleText("natural_top: 6\n", "6d6>=5", "  - 3+: hit\n  - -2: miss\n"),
      ),
    ).toBe("BAD_NATURAL");
    expect(issue(ruleText("natural_top: 1\n", "4dF+STR"))).toBe("BAD_NATURAL");
    expect(issue(ruleText("natural_top: 6\n", "3d6!+STR"))).toBe("BAD_NATURAL");
    expect(
      issue("---\nbardo: rule\nid: strike\nroll: d20\nnatural_top: 20\n---\n"),
    ).toBe("BAD_NATURAL");
    expect(issue(ruleText("natural_top: 20\n", "2d20kh1+STR"))).toBe("OK");
  });
  it("are drafted by rules add and shown with the rule", () => {
    const p = ok(
      decideRulesAdd(
        {
          id: "strike",
          roll: "d20+STR",
          bands: ["15+:hit", "-14:miss"],
          tie: null,
          text: null,
          naturalTop: 20,
          naturalBottom: 1,
        },
        { exists: false },
        ctx,
      ),
    );
    const text = written(p.changes[0]);
    expect(text).toContain("natural_top: 20\nnatural_bottom: 1\n");
    expect(p.output).toMatchObject({ naturalTop: 20, naturalBottom: 1 });
    const shown = ruleShow(
      "strike",
      { text, parse: parseRuleFile(text) },
      new Set(),
      false,
    );
    expect(shown).toMatchObject({ naturalTop: 20, naturalBottom: 1 });
    expect(
      code(
        decideRulesAdd(
          {
            id: "strike",
            roll: "2d6",
            bands: ["7+:hit", "-6:miss"],
            tie: null,
            text: null,
            naturalTop: 7,
          },
          { exists: false },
          ctx,
        ),
      ),
    ).toBe("USAGE");
  });
  it("are covered by the approval: changing one needs approval again", () => {
    const draft = ruleText("natural_top: 20\n");
    const approved = approveRuleText(draft);
    expect(
      ruleHash(approved.replace("natural_top: 20", "natural_top: 19")),
    ).not.toBe(ruleHash(approved));
    const recorded = new Set([`strike:${ruleHash(draft)}`]);
    const lookup = (text: string): RuleLookup => ({
      text,
      parse: parseRuleFile(text),
    });
    const rollWith = (text: string) =>
      decideRoll(
        { expr: null, who: "wren", reason: "swing", check: "strike" },
        { roller: wren, rule: () => lookup(text), recorded },
        ctx,
        scriptedRng([19]),
      );
    expect(code(rollWith(approved))).toBe("OK");
    expect(
      code(rollWith(approved.replace("natural_top: 20", "natural_top: 19"))),
    ).toBe("CHECK_CHANGED");
    expect(code(rollWith(approved.replace("natural_top: 20\n", "")))).toBe(
      "CHECK_CHANGED",
    );
  });
});

describe("rolling a check with natural faces", () => {
  const approvedOf = (draft: string) => ({
    text: approveRuleText(draft),
    recorded: new Set([`strike:${ruleHash(draft)}`]),
  });
  const rule = approvedOf(ruleText("natural_top: 20\nnatural_bottom: 1\n"));
  const roll = (dice: number[], vs?: string) =>
    ok(
      decideRoll(
        {
          expr: null,
          who: "wren",
          reason: "swing",
          check: "strike",
          ...(vs ? { vs } : {}),
        },
        {
          roller: wren,
          opponent: hollis,
          rule: () => ({ text: rule.text, parse: parseRuleFile(rule.text) }),
          recorded: rule.recorded,
        },
        ctx,
        scriptedRng(dice),
      ),
    );
  it("a natural top lifts a low total to the top band, a natural bottom drops a high one", () => {
    expect(roll([19]).data).toMatchObject({
      total: 22,
      band: "hit",
      naturalBand: "top",
    });
    const low = ok(
      decideRoll(
        { expr: null, who: "hollis", reason: "swing", check: "strike" },
        {
          roller: hollis,
          rule: () => ({ text: rule.text, parse: parseRuleFile(rule.text) }),
          recorded: rule.recorded,
        },
        ctx,
        scriptedRng([0]),
      ),
    );
    expect(low.data).toMatchObject({
      total: 31,
      band: "miss",
      naturalBand: "bottom",
    });
    expect(low.rolls[0]).toMatchObject({ band: "miss", naturalBand: "bottom" });
    const plain = roll([9]);
    expect(plain.data).toMatchObject({ total: 12, band: "miss" });
    expect(plain.data).not.toHaveProperty("naturalBand");
  });
  it("a side lifted to a better band wins an opposed check; within one band the totals decide, then the tie rule", () => {
    // wren rolls a natural 20 (22, lifted to hit); hollis rolls 5 + 30 = 35 (hit): same band, hollis is higher
    expect(roll([19, 4], "hollis").data).toMatchObject({ winner: "defender" });
    // wren 22 lifted to hit; hollis natural 1 (31, dropped to miss): wren wins on band
    expect(roll([19, 0], "hollis").data).toMatchObject({ winner: "attacker" });
    // both plain: wren 2+2 = 4 (miss), hollis 1+... the higher total wins as before
    expect(roll([1, 1], "hollis").data).toMatchObject({ winner: "defender" });
  });
  it("with no natural faces, an opposed check is decided by totals and the tie rule exactly as before (property)", () => {
    const plainRule = approvedOf(ruleText(""));
    fc.assert(
      fc.property(fc.nat(19), fc.nat(19), (a, d) => {
        const p = ok(
          decideRoll(
            {
              expr: null,
              who: "wren",
              reason: "x",
              check: "strike",
              vs: "hollis",
            },
            {
              roller: wren,
              opponent: person("hollis", 2),
              rule: () => ({
                text: plainRule.text,
                parse: parseRuleFile(plainRule.text),
              }),
              recorded: plainRule.recorded,
            },
            ctx,
            scriptedRng([a, d]),
          ),
        );
        expect(p.data.winner).toBe(
          a > d ? "attacker" : d > a ? "defender" : "defender",
        );
      }),
    );
  });
});
