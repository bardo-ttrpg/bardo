// The m6-story review (Fable): the setup gate cannot be opened by editing files, setup allows
// character creation and nothing more, learn --quest and deadlines behave, init refuses a planted
// story/ folder, the one-open-main-quest invariant holds under any add/close/undo, and the quest
// and setup commands survive a crash at every commit step.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { PROTOCOL_WORDS, parseQuests, SETUP_QUESTIONS } from "@bardo/core";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import {
  answerIds,
  bardoBin,
  bardoIn,
  cleanup,
  copyExample,
  snapshot,
  tempDir,
} from "./helpers.ts";
import { SLOW } from "./slow.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
const fresh = async () => {
  const root = tempDir();
  made.push(root);
  const dir = join(root, "camp");
  expect((await bardoIn(dir, "init", dir, "--name", "Review")).code).toBe(0);
  for (const args of [
    ["add", "place", "Mill"],
    ["add", "character", "Ash", "--at", "mill", "--counter", "hp=10"],
    ["add", "npc", "Gob", "--at", "mill", "--counter", "hp=5"],
  ])
    expect((await bardoIn(dir, ...args)).code).toBe(0);
  return dir;
};
const code = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args, "--json");
  return r.json?.ok
    ? "OK"
    : (r.json?.error as { code: string } | undefined)?.code;
};
const events = (dir: string) =>
  readFileSync(join(dir, ".bardo/events.jsonl"), "utf8");
const zeroPath = (dir: string) => join(dir, "story/session-zero.md");
const answerAll = async (dir: string) => {
  for (const q of SETUP_QUESTIONS)
    expect(
      await code(
        dir,
        "setup",
        "answer",
        q.id,
        ...answerIds(q.id),
        "--you-decide",
      ),
    ).toBe("OK");
};
const mainQuest = (dir: string) =>
  code(
    dir,
    "quest",
    "add",
    "Survive",
    "--kind",
    "main",
    "--goal",
    "Live.",
    "--step",
    "Wake",
  );

describe("P1: the gate's state is the event log, not the file", () => {
  it("deleting story/session-zero.md keeps play waiting, and check reports an error", async () => {
    const dir = await fresh();
    rmSync(zeroPath(dir));
    const before = events(dir);
    expect(await code(dir, "record", "Ash walks in")).toBe("SETUP_PENDING");
    const r = await bardoIn(dir, "record", "Ash walks in");
    expect(r.stderr + r.stdout).toContain("is missing");
    expect(events(dir)).toBe(before);
    const c = await bardoIn(dir, "check", "--json");
    expect(c.code).toBe(2);
    expect(JSON.stringify(c.json)).toContain('"code":"SESSION_ZERO_MISSING"');
    expect(JSON.stringify(c.json)).not.toMatch(/remove it/i);
    expect((await bardoIn(dir, "setup")).stdout).toContain("0 of 12");
    // check --accept adopts the deletion, and the gate still holds
    await bardoIn(dir, "check", "--accept");
    expect(await code(dir, "record", "Ash walks in")).toBe("SETUP_PENDING");
    // answering again writes the file anew, and setup done then opens the gate
    await answerAll(dir);
    expect(existsSync(zeroPath(dir))).toBe(true);
    await mainQuest(dir);
    expect(await code(dir, "setup", "done")).toBe("OK");
    expect(await code(dir, "record", "Ash walks in")).toBe("OK");
  });
  it("editing the file's status to done keeps play waiting, and check reports an error", async () => {
    const dir = await fresh();
    const p = zeroPath(dir);
    writeFileSync(
      p,
      readFileSync(p, "utf8").replace("status:setup", "status:done"),
    );
    expect(await code(dir, "record", "Ash walks in")).toBe("SETUP_PENDING");
    expect((await bardoIn(dir, "setup")).stdout).toContain("Play waits");
    const c = await bardoIn(dir, "check", "--json");
    expect(c.code).toBe(2);
    expect(JSON.stringify(c.json)).toContain('"code":"SESSION_ZERO_MISMATCH"');
    // setup done is not a no-op: it checks the answers
    expect(await code(dir, "setup", "done")).toBe("SETUP_INCOMPLETE");
  });
  it("renaming the story folder keeps play waiting", async () => {
    const dir = await fresh();
    renameSync(join(dir, "story"), join(dir, "story.bak"));
    expect(await code(dir, "record", "Ash walks in")).toBe("SETUP_PENDING");
    expect(await code(dir, "roll", "2d6", "--reason", "x")).toBe("OK");
  });
  it("an unreadable file keeps every play command waiting, character creation too, with a hint that never says remove", async () => {
    const dir = await fresh();
    writeFileSync(zeroPath(dir), "garbage\n");
    for (const args of [
      ["record", "x"],
      ["roll", "2d6", "--reason", "Character creation: wits"],
    ]) {
      const r = await bardoIn(dir, ...args, "--json");
      expect(r.json).toMatchObject({ error: { code: "BAD_FILE" } });
      expect(JSON.stringify(r.json)).toContain(
        "Removing it does not finish session zero",
      );
    }
  });
  it("a folder where the file goes: the hint never says removing it finishes anything", async () => {
    const dir = await fresh();
    rmSync(zeroPath(dir));
    mkdirSync(zeroPath(dir));
    const r = await bardoIn(dir, "record", "x", "--json");
    expect(r.json).toMatchObject({ error: { code: "BAD_FILE" } });
    expect(JSON.stringify(r.json)).toContain("Neither finishes session zero");
    expect(JSON.stringify(r.json)).not.toContain("or remove it");
  });
  it("a campaign made before session zero stays set up, even after it records an answer", async () => {
    const dir = copyExample();
    made.push(join(dir, ".."));
    expect(await code(dir, "setup", "answer", "limits", "None.")).toBe("OK");
    rmSync(zeroPath(dir));
    expect(await code(dir, "record", "Wren looks around.")).toBe("OK");
  });
});

