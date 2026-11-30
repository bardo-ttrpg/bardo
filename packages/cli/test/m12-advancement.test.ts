// M12 part 2: experience and advancement by the campaign's advancement rule.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  decideAdvance,
  type Entity,
  gainText,
  isRefusal,
  parseAdvancement,
  parseEntityFile,
} from "@bardo/core";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import {
  bardoIn,
  cleanup,
  copyExample,
  copyShippedExample,
} from "./helpers.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});

const RULE = `---
bardo: advancement
id: growth
experience: xp
level: level
levels:
  - 2 at 10: counter hp +2; stat grit +1; ability second-wind "Second Wind"
  - 3 at 30: counter hp +3; counter focus =2
---

A character gains a level at 10 experience and another at 30 (in the GM's own words).
`;

const withRule = (rule = RULE) => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  writeFileSync(join(dir, "rules/growth.md"), rule);
  return dir;
};

describe("the advancement rule", () => {
  it("reads, with its caps, and check names a broken one", async () => {
    const p = parseAdvancement(RULE);
    expect(p.ok && p.rule.levels.map((l) => l.gains.map(gainText))).toEqual([
      ["counter hp +2", "stat grit +1", 'ability second-wind "Second Wind"'],
      ["counter hp +3", "counter focus =2"],
    ]);
    for (const [bad, issue] of [
      [RULE.replace("3 at 30", "4 at 30"), "LEVEL_ORDER"],
      [RULE.replace("3 at 30", "3 at 5"), "LEVEL_ORDER"],
      [RULE.replace("counter focus =2", "counter level +1"), "BAD_GAIN"],
      [RULE.replace("counter focus =2", "counter status +1"), "BAD_GAIN"],
      [RULE.replace("experience: xp", "experience: level"), "BAD_COUNTER"],
      [RULE.replace("level: level", "stride: x"), "UNKNOWN_KEY"],
      [
        RULE.replace(
          "counter focus =2",
          Array.from({ length: 13 }, () => "counter a +1").join("; "),
        ),
        "BAD_GAIN",
      ],
    ] as const) {
      const r = parseAdvancement(bad);
      expect(r.ok ? "ok" : r.issue, issue).toBe(issue);
    }
    const dir = withRule(RULE.replace("3 at 30", "3 at 5"));
    const check = await bardoIn(dir, "check");
    expect(check.stdout).toContain("BAD_RULE");
    expect(check.stdout).toContain("each level is one more than the last");
    expect((await bardoIn(dir, "xp", "wren", "1", "--json")).stdout).toContain(
      "BAD_FILE",
    );
  });

  it("a campaign with no advancement rule refuses xp and advance with NO_ADVANCEMENT_RULE and a hint", async () => {
    const dir = copyShippedExample();
    made.push(join(dir, ".."));
    for (const args of [
      ["xp", "wren", "5"],
      ["advance", "wren"],
    ]) {
      const r = await bardoIn(dir, ...args, "--json");
      expect(r.stdout, args.join(" ")).toContain("NO_ADVANCEMENT_RULE");
      expect(r.stdout).toContain("bardo: advancement");
    }
  });
});

