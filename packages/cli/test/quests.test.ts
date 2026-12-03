// Quests through the CLI (ADR 0003): every change an event that undo restores, the scene's
// quest lines, check's warnings, and a secret quest kept out of every player view.
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { SETUP_QUESTIONS } from "@bardo/core";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import {
  answerIds,
  bardoIn,
  cleanup,
  copyExample,
  tempDir,
} from "./helpers.ts";
import { SLOW } from "./slow.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
/** The example without its main quest, as a campaign made before quests would be. */
const example = () => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  rmSync(join(dir, "story/quests.md"));
  return dir;
};
const ok = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args, "--json");
  expect(r.json?.ok, `${args.join(" ")}: ${r.stdout}`).toBe(true);
  return r.json as unknown as {
    revision: number;
    data: Record<string, unknown>;
  };
};
const quests = (dir: string) =>
  readFileSync(join(dir, "story/quests.md"), "utf8");

describe("bardo quest", () => {
  it("adds, steps, clues, deadlines and closes quests, each an event undo restores", async () => {
    const dir = example();
    const a = await ok(
      dir,
      "quest",
      "add",
      "Ring the bell again",
      "--kind",
      "main",
      "--goal",
      "Find out why the bell is silent.",
      "--stakes",
      "The fair fails.",
      "--giver",
      "hollis",
      "--step",
      "Ask Hollis",
    );
    const id = String(a.data.questId);
    expect(id).toBe(`q${a.revision}`);
    expect(a.data).toMatchObject({
      kind: "main",
      questTitle: "Ring the bell again",
      nextStep: "Ask Hollis",
    });
    await ok(dir, "quest", "step", id, "Search the old mill");
    await ok(dir, "quest", "step", id, "--done", "1");
    const before = quests(dir);
    await ok(dir, "quest", "clue", id, "Mud on the cellar stairs.");
    await ok(
      dir,
      "quest",
      "deadline",
      id,
      "The fair opens without the bell.",
      "--in",
      "2d",
    );
    expect((await bardoIn(dir, "time", "schedule", "--list")).stdout).toContain(
      "The fair opens without the bell.",
    );
    await ok(dir, "undo");
    expect((await bardoIn(dir, "time", "schedule", "--list")).stdout).toBe(
      "Nothing is scheduled.\n",
    );
    await ok(dir, "undo");
    expect(quests(dir)).toBe(before);
    const show = await bardoIn(dir, "quest", "show", id);
    expect(show.stdout).toContain(
      "1. [x] Ask Hollis\n  2. [ ] Search the old mill\n  Next: Search the old mill",
    );
    expect(show.stdout).toContain("Given by: Hollis");
    const second = await bardoIn(
      dir,
      "quest",
      "add",
      "Another",
      "--kind",
      "main",
      "--goal",
      "x",
      "--json",
    );
    expect(second.json).toMatchObject({
      ok: false,
      error: { code: "MAIN_QUEST_EXISTS" },
    });
    await ok(dir, "quest", "close", id, "--done", "The bell rings at dawn.");
    expect((await bardoIn(dir, "quest", "list")).stdout).toMatch(
      /^No open quests\.\nNo main quest is open: agree/,
    );
    expect((await bardoIn(dir, "quest", "list", "--all")).stdout).toContain(
      "Outcome: The bell rings at dawn.",
    );
    const closed = await bardoIn(dir, "quest", "step", id, "More", "--json");
    expect(closed.json).toMatchObject({ error: { code: "QUEST_CLOSED" } });
    const h = await bardoIn(dir, "history");
    expect(h.stdout).toContain(
      `quest: New main quest ${id}: Ring the bell again`,
    );
    expect(h.stdout).toContain(
      `quest: Quest ${id} completed: The bell rings at dawn.`,
    );
  });
  it("answers 'what are we doing?' and shows the open quests in the scene", async () => {
    const dir = example();
    await ok(
      dir,
      "quest",
      "add",
      "Ring the bell again",
      "--kind",
      "main",
      "--goal",
      "Ring it.",
      "--step",
      "Find the clapper",
    );
    await ok(
      dir,
      "quest",
      "add",
      "Wren's debt",
      "--kind",
      "personal",
      "--owner",
      "wren",
      "--goal",
      "Pay the miller.",
    );
    const s = await bardoIn(dir, "scene");
    expect(s.stdout).toMatch(
      /\nQuests:\n- Main quest q\d+: Ring the bell again \(next: Find the clapper\)\n- Personal quest q\d+: Wren's debt \(no next step\)/,
    );
    expect(
      (await bardoIn(dir, "scene", "--as", "tamsin")).stdout,
    ).not.toContain("Wren's debt");
    expect(
      (await bardoIn(dir, "quest", "list", "--as", "wren")).stdout,
    ).toContain("Wren's debt");
    expect(
      (await bardoIn(dir, "quest", "list", "--as", "tamsin")).stdout,
    ).not.toContain("Wren's debt");
  });
  it("ties a clue to a claim the party holds, shown with what they know", async () => {
    const dir = example();
    const q = await ok(
      dir,
      "quest",
      "add",
      "Ring the bell",
      "--kind",
      "main",
      "--goal",
      "Ring it.",
      "--step",
      "Go",
    );
    const l = await ok(
      dir,
      "learn",
      "wren",
      "Fresh footprints lead to the well.",
    );
    await ok(
      dir,
      "quest",
      "clue",
      String(q.data.questId),
      String(l.data.claim),
    );
    expect(quests(dir)).toContain(`Clue claim: ${l.data.claim}`);
    expect(
      (await bardoIn(dir, "quest", "show", String(q.data.questId))).stdout,
    ).toContain("Clue: Fresh footprints lead to the well.");
    await ok(
      dir,
      "quest",
      "clue",
      String(q.data.questId),
      "The miller lies.",
      "--gm",
    );
    expect(
      (await bardoIn(dir, "quest", "show", String(q.data.questId))).stdout,
    ).not.toContain("miller");
    expect(
      (await bardoIn(dir, "quest", "show", String(q.data.questId), "--gm"))
        .stdout,
    ).toContain("The miller lies. (GM only)");
  });
});