describe("P2: setup allows character creation, not combat", () => {
  it("refuses stats, pools, NPC rollers and counter changes; allows raw dice and =n on a party character", async () => {
    const dir = await fresh();
    const refused: string[][] = [
      ["roll", "2d6+HP", "--who", "ash", "--reason", "Ash attacks the goblin"],
      ["roll", "6d10>=8", "--who", "ash", "--reason", "x"],
      ["roll", "2d6", "--who", "gob", "--reason", "Goblin strikes back"],
      ["counter", "ash", "hp", "-3"],
      ["counter", "gob", "hp", "=2"],
      ["condition", "gob", "add", "prone"],
    ];
    const before = events(dir);
    for (const args of refused)
      expect(await code(dir, ...args), args.join(" ")).toBe("SETUP_PENDING");
    expect(events(dir)).toBe(before);
    for (const args of [
      [
        "roll",
        "3d6",
        "--who",
        "ash",
        "--reason",
        "Character creation: strength",
      ],
      ["roll", "4d6kh3", "--reason", "Character creation: wits"],
      ["roll", "2d6+1", "--who", "ash", "--reason", "Character creation: luck"],
      ["counter", "ash", "hp", "=12"],
      ["condition", "ash", "add", "scarred"],
    ])
      expect(await code(dir, ...args), args.join(" ")).toBe("OK");
  });
});

