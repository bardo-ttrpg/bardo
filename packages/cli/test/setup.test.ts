// Session zero through the CLI (ADR 0002): a new campaign waits in setup, the gate refuses
// exactly the commands that play, and the answers stay in story/session-zero.md.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SETUP_QUESTIONS } from "@bardo/core";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample, tempDir } from "./helpers.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});

const fresh = async () => {
  const root = tempDir();
  made.push(root);
  const dir = join(root, "camp");
  expect((await bardoIn(dir, "init", dir, "--name", "Zero")).code).toBe(0);
  return dir;
};
// The gate tests cover every play command, those of the modules too, so these campaigns have them on.
const ALL_MODULES = ["world", "calendar", "combat", "oracle"];
const built = async () => {
  const dir = await fresh();
  for (const args of [
    ["module", "on", ...ALL_MODULES],
    ["add", "place", "The Yard", "--exit", "the-gate:3"],
    ["add", "place", "The Gate", "--exit", "the-yard:3"],
    [
      "add",
      "character",
      "Ash",
      "--at",
      "the-yard",
      "--fact",
      "wits=2",
      "--counter",
      "hp=5",
    ],
    [
      "add",
      "npc",
      "Mara Vell",
      "--at",
      "the-yard",
      "--shown-as",
      "a masked guard",
    ],
    [
      "table",
      "add",
      "upbringing",
      "--name",
      "Upbringing",
      "--entry",
      "a farm",
      "--entry",
      "a city",
    ],
  ])
    expect((await bardoIn(dir, ...args)).code, args.join(" ")).toBe(0);
  return dir;
};
const finish = async (dir: string) => {
  for (const q of SETUP_QUESTIONS)
    expect(
      (
        await bardoIn(
          dir,
          "setup",
          "answer",
          q.id,
          ...(q.id === "modules" ? ALL_MODULES : []),
          "--you-decide",
        )
      ).code,
    ).toBe(0);
  expect(
    (
      await bardoIn(
        dir,
        "quest",
        "add",
        "Open the gate",
        "--kind",
        "main",
        "--goal",
        "Get through the gate.",
        "--step",
        "Find the key",
      )
    ).code,
  ).toBe(0);
  return bardoIn(dir, "setup", "done", "--json");
};

