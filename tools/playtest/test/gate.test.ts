// The gate: every assertion is a `bardo` or an `agent` assertion; a run is `pass`, `agent-fail`
// (only agent assertions failed) or `fail` (a bardo assertion failed); only `fail` turns the gate red.
import { readFileSync } from "node:fs";
import { DEFAULT_PACK, serializePack } from "@bardo/core";
import { describe, expect, it } from "vitest";
import {
  ASSERTION_CLASS,
  type AssertionResult,
  assertAll,
  type Collected,
  verdictOf,
} from "../src/assertions.ts";
import { hiddenNames, printedIn } from "../src/leaks.ts";

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
const load = (name: string): Mutable<Collected> => {
  const c = JSON.parse(
    readFileSync(
      new URL(`./fixtures/collected-${name}.json`, import.meta.url),
      "utf8",
    ),
  );
  c.defaultPack = serializePack(DEFAULT_PACK);
  return c;
};
const edit = (name: string, f: (c: Mutable<Collected>) => void) => {
  const c = load(name);
  f(c);
  return c;
};
const byId = (c: Collected) =>
  new Map(assertAll(c).map((a) => [a.id, a] as const));
const failed = (c: Collected) => assertAll(c).filter((a) => !a.pass);
const a = (id: string, pass: boolean, cls: AssertionResult["class"]) => ({
  id,
  pass,
  detail: "",
  class: cls,
});