describe("P3: quests and setup", () => {
  it("learn --quest refuses a quest it cannot change and an NPC learner", async () => {
    const dir = copyExample();
    made.push(join(dir, ".."));
    await bardoIn(
      dir,
      "quest",
      "add",
      "Hammer",
      "--kind",
      "personal",
      "--owner",
      "tamsin",
      "--goal",
      "Reforge it.",
    );
    await bardoIn(
      dir,
      "quest",
      "add",
      "Cult",
      "--kind",
      "secret",
      "--goal",
      "Stop it.",
    );
    expect(
      await code(dir, "learn", "wren", "She hears of it.", "--quest", "q1"),
    ).toBe("QUEST_NOT_SECRET");
    expect(
      await code(dir, "learn", "wren", "She hears of it.", "--quest", "q0"),
    ).toBe("QUEST_NOT_SECRET");
    expect(
      await code(dir, "learn", "hooded-pilgrim", "She knows.", "--quest", "q2"),
    ).toBe("NOT_A_CHARACTER");
    expect(
      await code(dir, "learn", "wren", "She hears of it.", "--quest", "q2"),
    ).toBe("OK");
  });
  it("a quest deadline waits in setup, like time schedule", async () => {
    const dir = await fresh();
    await mainQuest(dir);
    const id = "q5";
    expect(
      await code(dir, "quest", "deadline", id, "Doom.", "--in", "2d"),
    ).toBe("SETUP_PENDING");
    expect(await code(dir, "time", "schedule", "Doom.", "--in", "2d")).toBe(
      "SETUP_PENDING",
    );
  });
  it("time schedule --cancel of a quest's deadline clears the quest's link; undo restores both", async () => {
    const dir = copyExample();
    made.push(join(dir, ".."));
    await bardoIn(
      dir,
      "quest",
      "deadline",
      "q0",
      "The fair opens.",
      "--in",
      "2d",
    );
    const linked = readFileSync(join(dir, "story/quests.md"), "utf8");
    expect(linked).toContain("deadline:c1");
    expect(await code(dir, "time", "schedule", "--cancel", "c1")).toBe("OK");
    expect(readFileSync(join(dir, "story/quests.md"), "utf8")).not.toContain(
      "deadline:",
    );
    const c = await bardoIn(dir, "check", "--gm", "--json");
    expect(JSON.stringify(c.json)).not.toContain("QUEST_DEADLINE_PASSED");
    await bardoIn(dir, "undo");
    expect(readFileSync(join(dir, "story/quests.md"), "utf8")).toBe(linked);
    expect((await bardoIn(dir, "time", "schedule", "--list")).stdout).toContain(
      "The fair opens.",
    );
  });
  it("a closed quest drops its cancelled deadline", async () => {
    const dir = copyExample();
    made.push(join(dir, ".."));
    await bardoIn(
      dir,
      "quest",
      "deadline",
      "q0",
      "The fair opens.",
      "--in",
      "2d",
    );
    await bardoIn(dir, "quest", "close", "q0", "--done", "Rung.");
    expect(readFileSync(join(dir, "story/quests.md"), "utf8")).not.toContain(
      "deadline:",
    );
  });
  it("does not say to make the main quest when one is open", async () => {
    const dir = await fresh();
    await mainQuest(dir);
    for (const q of SETUP_QUESTIONS.slice(0, -1))
      await bardoIn(
        dir,
        "setup",
        "answer",
        q.id,
        ...answerIds(q.id),
        "--you-decide",
      );
    const last = await bardoIn(
      dir,
      "setup",
      "answer",
      "opening",
      "--you-decide",
    );
    expect(last.stdout).toContain(
      "the main quest is open: run bardo setup done",
    );
    expect(last.stdout).not.toContain("Make the main quest");
    expect((await bardoIn(dir, "setup")).stdout).not.toContain(
      "Make the main quest",
    );
  });
});

describe("P3: bardo init over a planted story/ folder", () => {
  it("refuses with a clear error and creates nothing", async () => {
    const root = tempDir();
    made.push(root);
    const dir = join(root, "planted");
    mkdirSync(join(dir, "story"), { recursive: true });
    writeFileSync(join(dir, "story/session-zero.md"), "# Session zero\n");
    const r = await bardoIn(dir, "init", dir, "--here", "--json");
    expect(r.json).toMatchObject({
      ok: false,
      error: { code: "CAMPAIGN_EXISTS" },
    });
    expect(JSON.stringify(r.json)).toContain("story/session-zero.md");
    expect(Object.keys(snapshot(dir))).toEqual(["story/session-zero.md"]);
  });
});