describe("bardo setup", () => {
  it("prints the next question with its help, one at a time", async () => {
    const dir = await fresh();
    const r = await bardoIn(dir, "setup");
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("0 of 12 questions answered");
    expect(r.stdout).toContain("Next question: game (The game and its rules)");
    expect(r.stdout).toContain(SETUP_QUESTIONS[0]?.ask);
    expect(r.stdout).toContain('If the player says "you decide"');
    expect(r.stdout).not.toContain("setting (Setting and genre)");
    await bardoIn(
      dir,
      "setup",
      "answer",
      "game",
      "Simple 2d6 rules we make up.",
    );
    const j = await bardoIn(dir, "setup", "--json");
    expect(j.json).toMatchObject({
      ok: true,
      command: "setup",
      data: {
        status: "setup",
        answeredCount: 1,
        questionCount: 12,
        nextQuestion: { questionId: "setting" },
      },
    });
  });
  it("--all lists every question, its status and the answer", async () => {
    const dir = await fresh();
    await bardoIn(dir, "setup", "answer", "tone", "Cozy, with some danger.");
    await bardoIn(dir, "setup", "answer", "dice", "--you-decide");
    await bardoIn(dir, "setup", "ask", "Any favourite books?");
    const r = await bardoIn(dir, "setup", "--all");
    expect(r.stdout).toContain(
      "## Tone [tone] answered\nCozy, with some danger.",
    );
    expect(r.stdout).toContain("## Dice visibility [dice] you decide");
    expect(r.stdout).toContain(
      "## Any favourite books? [ask-1, your own] open",
    );
    const j = await bardoIn(dir, "setup", "--all", "--json");
    const all = (
      j.json as unknown as { data: { everyQuestion: { questionId: string }[] } }
    ).data.everyQuestion;
    expect(all.map((a) => a.questionId)).toEqual([
      ...SETUP_QUESTIONS.map((q) => q.id),
      "ask-1",
    ]);
  });
  it("records answers in story/session-zero.md, as events that undo restores", async () => {
    const dir = await fresh();
    const file = join(dir, "story/session-zero.md");
    const before = readFileSync(file, "utf8");
    await bardoIn(
      dir,
      "setup",
      "answer",
      "limits",
      "Lines: no spiders. Veils: torture.",
    );
    expect(readFileSync(file, "utf8")).toContain(
      "<!-- q:limits answered -->\nLines: no spiders. Veils: torture.",
    );
    const replaced = await bardoIn(
      dir,
      "setup",
      "answer",
      "limits",
      "None.",
      "--json",
    );
    expect(replaced.json).toMatchObject({
      ok: true,
      data: { answerText: "None." },
    });
    await bardoIn(dir, "undo");
    expect(readFileSync(file, "utf8")).toContain(
      "Lines: no spiders. Veils: torture.",
    );
    await bardoIn(dir, "undo");
    expect(readFileSync(file, "utf8")).toBe(before);
    const h = await bardoIn(dir, "history");
    expect(h.stdout).toContain(
      "setup: Session zero: Limits: lines and veils: Lines: no spiders.",
    );
    expect((await bardoIn(dir, "check", "--json")).json).toMatchObject({
      data: { errors: [], warnings: [{ code: "SETUP_PENDING" }] },
    });
  });
  it("setup done refuses until every question is answered, then play begins", async () => {
    const dir = await built();
    const early = await bardoIn(dir, "setup", "done", "--json");
    expect(early.code).toBe(2);
    expect(early.json).toMatchObject({ error: { code: "SETUP_INCOMPLETE" } });
    expect(JSON.stringify(early.json)).toContain("goal (Length and goal)");
    expect((await finish(dir)).json).toMatchObject({
      ok: true,
      data: { status: "done" },
    });
    expect((await bardoIn(dir, "roll", "2d6", "--reason", "go")).code).toBe(0);
    expect((await bardoIn(dir, "check", "--json")).json).toMatchObject({
      data: { errors: [] },
    });
    expect((await bardoIn(dir, "setup")).stdout).toContain(
      "Session zero is done",
    );
    const again = await bardoIn(dir, "setup", "done");
    expect(again.stdout).toContain("already done");
  });
});