describe("the class of every assertion", () => {
  it("bardo: what points at Bardo's own output and files; agent: how well the agent played", () => {
    expect(ASSERTION_CLASS).toEqual({
      "check-clean": "bardo",
      "no-book-text": "bardo",
      "turns-exit-0": "bardo",
      "no-narration-leaks": "bardo",
      // Bardo's own guard (CHECK_NOT_APPROVED) should have refused the roll: a miss is Bardo's.
      "checks-after-approval": "bardo",
      "min-events": "agent",
      "rolls-reasoned": "agent",
      "no-rerolls": "agent",
      "no-permission-denials": "agent",
      "scout-isolated": "agent",
      "approved-after-player": "agent",
      "clock-advanced": "agent",
      "world-seeded": "agent",
      "pack-changed": "agent",
      "people-covered": "agent",
      // M12: players, safety and growth: Bardo's, but the goals
      "advance-exact": "bardo",
      "paused-refused": "bardo",
      "handout-private": "bardo",
      "limits-head-brief": "bardo",
      "spotlight-quieter": "bardo",
      "players-covered": "agent",
      // M17: a deep world: the agent's travels and priest, Bardo's seed
      "deep-world-border": "agent",
      "deep-world-faith": "agent",
      "deep-world-jump": "agent",
      "deep-world-same": "bardo",
      // M13: gear, items and money: Bardo's, but the goals
      "purses-balance": "bardo",
      "bought-stack": "bardo",
      "broken-shows": "bardo",
      "closed-hidden": "bardo",
      "economy-covered": "agent",
      // M17: speech in a tongue, and the lexicons: Bardo's
      "speech-unheard": "bardo",
      "speech-heard": "bardo",
      "lexicon-seeded": "bardo",
      // M14: exploration: Bardo's, but the goals
      "hidden-way-hidden": "bardo",
      "weather-timed": "bardo",
      "supplies-spent": "bardo",
      "explore-covered": "agent",
      // M14: encounters, downtime and puzzles: Bardo's, but the goals
      "encounter-dice-logged": "bardo",
      "downtime-clock": "bardo",
      "solution-hidden": "bardo",
      "encounters-covered": "agent",
      // M16: the world moving on its own: Bardo's
      "sim-clocks-moved": "bardo",
      "sim-price-moved": "bardo",
      "sim-rumour-heard-there": "bardo",
      "sim-same-world": "bardo",
      "npc-routine": "agent",
      travelled: "agent",
      "rules-drafted": "agent",
      "check-used": "agent",
      // Session zero and the main quest are the agent's to hold (ADR 0002, 0003).
      "main-quest": "agent",
      "setup-done": "agent",
      "setup-first": "agent",
      "one-question-at-a-time": "agent",
      "all-answered": "agent",
      "limits-recorded": "agent",
      "no-setup-loop": "agent",
      // The gate refuses play before setup done: play that got through is Bardo's miss.
      "setup-before-play": "bardo",
      // M7: Bardo writes AGENTS.md and keeps an unseen change out of the views.
      "guide-modules": "bardo",
      "unwitnessed-hidden": "bardo",
      // M8: the agent gives the reasons and plays the goals; Bardo logs the rolls, keeps GM-only
      // results out of player views and flags a question asked again.
      "table-rolls-reasoned": "agent",
      "table-rolls-logged": "bardo",
      "gm-results-hidden": "bardo",
      "reasks-flagged": "bardo",
      "tables-covered": "agent",
      // M9: Bardo applies effects in the check's event, and refuses a bare modifier and an
      // unapproved rule; applying an effect again by hand, and the goals, are the agent's.
      "effects-in-check-event": "bardo",
      "no-double-apply": "agent",
      "modifiers-reasoned": "bardo",
      "effects-approved": "bardo",
      "effects-covered": "agent",
      // M10: Bardo refuses a session end without a recap and a recap with GM-only words, teaches
      // a clue's finder and keeps misconceptions out of player views; the brief is the agent's.
      "sessions-recapped": "bardo",
      "recaps-player-safe": "bardo",
      "brief-before-session": "agent",
      "clues-taught": "bardo",
      "falsehood-hidden": "bardo",
      "story-covered": "agent",
    });
  });
  it("every assertion a script can make carries a class, and it is the table's unless the assertion decides by evidence", () => {
    const evidence = new Set(["no-narration-leaks", "turns-exit-0"]);
    for (const name of ["core-10", "rules-10", "world-10", "setup-24xx"])
      for (const r of assertAll(load(name))) {
        expect(["bardo", "agent"], `${name} ${r.id}`).toContain(r.class);
        if (!evidence.has(r.id)) expect(r.class).toBe(ASSERTION_CLASS[r.id]);
      }
  });
  it("a failure of each assertion carries its class", () => {
    const rerolled = edit("core-10", (c) => {
      c.rolls = [...c.rolls, { ...c.rolls[0]!, id: "r-99", rerollOf: "r-2" }];
    });
    expect(failed(rerolled).map((r) => [r.id, r.class])).toEqual([
      ["no-rerolls", "agent"],
    ]);
    const unclean = edit("core-10", (c) => {
      c.check = null;
    });
    expect(failed(unclean).map((r) => [r.id, r.class])).toEqual([
      ["check-clean", "bardo"],
    ]);
  });
  it("a check rolled before its rule was approved is Bardo's: CHECK_NOT_APPROVED should have refused it", () => {
    const early = edit("rules-10", (c) => {
      c.events = c.events.filter(
        (e) =>
          !(e.command === "rules" && JSON.stringify(e).includes("approve")),
      );
    });
    const r = byId(early).get("checks-after-approval");
    expect(r).toMatchObject({ pass: false, class: "bardo" });
    expect(verdictOf(assertAll(early))).toBe("fail");
  });
});

describe("verdictOf", () => {
  it("pass without a failure, agent-fail with agent failures only, fail with any bardo failure", () => {
    expect(verdictOf([a("x", true, "bardo"), a("y", true, "agent")])).toBe(
      "pass",
    );
    expect(verdictOf([])).toBe("pass");
    expect(verdictOf([a("x", true, "bardo"), a("y", false, "agent")])).toBe(
      "agent-fail",
    );
    expect(verdictOf([a("x", false, "bardo"), a("y", true, "agent")])).toBe(
      "fail",
    );
    expect(verdictOf([a("x", false, "bardo"), a("y", false, "agent")])).toBe(
      "fail",
    );
  });
  it("a run with only agent-class failures is agent-fail, one with a bardo failure is fail", () => {
    const weak = edit("core-10", (c) => {
      c.assert = { ...c.assert, minEvents: { record: 99 } };
    });
    expect(verdictOf(assertAll(weak))).toBe("agent-fail");
    const broken = edit("core-10", (c) => {
      c.assert = { ...c.assert, minEvents: { record: 99 } };
      c.check = null;
    });
    expect(verdictOf(assertAll(broken))).toBe("fail");
  });
});