describe("xp and advance", () => {
  it("xp is a counter change; advance refuses with the gap, then applies exactly what the level gives, and undo takes it back", async () => {
    const dir = withRule();
    const x = await bardoIn(dir, "xp", "wren", "6", "--reason", "the ford");
    expect(x.stdout).toContain("Wren: xp unset -> 6.");
    const gap = await bardoIn(dir, "advance", "wren", "--json");
    expect(gap.json?.ok).toBe(false);
    expect(gap.stdout).toContain("NOT_ENOUGH_XP");
    expect(gap.stdout).toContain("4 to go");
    await bardoIn(dir, "xp", "wren", "4");
    const before = parseEntityFile(
      readFileSync(join(dir, "characters/wren.md"), "utf8"),
    ).header;
    const a = await bardoIn(dir, "advance", "wren");
    expect(a.code, a.stdout).toBe(0);
    expect(a.stdout).toContain("Wren reached level 2");
    const after = parseEntityFile(
      readFileSync(join(dir, "characters/wren.md"), "utf8"),
    ).header;
    expect(after?.counters).toEqual({
      ...before?.counters,
      level: 2,
      hp: (before?.counters.hp ?? 0) + 2,
    });
    expect(after?.facts).toEqual({
      ...before?.facts,
      grit: Number(before?.facts.grit ?? 0) + 1,
      "ability.second-wind": "Second Wind",
    });
    // a party character's experience, level and abilities are the party's, in every view
    for (const view of [[], ["--as", "tamsin"], ["--as", "wren"]]) {
      const h = (await bardoIn(dir, "history", ...view)).stdout;
      expect(h, view.join(" ")).toContain(
        'Wren reached level 2: level set to 2; hp 8 to 10; grit 0 to 1; ability.second-wind set to "Second Wind"',
      );
      // experience is a counter: its holder's change, which the party's view and the holder's read
      if (view[1] !== "tamsin")
        expect(h).toContain("Wren: xp set to 6 (the ford)");
    }
    expect((await bardoIn(dir, "scene", "--as", "wren")).stdout).toContain(
      "Second Wind",
    );
    expect((await bardoIn(dir, "undo")).code).toBe(0);
    expect(readFileSync(join(dir, "characters/wren.md"), "utf8")).toBe(
      readFileSync(join(dir, "characters/wren.md"), "utf8"),
    );
    const back = parseEntityFile(
      readFileSync(join(dir, "characters/wren.md"), "utf8"),
    ).header;
    expect(back?.counters).toEqual(before?.counters);
    expect(back?.facts).toEqual(before?.facts);
    // at the top: TOP_LEVEL
    await bardoIn(dir, "xp", "wren", "40");
    expect((await bardoIn(dir, "advance", "wren")).code).toBe(0);
    expect((await bardoIn(dir, "advance", "wren")).code).toBe(0);
    expect((await bardoIn(dir, "advance", "wren", "--json")).stdout).toContain(
      "TOP_LEVEL",
    );
  });

  it("an NPC's experience and level are the GM's; its abilities show only to those there", async () => {
    const dir = withRule();
    await bardoIn(dir, "add", "npc", "Orla", "--id", "orla", "--at", "ford");
    await bardoIn(dir, "xp", "orla", "12", "--reason", "secret deeds");
    const far = await bardoIn(dir, "advance", "orla");
    expect(far.stdout).not.toContain("level");
    expect(far.stdout).not.toContain("Second Wind");
    await bardoIn(dir, "xp", "hollis", "12");
    const near = await bardoIn(dir, "advance", "hollis");
    expect(near.stdout).toContain('ability.second-wind set to "Second Wind"');
    expect(near.stdout).not.toContain("level");
    const h = (await bardoIn(dir, "history")).stdout;
    expect(h).not.toContain("Orla");
    expect(h).not.toContain("secret deeds");
    expect(h).not.toContain("xp");
    expect(h).toContain("Hollis: grit 1 to 2");
    expect((await bardoIn(dir, "history", "--gm")).stdout).toContain(
      "Orla reached level 2",
    );
    const gm = await bardoIn(dir, "advance", "orla", "--gm-reply", "--json");
    expect(gm.stdout).toContain("NOT_ENOUGH_XP");
  });

  it("spend: true spends the threshold's experience", async () => {
    const dir = withRule(
      RULE.replace("level: level\n", "level: level\nspend: true\n"),
    );
    await bardoIn(dir, "xp", "wren", "12");
    await bardoIn(dir, "advance", "wren");
    expect(readFileSync(join(dir, "characters/wren.md"), "utf8")).toContain(
      "xp: 2",
    );
  });

  it("applies exactly the gains of the next level, whatever they are", () => {
    const gain = fc.oneof(
      fc.record({
        kind: fc.constant("counter" as const),
        name: fc.constantFrom("hp", "focus", "luck"),
        op: fc.constantFrom("+" as const, "-" as const, "=" as const),
        n: fc.integer({ min: 0, max: 50 }),
      }),
      fc.record({
        kind: fc.constant("stat" as const),
        name: fc.constantFrom("grit", "wits", "speed"),
        op: fc.constantFrom("+" as const, "-" as const, "=" as const),
        n: fc.integer({ min: 0, max: 50 }),
      }),
      fc.record({
        kind: fc.constant("ability" as const),
        key: fc.constantFrom("dash", "parry"),
        text: fc.constantFrom("Dash", "Parry"),
      }),
    );
    fc.assert(
      fc.property(fc.array(gain, { minLength: 1, maxLength: 12 }), (gains) => {
        const text = `---\nbardo: advancement\nid: g\nlevels:\n  - 2 at 5: ${gains.map(gainText).join("; ")}\n---\n`;
        const p = parseAdvancement(text);
        expect(p.ok).toBe(true);
        if (!p.ok) return;
        const file = `---\nbardo: character\nid: ana\nname: "Ana"\nfacts:\n  grit: 1\n  wits: 2\ncounters:\n  hp: 8\n  xp: 5\n---\n`;
        const { header, body } = parseEntityFile(file);
        if (header === null) throw new Error("no header");
        const e: Entity = { path: "characters/ana.md", header, body };
        const r = decideAdvance(
          { id: "ana", reason: null },
          {
            entity: e,
            rule: p.rule,
            party: ["ana"],
            entities: new Map([["ana", e]]),
            beliefs: { facts: new Map(), claims: [] },
          },
          { seq: 2, ts: "t", today: "2026-01-01", minute: 0 },
        );
        expect(isRefusal(r)).toBe(false);
        if (isRefusal(r)) return;
        const counters: Record<string, number> = { ...header.counters };
        const facts: Record<string, string | number | boolean> = {
          ...header.facts,
        };
        const step = (op: string, v: number, n: number) =>
          op === "=" ? n : op === "+" ? v + n : v - n;
        for (const g of gains)
          if (g.kind === "counter")
            counters[g.name] = step(g.op, counters[g.name] ?? 0, g.n);
          else if (g.kind === "stat")
            facts[g.name] = step(g.op, Number(facts[g.name] ?? 0), g.n);
          else facts[`ability.${g.key}`] = g.text;
        counters.level = 2;
        const out = parseEntityFile(
          r.changes[0] && "content" in r.changes[0]
            ? String(r.changes[0].content)
            : "",
        ).header;
        expect(out?.counters).toEqual(counters);
        expect(out?.facts).toEqual(facts);
      }),
    );
  });
});