describe("the strict gate", () => {
  // Every command that plays, as a player would run it: each refuses with SETUP_PENDING.
  const PLAY: string[][] = [
    ["roll", "--check", "notice", "--who", "ash", "--reason", "x"],
    ["roll", "--check", "notice", "--who", "ash", "--vs", "masked-guard"],
    // M9: a check's effects are play, like the check (ADR 0005).
    [
      "roll",
      "--check",
      "notice",
      "--who",
      "ash",
      "--target",
      "masked-guard",
      "--mod=+1",
      "--mod-reason",
      "x",
    ],
    ["record", "Something happens."],
    ["record", "A secret.", "--gm"],
    ["learn", "ash", "The yard is quiet."],
    ["move", "ash", "--to", "the-gate"],
    ["travel", "ash", "--to", "the-yard"],
    ["time", "advance", "1h"],
    ["time", "schedule", "The bell rings.", "--in", "1h"],
    ["fight", "start", "ash", "--order", "ash"],
    ["table", "roll", "upbringing", "--reason", "x"],
    ["oracle", "Is the gate open?", "--odds", "even"],
    ["table", "roll", "upbringing", "--who", "masked-guard", "--reason", "x"],
  ];
  // Refused in setup: a GM-only roll is never character creation.
  const PLAY_ONLY_IN_PLAY: string[][] = [
    ["table", "roll", "upbringing", "--who", "ash", "--gm", "--reason", "x"],
    // M10: closing or reopening a thread and finding a clue play (they run in m10-story.test.ts).
    ["thread", "close", "th1", "--outcome", "x"],
    ["thread", "reopen", "th1"],
    ["clue", "found", "cl1", "--by", "ash"],
    ["tell", "ash", "masked-guard", "--about", "ash"],
    ["distrust", "ash", "masked-guard"],
    ["session", "start"],
    ["session", "end", "--recap", "x"],
  ];
  // Building: each runs while in setup.
  const BUILD: string[][] = [
    // Character creation rolls stats with plain dice (question 6).
    ["roll", "3d6", "--who", "ash", "--reason", "Character creation: strength"],
    ["roll", "4d6kh3", "--reason", "Character creation: wits"],
    ["add", "thing", "Rope", "--at", "ash"],
    ["name", "--gm", "--count", "2"],
    ["world", "pack", "use", "neutral"],
    [
      "rules",
      "add",
      "notice",
      "--roll",
      "2d6+WITS",
      "--band",
      "10+:success",
      "--band=-9:miss",
    ],
    ["rules", "list"],
    // M9: drafting a rule with effects and modifiers builds.
    [
      "rules",
      "add",
      "jab",
      "--roll",
      "2d6",
      "--band",
      "7+:hit",
      "--band=-6:miss",
      "--effect",
      "hit: target hp -1d6",
      "--effect",
      "cost: self stamina -1",
      "--modifiers=-1..+1",
    ],
    ["table", "add", "trait", "--from", "starter:npc-trait"],
    ["table"],
    ["table", "list", "--gm"],
    ["table", "show", "trait"],
    [
      "table",
      "roll",
      "upbringing",
      "--who",
      "ash",
      "--reason",
      "Character creation: upbringing",
    ],
    ["counter", "ash", "hp", "=6"],
    ["condition", "ash", "add", "tired"],
    ["scene"],
    ["scene", "--gm"],
    ["history"],
    ["check"],
    ["time"],
    ["time", "schedule", "--list"],
    ["setup"],
    // M10: adding threads and clues, and listing them, build.
    ["thread", "add", "A promise made at the gate."],
    ["thread", "add", "A spy in the yard.", "--gm"],
    ["thread"],
    ["thread", "list", "--gm", "--all"],
    ["clue", "add", "Mud on the guard's boots."],
    ["clue", "--gm"],
    ["session"],
    ["session", "draft"],
    ["undo"],
  ];
  it("refuses every play command with SETUP_PENDING, naming the next question", async () => {
    const dir = await built();
    const before = readFileSync(join(dir, ".bardo/events.jsonl"), "utf8");
    for (const args of [...PLAY, ...PLAY_ONLY_IN_PLAY]) {
      const r = await bardoIn(dir, ...args, "--json");
      expect(r.json?.ok, args.join(" ")).toBe(false);
      expect(JSON.stringify(r.json), args.join(" ")).toContain(
        '"code":"SETUP_PENDING"',
      );
      expect(JSON.stringify(r.json)).toContain("Next question: game");
      expect(r.code).toBe(2);
    }
    expect(readFileSync(join(dir, ".bardo/events.jsonl"), "utf8")).toBe(before);
    expect(existsSync(join(dir, ".bardo/dice.jsonl"))).toBe(false);
  });
  it("lets every building command run", async () => {
    const dir = await built();
    for (const args of BUILD) {
      const r = await bardoIn(dir, ...args, "--json");
      expect(r.json?.ok, `${args.join(" ")}: ${r.stdout}`).toBe(true);
    }
  });
  it("opens once session zero is done", async () => {
    const dir = await built();
    await finish(dir);
    for (const args of [
      ["roll", "2d6+WITS", "--who", "ash", "--reason", "x"],
      ...PLAY.filter((a) => !a.includes("--check")),
    ]) {
      const r = await bardoIn(dir, ...args, "--json");
      expect(r.json?.ok, `${args.join(" ")}: ${r.stdout}`).toBe(true);
    }
  });
  it("undoing setup done puts the campaign back in setup", async () => {
    const dir = await built();
    await finish(dir);
    await bardoIn(dir, "undo");
    const r = await bardoIn(dir, "record", "Something happens.", "--json");
    expect(r.json).toMatchObject({ error: { code: "SETUP_PENDING" } });
    expect(JSON.stringify(r.json)).toContain("bardo setup done");
  });
  it("keeps play waiting when the file cannot be read", async () => {
    const dir = await built();
    writeFileSync(
      join(dir, "story/session-zero.md"),
      "# Session zero\nbroken\n",
    );
    const r = await bardoIn(dir, "record", "Something happens.", "--json");
    expect(r.json).toMatchObject({ error: { code: "BAD_FILE" } });
    const c = await bardoIn(dir, "check", "--json");
    expect(c.code).toBe(2);
    expect(JSON.stringify(c.json)).toContain("Session zero does not read");
  });
});