describe("P3: exactly one open main quest under any add, close and undo (property)", () => {
  it(
    "in-process, random sequences",
    async () => {
      const op = fc.constantFrom("main", "side", "close", "undo", "close-side");
      await fc.assert(
        fc.asyncProperty(
          fc.array(op, { minLength: 1, maxLength: 10 }),
          async (ops) => {
            const dir = copyExample();
            made.push(join(dir, ".."));
            for (const o of ops) {
              const text = readFileSync(join(dir, "story/quests.md"), "utf8");
              const p = parseQuests(text);
              const quests = p.ok ? p.quests : [];
              const main = quests.find(
                (q) => q.kind === "main" && q.status === "open",
              );
              const side = quests.find(
                (q) => q.kind === "side" && q.status === "open",
              );
              if (o === "main" || o === "side")
                await bardoIn(
                  dir,
                  "quest",
                  "add",
                  "Q",
                  "--kind",
                  o,
                  "--goal",
                  "G.",
                );
              else if (o === "close" && main)
                await bardoIn(
                  dir,
                  "quest",
                  "close",
                  main.id,
                  "--failed",
                  "Lost.",
                );
              else if (o === "close-side" && side)
                await bardoIn(
                  dir,
                  "quest",
                  "close",
                  side.id,
                  "--done",
                  "Done.",
                );
              else if (o === "undo") await bardoIn(dir, "undo");
              const after = parseQuests(
                readFileSync(join(dir, "story/quests.md"), "utf8"),
              );
              expect(after.ok).toBe(true);
              if (after.ok)
                expect(
                  after.quests.filter(
                    (q) => q.kind === "main" && q.status === "open",
                  ).length,
                ).toBeLessThanOrEqual(1);
            }
          },
        ),
        { numRuns: 15 },
      );
    },
    120_000 * SLOW,
  );
});

describe("P3: quest and setup commands survive a crash at every commit step", () => {
  const STEPS = [
    "lock",
    "journal",
    "undo",
    "files",
    "state",
    "events",
    "dice",
    "clear",
  ];
  const cases: { name: string; prep: (dir: string) => void; args: string[] }[] =
    [
      {
        name: "quest close with a deadline",
        prep: (dir) => {
          expect(
            bardoBin(dir, ["quest", "deadline", "q0", "Doom.", "--in", "2d"])
              .code,
          ).toBe(0);
        },
        args: ["quest", "close", "q0", "--done", "Rung."],
      },
      {
        name: "setup answer",
        prep: () => {},
        args: ["setup", "answer", "limits", "No spiders."],
      },
    ];
  for (const c of cases)
    it(
      c.name,
      () => {
        const base = copyExample();
        made.push(join(base, ".."));
        c.prep(base);
        const start = snapshot(base);
        expect(bardoBin(base, c.args).code).toBe(0);
        const want = snapshot(base);
        for (const step of STEPS) {
          const dir = copyExample();
          made.push(join(dir, ".."));
          c.prep(dir);
          const crashed = bardoBin(dir, c.args, {
            BARDO_TESTING: "1",
            BARDO_TEST_FAULT: step,
          });
          expect(crashed.code, `crash at ${step}`).toBe(86);
          // the next command finishes the half-done one (or there is none, after lock)
          expect(bardoBin(dir, ["quest", "list", "--json"]).code, step).toBe(0);
          expect(existsSync(join(dir, ".bardo/pending.json")), step).toBe(
            false,
          );
          expect(snapshot(dir), step).toEqual(step === "lock" ? start : want);
          expect(bardoBin(dir, ["check", "--json"]).code, step).toBe(0);
          if (step !== "lock") {
            expect(bardoBin(dir, ["undo"]).code, step).toBe(0);
            expect(snapshot(dir), `${step} undone`).toEqual(start);
          }
        }
      },
      120_000 * SLOW,
    );
});

describe("P3: story output keys add no plain word to the protocol words", () => {
  it("deadline, goal, all, done, next, own and their kin stay hideable secret values", async () => {
    for (const w of [
      "deadline",
      "goal",
      "all",
      "done",
      "next",
      "own",
      "why",
      "ask",
      "state",
      "n",
      "title",
      "stakes",
      "steps",
      "outcome",
      // M12: "limits" is a command name now, which history prints, so it is reserved
      // (NEWLY_RESERVED, SECRET_NOW_UNHIDEABLE)
      "answer",
      "question",
    ])
      expect(PROTOCOL_WORDS.has(w), w).toBe(false);
    const dir = copyExample();
    made.push(join(dir, ".."));
    await bardoIn(
      dir,
      "add",
      "npc",
      "Owner",
      "--shown-as",
      "a tall stranger",
      "--at",
      "lantern-inn",
      "--secret",
      "word=deadline",
    );
    await bardoIn(dir, "record", "The password is deadline, says Owner");
    const h = await bardoIn(dir, "history");
    expect(h.stdout).not.toContain("deadline");
    expect((await bardoIn(dir, "history", "--gm")).stdout).toContain(
      "deadline",
    );
  });
});