describe("the example campaign", () => {
  it("ships with its main quest open, so check is clean", async () => {
    const dir = copyExample();
    made.push(join(dir, ".."));
    expect((await bardoIn(dir, "check", "--json")).json).toMatchObject({
      data: { errors: [], warnings: [] },
    });
    expect((await bardoIn(dir, "quest", "list")).stdout).toMatch(
      /^q0 \[main quest, open\] The silent bell\n/,
    );
    const added = await ok(
      dir,
      "quest",
      "add",
      "Wren's debt",
      "--kind",
      "personal",
      "--owner",
      "wren",
      "--goal",
      "Pay the miller.",
    );
    expect(added.data.questId).toBe("q1");
    const second = await bardoIn(
      dir,
      "quest",
      "add",
      "Other",
      "--kind",
      "main",
      "--goal",
      "x",
      "--json",
    );
    expect(second.json).toMatchObject({ error: { code: "MAIN_QUEST_EXISTS" } });
  });
});

describe("quest close and its deadline", () => {
  it("cancels the pending deadline; undo restores the quest and the deadline", async () => {
    const dir = example();
    const q = await ok(
      dir,
      "quest",
      "add",
      "Ring",
      "--kind",
      "main",
      "--goal",
      "Ring it.",
      "--step",
      "Go",
    );
    const id = String(q.data.questId);
    await ok(
      dir,
      "quest",
      "deadline",
      id,
      "The fair opens without the bell.",
      "--in",
      "2d",
    );
    const before = quests(dir);
    const c = await bardoIn(
      dir,
      "quest",
      "close",
      id,
      "--done",
      "The bell rings.",
    );
    expect(c.stdout).toContain("Its deadline c1 is cancelled");
    expect((await bardoIn(dir, "time", "schedule", "--list")).stdout).toBe(
      "Nothing is scheduled.\n",
    );
    await ok(dir, "undo");
    expect(quests(dir)).toBe(before);
    expect((await bardoIn(dir, "time", "schedule", "--list")).stdout).toContain(
      "The fair opens without the bell.",
    );
  });
});

describe("setup done needs a main quest", () => {
  it("refuses without one, and finishes once it is open", async () => {
    const root = tempDir();
    made.push(root);
    const dir = join(root, "camp");
    await bardoIn(dir, "init", dir);
    for (const q of SETUP_QUESTIONS)
      await ok(
        dir,
        "setup",
        "answer",
        q.id,
        ...answerIds(q.id),
        "--you-decide",
      );
    const r = await bardoIn(dir, "setup", "done", "--json");
    expect(r.json).toMatchObject({ error: { code: "SETUP_INCOMPLETE" } });
    expect(JSON.stringify(r.json)).toContain("an open main quest");
    expect(JSON.stringify(r.json)).not.toContain("game (");
    await ok(
      dir,
      "quest",
      "add",
      "Survive",
      "--kind",
      "main",
      "--goal",
      "Live.",
      "--step",
      "Wake up",
    );
    expect((await bardoIn(dir, "setup", "done")).code).toBe(0);
    const c = await bardoIn(dir, "check", "--json");
    expect(c.json).toMatchObject({ data: { errors: [], warnings: [] } });
  });
});

describe("check's quest warnings", () => {
  it("suggests a main quest in an old campaign, and warns about a quest with no next step", async () => {
    const dir = example();
    const w = async (gm = false) =>
      (
        (await bardoIn(dir, "check", ...(gm ? ["--gm"] : []), "--json"))
          .json as unknown as {
          data: { warnings: { code: string }[] };
        }
      ).data.warnings.map((x) => x.code);
    expect(await w()).toEqual(["NO_MAIN_QUEST"]);
    await ok(
      dir,
      "quest",
      "add",
      "Ring",
      "--kind",
      "main",
      "--goal",
      "Ring it.",
    );
    expect(await w()).toEqual(["QUEST_NO_NEXT_STEP"]);
    await ok(
      dir,
      "quest",
      "add",
      "Cult",
      "--kind",
      "secret",
      "--goal",
      "Stop it.",
    );
    await ok(dir, "quest", "deadline", "q2", "Doom.", "--in", "5h");
    expect(await w()).toEqual(["QUEST_NO_NEXT_STEP"]);
    expect(await w(true)).toEqual([
      "QUEST_NO_NEXT_STEP",
      "QUEST_NO_NEXT_STEP",
      "QUEST_DEADLINE_NEAR",
    ]);
  });
});

