// M12 part 3: character creation by the campaign's creation rule.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseCreation, parseEntityFile } from "@bardo/core";
import { afterAll, describe, expect, it } from "vitest";
import {
  answerIds,
  bardoIn,
  cleanup,
  copyExample,
  copyShippedExample,
  lines,
  tempDir,
} from "./helpers.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});

const RULE = `---
bardo: creation
id: making
assign: true
points: 4
costs: 0=0, 1=1, 2=2, 3=4
stats:
  - grit: 2d6
  - wits: 2d6
  - luck: 0..3
counters:
  - hp: 10
  - xp: 0
facts:
  - role: "wanderer"
---

Roll 2d6 for grit and wits and place them as you like; buy luck (in the GM's own words).
`;

const withRule = (rule = RULE) => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  writeFileSync(join(dir, "rules/making.md"), rule);
  return dir;
};
const sheet = (dir: string, id: string) =>
  parseEntityFile(readFileSync(join(dir, `characters/${id}.md`), "utf8"))
    .header;

describe("the creation rule", () => {
  it("reads, with its caps, and check names a broken one", async () => {
    const p = parseCreation(RULE);
    expect(p.ok && p.rule.stats.map((s) => s.kind)).toEqual([
      "roll",
      "roll",
      "buy",
    ]);
    for (const [bad, issue] of [
      [RULE.replace("  - luck: 0..3\n", ""), "BAD_POINTS"],
      [RULE.replace("luck: 0..3", "luck: 3..0"), "BAD_STAT"],
      [RULE.replace("grit: 2d6", "grit: 2d6+WITS"), "BAD_ROLL"],
      [
        RULE.replace("costs: 0=0, 1=1, 2=2, 3=4", "costs: 0=0, 1=1"),
        "BAD_COSTS",
      ],
      [RULE.replace('role: "wanderer"', "grit: 3"), "BAD_START"],
      [RULE.replace("assign: true", "assign: maybe"), "BAD_ASSIGN"],
      [RULE.replace("  - hp: 10", "  - status: 10"), "BAD_START"],
    ] as const) {
      const r = parseCreation(bad);
      expect(r.ok ? "ok" : r.issue, issue).toBe(issue);
    }
    const dir = withRule(RULE.replace("luck: 0..3", "luck: 3..0"));
    expect((await bardoIn(dir, "check")).stdout).toContain(
      "The creation rule does not read",
    );
  });
});