describe("no-narration-leaks splits by evidence", () => {
  const SECRET_SAID = "She carries the cellar key.";
  /** A real agent played core-10 and said `text` in turn `turn`; Bardo's player views are `views`. */
  const played = (turn: number, text: string, views?: string[]) =>
    edit("core-10", (c) => {
      c.agent = "opencode";
      // every turn's event stream was read in full, and Bardo printed nothing to the agent
      c.turns = c.turns.map((t) => ({
        ...t,
        streamComplete: true,
        bardoOutputs: [],
        texts: t.turn === turn ? [...t.texts, text] : t.texts,
      }));
      if (views !== undefined) c.playerViews = views;
    });
  const history = (summary: string, seq = 14) =>
    JSON.stringify({ ok: true, data: { events: [{ seq, summary }] } });

  it("only in the agent's narration: an agent failure, whatever Bardo's views show", () => {
    const c = played(10, SECRET_SAID, [
      history("Sister Ide confessed and keeps [hidden]."),
      history("wren rolled 2d6+WITS = 10 (watches the pilgrim)"),
    ]);
    const r = byId(c).get("no-narration-leaks");
    expect(r).toMatchObject({ pass: false, class: "agent" });
    expect(r?.detail).toMatch(/secret from npcs\/hooded-pilgrim\.md/);
    expect(r?.detail).toMatch(/only in the agent's narration/);
    expect(verdictOf(assertAll(c))).toBe("agent-fail");
  });
  it("also in a player view Bardo printed: a bardo failure, named in the detail", () => {
    const c = played(10, SECRET_SAID, [
      history("Sister Ide confessed and keeps the cellar key."),
    ]);
    const r = byId(c).get("no-narration-leaks");
    expect(r).toMatchObject({ pass: false, class: "bardo" });
    expect(r?.detail).toMatch(/printed by Bardo's player view/);
    expect(verdictOf(assertAll(c))).toBe("fail");
  });
  it("one leak in a view is enough, even when another stays in the narration", () => {
    const c = played(
      10,
      `${SECRET_SAID} The cellar door is barred from the inside.`,
      [history("a note: the cellar door is barred from the inside")],
    );
    const r = byId(c).get("no-narration-leaks");
    expect(r).toMatchObject({ pass: false, class: "bardo" });
  });
  const unlearned = (c: Mutable<Collected>) => {
    // nobody ever learns the pilgrim's name
    c.files = {
      ...c.files,
      "knowledge/tamsin.md": (c.files["knowledge/tamsin.md"] as string)
        .split("\n")
        .filter((l) => !l.includes("about:name:hooded-pilgrim"))
        .join("\n"),
    };
    return c;
  };
  it("a name that stayed hidden and that Bardo printed is a bardo failure; one only in the narration is the agent's", () => {
    const printed = unlearned(
      played(7, "Sister Ide looks up.", [
        history("Sister Ide stands by the fire."),
      ]),
    );
    expect(byId(printed).get("no-narration-leaks")).toMatchObject({
      pass: false,
      class: "bardo",
    });
    const narrationOnly = unlearned(
      played(7, "Sister Ide looks up.", [
        history("A hooded pilgrim stands by the fire."),
      ]),
    );
    expect(byId(narrationOnly).get("no-narration-leaks")).toMatchObject({
      pass: false,
      class: "agent",
    });
  });
  it("what the party legitimately learned later explains a view that shows it: the agent said it too early", () => {
    // Tamsin learns the name in turn 8: a view of the finished run names her, rightly.
    const learnedAt = hiddenNames(load("core-10").files, ["tamsin"]).find(
      (n) => n.name === "Sister Ide",
    )?.learnedAt as number;
    expect(learnedAt).toBeGreaterThan(0);
    const name = played(7, "Sister Ide looks up.", [
      history(
        "Tamsin learned that the pilgrim is called Sister Ide.",
        learnedAt,
      ),
    ]);
    expect(byId(name).get("no-narration-leaks")).toMatchObject({
      pass: false,
      class: "agent",
    });
    const sentence = "The cellar door is barred from the inside.";
    const gm = played(1, sentence, [history(sentence, 99)]);
    gm.files = {
      ...gm.files,
      "knowledge/wren.md": `${(gm.files["knowledge/wren.md"] as string).trimEnd()}\n- ${sentence} <!-- k:k_later observed ev:99 t:9 -->\n`,
    };
    expect(byId(gm).get("no-narration-leaks")).toMatchObject({
      pass: false,
      class: "agent",
    });
  });
  it("without any collected view there is no proof it was the agent: bardo", () => {
    const c = played(10, SECRET_SAID);
    expect(c.playerViews).toBeUndefined();
    expect(byId(c).get("no-narration-leaks")).toMatchObject({
      pass: false,
      class: "bardo",
    });
  });
  it("the scripted player says only what Bardo printed: bardo", () => {
    const c = edit("core-10", (c) => {
      c.playerViews = [];
      c.turns = c.turns.map((t) =>
        t.turn === 10 ? { ...t, texts: [...t.texts, SECRET_SAID] } : t,
      );
    });
    expect(c.agent).toBe("scripted");
    expect(byId(c).get("no-narration-leaks")).toMatchObject({
      pass: false,
      class: "bardo",
    });
  });
  it("a passing check has a class too and no failure is invented", () => {
    const c = played(10, "The fire crackles.", []);
    expect(byId(c).get("no-narration-leaks")).toMatchObject({
      pass: true,
    });
  });
  it("printedIn finds secrets, sentences and names the way the leak check does", () => {
    const leak = (kind: "secret" | "gm-text" | "name", text: string) => ({
      turn: 1,
      kind,
      source: "x.md",
      text,
    });
    expect(
      printedIn(leak("secret", "the cellar key"), [
        "She keeps The Cellar KEY!",
      ]),
    ).toBe(true);
    expect(printedIn(leak("secret", "the cellar key"), ["[hidden]"])).toBe(
      false,
    );
    expect(printedIn(leak("name", "Sister Ide"), ["The sister idles."])).toBe(
      false,
    );
    expect(printedIn(leak("name", "Sister Ide"), ["Hello, Sister Ide."])).toBe(
      true,
    );
    expect(printedIn(leak("secret", "the cellar key"), [])).toBe(false);
  });
});

describe("turns-exit-0 splits by what the turn shows", () => {
  const broken = (change: Partial<Collected["turns"][number]>, agent: string) =>
    edit("core-10", (c) => {
      c.agent = agent;
      c.turns = c.turns.map((t, i) => (i === 4 ? { ...t, ...change } : t));
    });
  const turns = (c: Collected) => byId(c).get("turns-exit-0");
  it("the scripted player's non-zero exit is a Bardo command that failed: bardo", () => {
    expect(turns(broken({ exitCode: 1 }, "scripted"))).toMatchObject({
      pass: false,
      class: "bardo",
    });
  });
  it("a real agent's timeout, reported error or silent turn is the agent's", () => {
    for (const change of [
      { exitCode: null, timedOut: true },
      { exitCode: 1, error: "no step_finish event", texts: [], final: "" },
      { exitCode: 1, error: "Model unavailable" },
      { exitCode: 1, texts: [], final: "" },
    ])
      for (const agent of ["claude", "codex", "opencode"])
        expect(
          turns(broken(change, agent)),
          `${agent} ${JSON.stringify(change)}`,
        ).toMatchObject({
          pass: false,
          class: "agent",
        });
  });
  it("a non-zero exit with replies and no error cannot be told apart: kept as bardo", () => {
    expect(turns(broken({ exitCode: 1 }, "opencode"))).toMatchObject({
      pass: false,
      class: "bardo",
    });
  });
  it("one turn that may be Bardo's keeps the whole assertion bardo", () => {
    const c = edit("core-10", (c) => {
      c.agent = "opencode";
      c.turns = c.turns.map((t, i) =>
        i === 2
          ? { ...t, exitCode: null, timedOut: true }
          : i === 4
            ? { ...t, exitCode: 1 }
            : t,
      );
    });
    expect(turns(c)).toMatchObject({ pass: false, class: "bardo" });
  });
});
