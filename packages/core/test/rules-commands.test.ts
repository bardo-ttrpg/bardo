// rules add|approve and roll --check, decided in core (no files).
import { describe, expect, it } from "vitest";
import { validateWrite } from "../src/campaign/fileKinds.ts";
import type { Plan } from "../src/commands/plan.ts";
import { decideRoll, type RuleLookup } from "../src/commands/roll.ts";
import {
  decideRulesAdd,
  decideRulesApprove,
  recordedApprovals,
  ruleShow,
  rulesList,
} from "../src/commands/rules.ts";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import { isRefusal, type Refusal } from "../src/errors.ts";
import type { EventLine } from "../src/log/events.ts";
import { scriptedRng } from "../src/rng.ts";
import { approveRuleText, parseRuleFile, ruleHash } from "../src/rules/rule.ts";
import type { CommitContext, Entity } from "../src/world.ts";
import { written } from "./helpers.ts";

const ctx = (seq: number): CommitContext => ({
  seq,
  ts: "2026-11-19T10:00:00.000Z",
  today: "2026-11-19",
  minute: 0,
});
const ok = (r: unknown): Plan => {
  if (isRefusal(r)) throw new Error(`${r.code}: ${r.message}`);
  return r as Plan;
};
const code = (r: unknown) => (isRefusal(r) ? (r as Refusal).code : "OK");
const person = (id: string, facts: Record<string, number>): Entity => {
  const text = `---\nbardo: character\nid: ${id}\nname: "${id}"\nfacts:\n${Object.entries(
    facts,
  )
    .map(([k, v]) => `  ${k}: ${v}`)
    .join("\n")}\n---\n`;
  const { header, body } = parseEntityFile(text);
  return { path: `characters/${id}.md`, header: header!, body };
};
const wren = person("wren", { wits: 2, grip: 1 });
const hollis = person("hollis", { wits: 0, grip: 3 });

const added = (input: Partial<Parameters<typeof decideRulesAdd>[0]> = {}) =>
  decideRulesAdd(
    {
      id: "notice",
      roll: "2d6+WITS",
      bands: ["10+:success", "7-9:partial", "-6:miss"],
      tie: null,
      text: "Roll when looking for something hidden.",
      ...input,
    },
    { exists: false },
    ctx(2),
  );
const lookupOf = (text: string): RuleLookup => ({
  text,
  parse: parseRuleFile(text),
});
const approveEvent = (seq: number, rule: string, hash: string): EventLine => ({
  v: 1,
  seq,
  id: `ev-${seq}`,
  ts: "",
  minute: 0,
  command: "rules",
  summary: "",
  data: { action: "approve", rule, hash },
  files: [],
  rolls: [],
  undoes: null,
  undoable: true,
});

describe("rules add", () => {
  it("writes a draft the parser reads back, with the roll and bands given", () => {
    const p = ok(added());
    const file = p.changes[0]!;
    expect(file.path).toBe("rules/notice.md");
    expect(validateWrite(file.path, written(file))).toBeNull();
    const r = parseRuleFile(written(file));
    expect(r.ok && r.rule).toMatchObject({
      id: "notice",
      status: "draft",
      roll: "2d6+WITS",
    });
    expect(p.output).toMatchObject({
      status: "draft",
      bands: ["10+: success", "7-9: partial", "-6: miss"],
    });
  });
  it("refuses an existing rule, bad dice, bad bands and a bad tie", () => {
    expect(
      code(
        decideRulesAdd(
          { id: "notice", roll: "2d6", bands: [], tie: null, text: null },
          { exists: true },
          ctx(2),
        ),
      ),
    ).toBe("RULE_EXISTS");
    expect(code(added({ roll: "2x6" }))).toBe("BAD_DICE");
    expect(code(added({ bands: ["10+:hit", "-8:miss"] }))).toBe("USAGE");
    expect(code(added({ bands: ["12:hit", "-11:miss"] }))).toBe("USAGE"); // stat: open ends
    expect(code(added({ tie: "nobody" }))).toBe("USAGE");
    expect(code(added({ id: "Bad Id" }))).toBe("BAD_ID");
  });
});

describe("rules approve", () => {
  const draft = written(ok(added()).changes[0]);
  it("marks the rule approved and records its hash in the event", () => {
    const p = ok(
      decideRulesApprove(
        "notice",
        { lookup: lookupOf(draft), recorded: new Set() },
        ctx(3),
      ),
    );
    expect(p.data).toMatchObject({
      action: "approve",
      rule: "notice",
      hash: ruleHash(draft),
    });
    expect(written(p.changes[0])).toBe(approveRuleText(draft));
  });
  it("is a no-op for a rule already approved as it stands", () => {
    const approved = approveRuleText(draft);
    const r = decideRulesApprove(
      "notice",
      {
        lookup: lookupOf(approved),
        recorded: new Set([`notice:${ruleHash(draft)}`]),
      },
      ctx(3),
    );
    expect("noop" in r).toBe(true);
  });
  it("refuses an unknown or unreadable rule", () => {
    expect(
      code(
        decideRulesApprove(
          "fly",
          { lookup: null, recorded: new Set() },
          ctx(3),
        ),
      ),
    ).toBe("UNKNOWN_CHECK");
    expect(
      code(
        decideRulesApprove(
          "notice",
          {
            lookup: lookupOf(draft.replace("2d6+WITS", "2x6")),
            recorded: new Set(),
          },
          ctx(3),
        ),
      ),
    ).toBe("BAD_FILE");
  });
  it("undone approvals are not recorded", () => {
    const e = approveEvent(3, "notice", "a".repeat(64));
    expect(recordedApprovals([e]).has(`notice:${"a".repeat(64)}`)).toBe(true);
    const undo: EventLine = {
      ...e,
      seq: 4,
      id: "ev-4",
      command: "undo",
      data: {},
      undoes: 3,
      undoable: false,
    };
    expect(recordedApprovals([e, undo]).size).toBe(0);
  });
});