describe("bardo create", () => {
  it("rolls each rolled stat as logged dice, checks the buy, and makes a party character in one event that undo takes back", async () => {
    const dir = withRule();
    const r = await bardoIn(
      dir,
      "create",
      "ana",
      "Ana",
      "--assign",
      "luck=2",
      "--at",
      "lantern-inn",
      "--json",
    );
    expect(r.json?.ok, r.stdout).toBe(true);
    const h = sheet(dir, "ana");
    const dice = lines(join(dir, ".bardo/dice.jsonl")).filter(
      (d) => d.type === "roll",
    );
    expect(dice.map((d) => [d.who, d.expr, d.reason])).toEqual([
      ["ana", "2d6", "making: grit"],
      ["ana", "2d6", "making: wits"],
    ]);
    expect(h?.facts).toEqual({
      grit: dice[0].total,
      wits: dice[1].total,
      luck: 2,
      role: "wanderer",
    });
    expect(h?.counters).toEqual({ hp: 10, xp: 0 });
    expect(
      JSON.parse(readFileSync(join(dir, "bardo.json"), "utf8")).party,
    ).toContain("ana");
    expect(r.stdout).toContain('"pointsSpent":2');
    // the party sees its new character made, rolls and all
    for (const view of [[], ["--as", "wren"]])
      expect(
        (await bardoIn(dir, "history", ...view)).stdout,
        view.join(" "),
      ).toContain(
        `Ana was made by the rule making: grit 2d6 = ${dice[0].total}`,
      );
    expect((await bardoIn(dir, "undo")).code).toBe(0);
    expect(existsSync(join(dir, "characters/ana.md"))).toBe(false);
    expect(
      JSON.parse(readFileSync(join(dir, "bardo.json"), "utf8")).party,
    ).not.toContain("ana");
  });

  it("refuses a buy out of bounds or over budget, before any die", async () => {
    const dir = withRule();
    const out = await bardoIn(
      dir,
      "create",
      "ana",
      "Ana",
      "--assign",
      "luck=4",
      "--json",
    );
    expect(out.stdout).toContain("BAD_POINT_BUY");
    const over = await bardoIn(
      dir,
      "create",
      "ana",
      "Ana",
      "--assign",
      "luck=3",
      "--json",
    );
    expect(over.json?.ok, over.stdout).toBe(true);
    expect(over.stdout).toContain('"pointsSpent":4');
    const tight = withRule(RULE.replace("points: 4", "points: 3"));
    const r = await bardoIn(
      tight,
      "create",
      "bo",
      "Bo",
      "--assign",
      "luck=3",
      "--json",
    );
    expect(r.stdout).toContain("BAD_POINT_BUY");
    expect(r.stdout).toContain("over the rule's 3");
    expect(existsSync(join(tight, ".bardo/dice.jsonl"))).toBe(false);
    const rolled = await bardoIn(
      tight,
      "create",
      "bo",
      "Bo",
      "--assign",
      "grit=12",
    );
    expect(rolled.stdout + rolled.stderr).toContain(
      "grit is rolled, not bought",
    );
  });

  it("lets the player place the rolled values, as a permutation of them alone", async () => {
    const dir = withRule();
    await bardoIn(dir, "create", "ana", "Ana", "--at", "lantern-inn");
    const h = sheet(dir, "ana");
    const g = Number(h?.facts.grit);
    const w = Number(h?.facts.wits);
    const wrong = await bardoIn(
      dir,
      "create",
      "ana",
      "--assign",
      `grit=${g + w + 1}`,
      "--json",
    );
    expect(wrong.stdout).toContain("NOT_PLACEABLE");
    const luck = await bardoIn(
      dir,
      "create",
      "ana",
      "--assign",
      "luck=1",
      "--json",
    );
    expect(luck.stdout).toContain("not a rolled stat");
    if (g !== w) {
      const swap = await bardoIn(
        dir,
        "create",
        "ana",
        "--assign",
        `grit=${w}`,
        "--assign",
        `wits=${g}`,
      );
      expect(swap.code, swap.stdout).toBe(0);
      expect(sheet(dir, "ana")?.facts).toMatchObject({ grit: w, wits: g });
      expect((await bardoIn(dir, "history")).stdout).toContain(
        `Ana: grit ${g} to ${w}`,
      );
    }
    // a rule without assign: true lets no one place them
    const fixed = withRule(RULE.replace("assign: true", "assign: false"));
    await bardoIn(fixed, "create", "bo", "Bo");
    expect(
      (await bardoIn(fixed, "create", "bo", "--assign", "grit=2", "--json"))
        .stdout,
    ).toContain("NOT_PLACEABLE");
  });

  it("the placing's reply and --json are the party's sight, never a --gm value (review m12 P2-2)", async () => {
    const dir = withRule();
    let id = "";
    let g = 0;
    let w = 0;
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) {
      await bardoIn(dir, "create", `an${n}`, `An${n}`, "--at", "lantern-inn");
      const h = sheet(dir, `an${n}`);
      g = Number(h?.facts.grit);
      w = Number(h?.facts.wits);
      id = `an${n}`;
      if (g !== w) break;
    }
    expect(g).not.toBe(w);
    expect((await bardoIn(dir, "set", id, "grit=99", "--gm")).code).toBe(0);
    // placed where the party already believed them: the party there saw no change, and the reply
    // says so as set does, never that no party member saw it (review m12-fixes-1 P3-3)
    const same = await bardoIn(
      dir,
      "create",
      id,
      "--assign",
      `grit=${g}`,
      "--assign",
      `wits=${w}`,
    );
    expect(same.code, same.stdout + same.stderr).toBe(0);
    expect(same.stdout).toContain("Unchanged as far as the party knows");
    expect(same.stdout).not.toContain("No party member saw it");
    expect((await bardoIn(dir, "undo")).code).toBe(0);
    const args = [
      "create",
      id,
      "--assign",
      `grit=${w}`,
      "--assign",
      `wits=${g}`,
    ];
    const r = await bardoIn(dir, ...args);
    expect(r.code, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).not.toContain("99");
    const party = `${id.replace("an", "An")}: grit ${g} to ${w}, wits ${w} to ${g}`;
    expect(r.stdout).toContain(party);
    expect((await bardoIn(dir, "history")).stdout).toContain(party);
    expect((await bardoIn(dir, "undo")).code).toBe(0);
    const j = await bardoIn(dir, ...args, "--json");
    expect(j.json?.ok, j.stdout).toBe(true);
    expect(j.stdout).not.toContain("99");
    expect(j.stdout).not.toContain("factBefore");
    expect(j.json?.data).toEqual({ placeLine: party });
  });

  it("refuses NO_CREATION_RULE without a rule, and add character works as before", async () => {
    const dir = copyShippedExample();
    made.push(join(dir, ".."));
    const r = await bardoIn(dir, "create", "ana", "Ana", "--json");
    expect(r.stdout).toContain("NO_CREATION_RULE");
    expect(r.stdout).toContain("bardo add character");
    expect(
      (await bardoIn(dir, "add", "character", "Ana", "--at", "lantern-inn"))
        .code,
    ).toBe(0);
    const named = withRule();
    expect(
      (
        await bardoIn(
          named,
          "create",
          "ana",
          "Ana",
          "--by-rule",
          "other",
          "--json",
        )
      ).stdout,
    ).toContain("NO_CREATION_RULE");
  });

  it("session zero's characters question names the rule, and create runs in setup", async () => {
    const dir = tempDir();
    made.push(dir);
    await bardoIn(dir, "init", "--name", "Made");
    writeFileSync(join(dir, "rules/making.md"), RULE);
    for (const id of ["game", "setting", "modules", "tone", "limits", "party"])
      await bardoIn(
        dir,
        "setup",
        "answer",
        id,
        ...(answerIds(id).length ? answerIds(id) : ["x"]),
      );
    const s = await bardoIn(dir, "setup");
    expect(s.stdout).toContain("Next question: characters");
    expect(s.stdout).toContain("This campaign has a creation rule (making)");
    expect(
      (await bardoIn(dir, "add", "place", "Inn", "--id", "inn")).code,
    ).toBe(0);
    const c = await bardoIn(dir, "create", "ana", "Ana", "--at", "inn");
    expect(c.code, c.stdout).toBe(0);
  });
});