describe("re-review P2-R1: the phase is mirrored in .bardo/state.json", () => {
  const log = (dir: string) => join(dir, ".bardo/events.jsonl");
  const stateOf = (dir: string) =>
    JSON.parse(readFileSync(join(dir, ".bardo/state.json"), "utf8")) as Record<
      string,
      unknown
    >;
  it("the mirror follows init, setup done and its undo; a campaign made before session zero keeps none", async () => {
    const dir = await fresh();
    expect(stateOf(dir).setup).toBe("setup");
    await answerAll(dir);
    await mainQuest(dir);
    await bardoIn(dir, "setup", "done");
    expect(stateOf(dir).setup).toBe("done");
    await bardoIn(dir, "undo");
    expect(stateOf(dir).setup).toBe("setup");
    const old = copyExample();
    made.push(join(old, ".."));
    await bardoIn(old, "roll", "2d6", "--reason", "x");
    expect(stateOf(old)).not.toHaveProperty("setup");
  });
  it("flipping the init line's setup flag keeps play waiting, and check reports it", async () => {
    const dir = await fresh();
    writeFileSync(
      log(dir),
      readFileSync(log(dir), "utf8").replace('"setup":true', '"setup":false'),
    );
    expect(await code(dir, "record", "x")).toBe("SETUP_PENDING");
    // a building command does not let the edited log move the mirror
    expect(await code(dir, "add", "place", "Barn")).toBe("OK");
    expect(await code(dir, "record", "x")).toBe("SETUP_PENDING");
    const c = await bardoIn(dir, "check", "--json");
    expect(c.code).toBe(2);
    expect(JSON.stringify(c.json)).toContain('"code":"SETUP_STATE_MISMATCH"');
  });
  // #74: a log emptied with events in state.json is refused outright (it used to keep play
  // waiting and let setup done start the log over), by check too, which says to put it back
  it("truncating the log and removing the file is refused, check included", async () => {
    const dir = await fresh();
    writeFileSync(log(dir), "");
    rmSync(zeroPath(dir));
    expect(await code(dir, "record", "x")).toBe("BAD_CAMPAIGN");
    expect(await code(dir, "setup", "done")).toBe("BAD_CAMPAIGN");
    const c = await bardoIn(dir, "check", "--json");
    expect(c.json).toMatchObject({
      ok: false,
      error: {
        code: "BAD_CAMPAIGN",
        message: expect.stringContaining("holds no events"),
      },
    });
  });
  it("dropping the init line and marking the file done keeps play waiting", async () => {
    const dir = await fresh();
    writeFileSync(
      log(dir),
      readFileSync(log(dir), "utf8").split("\n").slice(1).join("\n"),
    );
    const p = zeroPath(dir);
    writeFileSync(
      p,
      readFileSync(p, "utf8").replace("status:setup", "status:done"),
    );
    expect(await code(dir, "record", "x")).toBe("SETUP_PENDING");
  });
});

describe("re-review P3-R2: world routine in setup is building", () => {
  it("defines an NPC's routine while play waits, and moves no clock", async () => {
    const dir = await fresh();
    await bardoIn(dir, "module", "on", "world");
    await bardoIn(dir, "add", "place", "Barn", "--exit", "mill:5");
    expect(await code(dir, "world", "routine", "gob", "--home", "barn")).toBe(
      "OK",
    );
    expect(await code(dir, "time", "advance", "1h")).toBe("SETUP_PENDING");
    expect(await code(dir, "move", "gob", "--to", "mill")).toBe(
      "SETUP_PENDING",
    );
  });
});

describe("re-review P3-R3: bardo init where a folder it makes is a file", () => {
  it("refuses cleanly and creates nothing", async () => {
    const root = tempDir();
    made.push(root);
    const dir = join(root, "z2");
    mkdirSync(dir);
    writeFileSync(join(dir, "story"), "x\n");
    const r = await bardoIn(dir, "init", dir, "--here", "--json");
    expect(r.json).toMatchObject({ ok: false, error: { code: "BAD_FILE" } });
    expect(JSON.stringify(r.json)).toContain("Nothing was created");
    expect(Object.keys(snapshot(dir))).toEqual(["story"]);
  });
});