describe("an advance keeps a counter's secrecy, as a counter change does (review m12 P1-1)", () => {
  const secretRule = `---
bardo: advancement
id: growth
experience: xp
level: level
spend: true
levels:
  - 2 at 100: counter ward +5; stat grit +1
---

Experience by deeds (in the GM's own words).
`;
  const withSecrets = async () => {
    const dir = withRule(secretRule);
    const path = join(dir, "characters/wren.md");
    writeFileSync(
      path,
      readFileSync(path, "utf8").replace(
        "counters:\n  hp: 8\n  stress: 0\n",
        'counters:\n  hp: 8\n  stress: 0\n  ward: 3\n  xp: 0\nsecret:\n  ward: "warded"\n  xp: "sealed"\n',
      ),
    );
    expect((await bardoIn(dir, "check", "--accept")).code).toBe(0);
    return dir;
  };

  it("a secret experience counter's refusal gives no value; --gm-reply gives the gap", async () => {
    const dir = await withSecrets();
    await bardoIn(dir, "counter", "wren", "ward", "+1");
    await bardoIn(dir, "xp", "wren", "60");
    const gap = await bardoIn(dir, "advance", "wren", "--json");
    expect(gap.stdout).toContain("NOT_ENOUGH_XP");
    expect(gap.stdout).not.toMatch(/\b60\b|\b40\b/);
    expect(gap.stdout).not.toContain("to go");
    const gm = await bardoIn(dir, "advance", "wren", "--gm-reply", "--json");
    expect(gm.stdout).toContain("40 to go");
  });

  it("the secret counters a level changes, the experience spent too, read only that they changed in every party view", async () => {
    const dir = await withSecrets();
    await bardoIn(dir, "counter", "wren", "ward", "+1");
    await bardoIn(dir, "xp", "wren", "150");
    const a = await bardoIn(dir, "advance", "wren");
    expect(a.code, a.stdout).toBe(0);
    expect(a.stdout).toContain("the secret counter xp changed");
    expect(a.stdout).toContain("the secret counter ward changed");
    expect(a.stdout).toContain("grit 0 to 1");
    const views = [
      a.stdout,
      (await bardoIn(dir, "advance", "wren", "--json")).stdout,
      (await bardoIn(dir, "history")).stdout,
      (await bardoIn(dir, "history", "--json")).stdout,
      (await bardoIn(dir, "history", "--as", "wren")).stdout,
      (await bardoIn(dir, "history", "--as", "tamsin")).stdout,
      (await bardoIn(dir, "brief", "--for", "wren")).stdout,
      (await bardoIn(dir, "brief")).stdout,
      (await bardoIn(dir, "scene", "--as", "wren", "--json")).stdout,
    ];
    for (const [i, v] of views.entries()) {
      expect(v, `view ${i}`).not.toMatch(/xp \d+ to|ward \d+ to|\b150\b/);
      expect(v, `view ${i}`).not.toMatch(/"(before|after)":\s*(4|9|50|150)\b/);
    }
    // the GM's own history keeps the secret wording too, as counter's does
    expect((await bardoIn(dir, "history", "--gm")).stdout).toContain(
      "the secret counter ward changed",
    );
  });
});

describe("an NPC's experience refusals hold no value of its GM-only counters (review m12 P3-A)", () => {
  it("NOT_ENOUGH_XP and TOP_LEVEL say only that it cannot advance; --gm-reply gives the numbers", async () => {
    const dir = withRule();
    await bardoIn(dir, "xp", "hollis", "7", "--reason", "secret progress");
    const r = await bardoIn(dir, "advance", "hollis", "--json");
    expect(r.stdout).toContain("NOT_ENOUGH_XP");
    expect(r.stdout).not.toMatch(/\b7\b|\b3 to go|level 2/);
    const gm = await bardoIn(dir, "advance", "hollis", "--gm-reply", "--json");
    expect(gm.stdout).toContain("3 to go");
    await bardoIn(dir, "xp", "hollis", "40");
    expect((await bardoIn(dir, "advance", "hollis")).code).toBe(0);
    expect((await bardoIn(dir, "advance", "hollis")).code).toBe(0);
    const top = await bardoIn(dir, "advance", "hollis", "--json");
    expect(top.stdout).toContain("TOP_LEVEL");
    expect(top.stdout).not.toMatch(/level 3|\b3\b/);
    expect(
      (await bardoIn(dir, "advance", "hollis", "--gm-reply", "--json")).stdout,
    ).toContain("level 3");
    // a party character's own experience is the party's: its gap stays in the party's reply
    await bardoIn(dir, "xp", "wren", "6");
    expect((await bardoIn(dir, "advance", "wren", "--json")).stdout).toContain(
      "4 to go",
    );
  });
});