describe("roll --check", () => {
  const draft = written(ok(added()).changes[0]);
  const approved = approveRuleText(draft);
  const recorded = new Set([`notice:${ruleHash(draft)}`]);
  const roll = (
    text: string | null,
    input: Partial<Parameters<typeof decideRoll>[0]> = {},
    rec: ReadonlySet<string> = recorded,
    dice = [3, 4],
  ) =>
    decideRoll(
      {
        expr: null,
        who: "wren",
        reason: "Search the cellar",
        check: "notice",
        ...input,
      },
      {
        roller: wren,
        opponent: hollis,
        rule: (c) => (c === "notice" && text !== null ? lookupOf(text) : null),
        recorded: rec,
      },
      ctx(5),
      scriptedRng(dice),
    );
  it("refuses an unknown check, a draft, and a changed or hand-approved rule", () => {
    expect(code(roll(null))).toBe("UNKNOWN_CHECK");
    expect(code(roll(draft))).toBe("CHECK_NOT_APPROVED");
    const edited = approved.replace("7-9: partial", "7-9: partial-ish");
    expect(code(roll(edited))).toBe("CHECK_CHANGED");
    expect(code(roll(approved, {}, new Set()))).toBe("CHECK_CHANGED");
    expect(code(roll(draft.replace("status: draft", "status: approved")))).toBe(
      "CHECK_CHANGED",
    );
  });
  it("rolls the rule's dice with the roller's stats and logs the check and band", () => {
    const p = ok(roll(approved));
    expect(p.rolls).toHaveLength(1);
    expect(p.rolls[0]).toMatchObject({
      id: "r-5",
      expr: "2d6+WITS",
      check: "notice",
      total: 4 + 5 + 2,
      band: "success",
    });
    expect(p.data).toMatchObject({ check: "notice", band: "success" });
    // a check explains itself: no ROLL_WITHOUT_REASON without --reason
    expect(ok(roll(approved, { reason: null })).warnings).toEqual([]);
  });
  it("takes the same dice spelled out, and refuses other dice", () => {
    expect(code(roll(approved, { expr: "2d6 + WITS" }))).toBe("OK");
    expect(code(roll(approved, { expr: "2d6" }))).toBe("USAGE");
  });
  it("an opposed check needs a tie rule, then rolls both sides", () => {
    expect(code(roll(approved, { vs: "hollis" }))).toBe("NO_TIE_RULE");
    const tug = approveRuleText(
      written(
        ok(
          decideRulesAdd(
            {
              id: "notice",
              roll: "1d10+GRIP",
              bands: [],
              tie: "defender",
              text: null,
            },
            { exists: false },
            ctx(2),
          ),
        ).changes[0],
      ),
    );
    const rec = new Set([`notice:${ruleHash(tug)}`]);
    // wren 5+1 = 6, hollis 3+3 = 6: tie, the defender wins
    const p = ok(roll(tug, { vs: "hollis" }, rec, [4, 2]));
    expect(p.rolls.map((r) => [r.id, r.who, r.total])).toEqual([
      ["r-5", "wren", 6],
      ["r-5-2", "hollis", 6],
    ]);
    expect(p.data).toMatchObject({ winner: "defender", vs: "hollis" });
    expect(code(roll(tug, { vs: "wren" }, rec))).toBe("USAGE");
    expect(
      code(roll(tug, { vs: "hollis", check: null, expr: "1d10" }, rec)),
    ).toBe("USAGE");
  });
});

describe("rules list and show", () => {
  const draft = written(ok(added()).changes[0]);
  const withGm = `${draft}\n## GM only\n\nGMSECRET-RULE\n`;
  it("list gives each rule's status, roll and whether it changed", () => {
    const approved = approveRuleText(draft);
    const l = rulesList(
      [
        { path: "rules/notice.md", text: approved },
        { path: "rules/notes.md", text: "# Notes\n" },
        { path: "rules/bad.md", text: "---\nbardo: rule\nid: bad\n---\n" },
      ],
      new Set(),
    );
    expect(l.rules).toEqual([
      expect.objectContaining({
        id: "notice",
        status: "approved",
        changed: true,
        roll: "2d6+WITS",
      }),
    ]);
    expect(l.unreadable).toEqual([
      { path: "rules/bad.md", issue: "MISSING_ROLL" },
    ]);
  });
  it("show leaves the GM-only part out unless --gm", () => {
    const party = ruleShow("notice", lookupOf(withGm), new Set(), false);
    expect(JSON.stringify(party)).not.toContain("GMSECRET");
    const gm = ruleShow("notice", lookupOf(withGm), new Set(), true);
    expect(JSON.stringify(gm)).toContain("GMSECRET-RULE");
  });
});