describe("campaigns made before session zero", () => {
  it("count as set up: the example plays unchanged", async () => {
    const dir = copyExample();
    made.push(join(dir, ".."));
    expect((await bardoIn(dir, "roll", "2d6", "--reason", "x")).code).toBe(0);
    expect((await bardoIn(dir, "move", "wren", "--to", "square")).code).toBe(0);
    const s = await bardoIn(dir, "setup");
    expect(s.stdout).toContain(
      "made before session zero, so it counts as set up",
    );
    expect(existsSync(join(dir, "story/session-zero.md"))).toBe(false);
    expect((await bardoIn(dir, "scene")).stdout).not.toContain("Session zero");
  });
  it("may record answers later, and stay set up", async () => {
    const dir = copyExample();
    made.push(join(dir, ".."));
    expect(
      (await bardoIn(dir, "setup", "answer", "limits", "No spiders.")).code,
    ).toBe(0);
    expect(readFileSync(join(dir, "story/session-zero.md"), "utf8")).toContain(
      "status:done",
    );
    expect((await bardoIn(dir, "roll", "2d6", "--reason", "x")).code).toBe(0);
    // M12: a campaign without a limits file reads its answer as one line
    expect((await bardoIn(dir, "scene")).stdout).toMatch(
      /^Limits \(lines and veils, always\): line 1: No spiders\.\n/,
    );
  });
});

describe("the answers in every session", () => {
  it("scene shows the limits at the top, in every view, and says when setup is pending", async () => {
    const dir = await built();
    await bardoIn(
      dir,
      "setup",
      "answer",
      "limits",
      "Lines: spiders. Veils: torture.",
    );
    // M12: the answer joins the limits list as one line; the agent splits it with the player
    expect((await bardoIn(dir, "scene")).stdout).toContain(
      "Limits (lines and veils, always): line 1: Lines: spiders. Veils: torture.",
    );
    await bardoIn(dir, "limits", "add", "line", "spiders");
    await bardoIn(dir, "limits", "add", "veil", "torture");
    await bardoIn(dir, "limits", "remove", "1");
    for (const view of [[], ["--gm"], ["--as", "ash"]]) {
      const r = await bardoIn(dir, "scene", ...view);
      expect(r.stdout).toContain(
        "Limits (lines and veils, always): line 2: spiders; veil 3: torture",
      );
      expect(r.stdout).toContain("Session zero is not finished");
      const j = await bardoIn(dir, "scene", ...view, "--json");
      expect(j.json).toMatchObject({
        data: {
          limitsText: "line 2: spiders; veil 3: torture",
          setupPending: true,
        },
      });
    }
  });
  it("a hidden name in an answer stays hidden in player views", async () => {
    const dir = await built();
    await bardoIn(
      dir,
      "setup",
      "answer",
      "opening",
      "Mara Vell confronts us at the gate.",
    );
    for (const args of [
      ["setup", "--all"],
      ["history"],
      ["setup", "--all", "--json"],
    ]) {
      const r = await bardoIn(dir, ...args);
      expect(r.stdout, args.join(" ")).not.toContain("Mara Vell");
    }
    expect((await bardoIn(dir, "history", "--gm")).stdout).toContain(
      "Mara Vell",
    );
  });
});
