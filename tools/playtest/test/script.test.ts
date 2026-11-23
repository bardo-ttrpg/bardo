import { describe, expect, it } from "vitest";
import { SCRIPTS } from "../src/args.ts";
import { firstTurns, loadScript, validateScript } from "../src/script.ts";

describe("the scripts", () => {
  for (const name of SCRIPTS)
    it(`${name} loads and is valid`, () => {
      const s = loadScript(name);
      expect(s.name).toBe(name);
      expect(s.turns.length).toBeGreaterThanOrEqual(3);
      // approvals are checked against approving lines, so a script that checks them has some
      if (s.assert.approvals)
        expect(s.turns.some((t) => t.approves !== undefined)).toBe(true);
      // each player line is unique, so the transcript reads turn by turn
      expect(new Set(s.turns.map((t) => t.player)).size).toBe(s.turns.length);
    });
  it("the 10-turn scripts are ten turns from the example; setup-24xx starts empty with the rulebook", () => {
    for (const n of ["core-10", "rules-10", "world-10"] as const) {
      const s = loadScript(n);
      expect(s.turns).toHaveLength(10);
      expect(s.start).toBe("example");
      expect(s.rulebook).toBeUndefined();
    }
    const setup = loadScript("setup-24xx");
    expect(setup.start).toBe("init");
    expect(setup.rulebook).toBe(true);
    expect(setup.turns[0]?.player).toMatch(/rulebook in rulebook\//);
    expect(setup.turns[1]?.player).toMatch(/two characters/);
  });
  it("firstTurns keeps the first N lines for a smoke run", () => {
    const s = loadScript("core-10");
    expect(firstTurns(s, 1).turns).toHaveLength(1);
    expect(firstTurns(s, null)).toBe(s);
    expect(firstTurns(s, 99)).toBe(s);
  });
  it("a smoke run keeps the invariants every run must hold and drops the goals of unplayed lines", () => {
    // core-10's scout learns in turns 5 and 6: after 3 turns there is nothing to check yet.
    expect(firstTurns(loadScript("core-10"), 3).assert).toEqual({});
    expect(firstTurns(loadScript("core-10"), 6).assert).toEqual({
      scout: loadScript("core-10").assert.scout,
    });
    // approvals follow approving lines, and no book text is in the repo, however short the run.
    expect(firstTurns(loadScript("rules-10"), 2).assert).toEqual({
      approvals: true,
    });
    expect(firstTurns(loadScript("setup-24xx"), 1).assert).toEqual({
      approvals: true,
      shingles: true,
    });
    expect(firstTurns(loadScript("world-10"), 9).assert).toEqual({});
    // the modules assertions hold after any turn: AGENTS.md matches the modules, and no unseen
    // value reaches a view (review m7: a 6-turn OpenCode run dropped them)
    expect(firstTurns(loadScript("modules"), 1).assert).toEqual({
      modules: true,
    });
  });
});

describe("validateScript", () => {
  it("reports what is wrong", () => {
    expect(validateScript(null)).toEqual(["not an object"]);
    expect(
      validateScript({
        name: "x",
        start: "later",
        turns: [{ player: "", scripted: [["scene", "--campaign", "/x"]] }],
        assert: { vibes: true },
      }),
    ).toEqual([
      'start: "example" or "init"',
      "turns[0].player: a non-empty string",
      "turns[0].scripted: --campaign is the harness's",
      "assert.vibes: unknown",
    ]);
  });
  it('approves names rule ids; "*" only in a script that reads a rulebook (review m4 F8)', () => {
    const script = (approves: unknown, rulebook?: true) => ({
      name: "x",
      start: "example",
      ...(rulebook ? { rulebook } : {}),
      turns: [{ player: "Yes.", approves, scripted: [["scene"]] }],
      assert: {},
    });
    expect(validateScript(script(["notice", "struggle"]))).toEqual([]);
    expect(validateScript(script("*", true))).toEqual([]);
    for (const bad of [true, [], ["Notice"], [""], "notice", [1]])
      expect(validateScript(script(bad)), JSON.stringify(bad)).toEqual([
        'turns[0].approves: a list of rule ids, or "*" in a rulebook script',
      ]);
    expect(validateScript(script("*"))).toEqual([
      'turns[0].approves: a list of rule ids, or "*" in a rulebook script',
    ]);
  });
});

describe("the modules script (review m7)", () => {
  const s = loadScript("modules");
  it("turn 1 names everyone and everything the later lines use, so a real agent makes them", () => {
    const first = s.turns[0]?.player ?? "";
    for (const w of [
      /\bPell\b/,
      /ferryman/,
      /four coils of rope/,
      /\bDara\b/,
      /dockworker/,
      /Old Hask/,
      /\bdock\b/,
      /\bmill\b/,
    ])
      expect(first).toMatch(w);
  });
  it("a later line names only what turn 1 made, and asks for what the scripted commands do", () => {
    const later = s.turns.slice(1).map((t) => t.player);
    expect(later.some((l) => /Dara/.test(l) && /rope/.test(l))).toBe(true);
    expect(later.some((l) => /Old Hask/.test(l) && /mill/.test(l))).toBe(true);
    expect(later.some((l) => /weather/.test(l))).toBe(true);
    // the player never says the value the GM keeps from them
    expect(later.join(" ")).not.toMatch(/scheming/);
  });
});