describe("learn --quest", () => {
  it("shows a secret quest to the character who learned of it, and the party, from then on", async () => {
    const dir = example();
    const q = await ok(
      dir,
      "quest",
      "add",
      "The pilgrim's errand",
      "--kind",
      "secret",
      "--goal",
      "Learn what Sister Ide hides.",
      "--step",
      "Watch her",
    );
    const id = String(q.data.questId);
    expect(JSON.stringify(q)).not.toContain("errand");
    expect((await bardoIn(dir, "quest", "list")).stdout).toMatch(
      /^No open quests\.\nNo main quest is open/,
    );
    const unknown = await bardoIn(dir, "quest", "show", id, "--json");
    const missing = await bardoIn(dir, "quest", "show", "q999", "--json");
    expect(unknown.stdout.replace(id, "q999")).toBe(missing.stdout);
    await ok(
      dir,
      "learn",
      "wren",
      "The pilgrim is on an errand of her own.",
      "--quest",
      id,
    );
    const wren = await bardoIn(dir, "quest", "list", "--as", "wren");
    expect(wren.stdout).toContain("The pilgrim's errand");
    expect(wren.stdout).toContain("Goal: Learn what a hooded pilgrim hides.");
    expect(wren.stdout).not.toContain("Sister Ide");
    expect(
      (await bardoIn(dir, "quest", "list", "--as", "tamsin")).stdout,
    ).not.toContain("errand");
    expect((await bardoIn(dir, "scene", "--as", "wren")).stdout).toContain(
      "Secret quest",
    );
    const bad = await bardoIn(
      dir,
      "learn",
      "wren",
      "x",
      "--quest",
      "q999",
      "--json",
    );
    expect(bad.json).toMatchObject({ error: { code: "UNKNOWN_QUEST" } });
  });
});

const C = "bdfgklmnprstvz";
const V = "aeiou";
const word = fc
  .array(
    fc.tuple(
      fc.constantFrom(...C),
      fc.constantFrom(...V),
      fc.constantFrom(...C),
    ),
    {
      minLength: 3,
      maxLength: 3,
    },
  )
  .map((ss) => ss.map((s) => s.join("")).join(""));

describe("a secret quest never leaks into a player view (property)", () => {
  it(
    "scene, history, quest list, quest show, check and time schedule --list, in text and --json",
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(
            fc.record({
              secret: fc.boolean(),
              words: fc.array(word, { minLength: 5, maxLength: 5 }),
              deadline: fc.boolean(),
              step: fc.boolean(),
            }),
            { minLength: 1, maxLength: 3 },
          ),
          async (drafts) => {
            const dir = example();
            const secrets: { id: string; words: string[] }[] = [];
            for (const d of drafts) {
              const [title = "", goal = "", stakes = "", step = "", doom = ""] =
                d.words;
              const r = await ok(
                dir,
                "quest",
                "add",
                title,
                "--kind",
                d.secret ? "secret" : "side",
                "--goal",
                goal,
                "--stakes",
                stakes,
                "--step",
                step,
              );
              const id = String(r.data.questId);
              if (d.step) await ok(dir, "quest", "step", id, "--done", "1");
              if (d.deadline)
                await ok(dir, "quest", "deadline", id, doom, "--in", "2h");
              if (d.secret) secrets.push({ id, words: d.words });
            }
            const views: string[][] = [
              ["scene"],
              ["scene", "--as", "wren"],
              ["history"],
              ["history", "--as", "tamsin"],
              ["quest", "list", "--all"],
              ["quest", "list", "--as", "wren"],
              ["check"],
              ["time", "schedule", "--list"],
              ...secrets.map((s) => ["quest", "show", s.id]),
            ];
            let shown = "";
            for (const v of views)
              for (const json of [false, true])
                shown += (await bardoIn(dir, ...v, ...(json ? ["--json"] : [])))
                  .stdout;
            for (const s of secrets)
              for (const w of s.words) expect(shown).not.toContain(w);
            // Check's count is the same as with no secret quest at all.
            const withSecrets = (await bardoIn(dir, "check", "--json"))
              .json as unknown as {
              data: { warnings: unknown[] };
            };
            const open = drafts.filter((d) => !d.secret);
            expect(withSecrets.data.warnings.length).toBe(
              1 +
                open.filter((d) => d.step).length +
                open.filter((d) => d.deadline).length,
            );
            const gm = (await bardoIn(dir, "quest", "list", "--gm", "--all"))
              .stdout;
            for (const s of secrets) expect(gm).toContain(s.words[0]);
          },
        ),
        { numRuns: 8 },
      );
    },
    120_000 * SLOW,
  );
});
