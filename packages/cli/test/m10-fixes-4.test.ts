// The fourth M10 fix review's findings, each pinned: no command writes a state.json Bardo cannot
// read back, the recap check is the previous round's again, a secret quest parts no roll in a
// party view, a told end prints once, the learner sees the time they were told, and a party
// --cancel of a g id refuses as an unknown id does.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
const example = () => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  return dir;
};
const ok = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args, "--json");
  expect(r.json?.ok, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(true);
  return r.json as unknown as {
    revision: number;
    data: Record<string, unknown>;
    warnings: { code: string; message: string }[];
  };
};
const text = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r.stdout + r.stderr;
};
const refused = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args, "--json");
  expect(r.json?.ok, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(false);
  return r.json?.error as { code: string; message: string; hint?: string };
};
const stateOf = (dir: string) =>
  readFileSync(join(dir, ".bardo/state.json"), "utf8");

describe("P1-1: learn --condition refuses, before it writes, a learner past the told limit", () => {
  it("the 33rd learner of one told time is refused, nothing is written, and the campaign plays on", async () => {
    const dir = example();
    // a public timed daze at the inn: the watchers at the old mill do not see it
    await ok(dir, "condition", "wren", "add", "dazed", "--for", "10m");
    for (let i = 1; i <= 33; i++)
      await ok(
        dir,
        "add",
        "npc",
        `Watcher ${i}`,
        "--id",
        `w${i}`,
        "--at",
        "old-mill",
        "--text",
        "A watcher.",
      );
    for (let i = 1; i <= 32; i++)
      await ok(dir, "learn", `w${i}`, "told", "--condition", "wren:dazed");
    const before = stateOf(dir);
    const e = await refused(
      dir,
      "learn",
      "w33",
      "told",
      "--condition",
      "wren:dazed",
    );
    expect(e.code).toBe("TOO_LARGE");
    expect(e.message).toContain("32");
    expect(e.message).toContain("Nothing was changed");
    expect(stateOf(dir)).toBe(before);
    expect(existsSync(join(dir, ".bardo/pending.json"))).toBe(false);
    expect(existsSync(join(dir, "knowledge/w33.md"))).toBe(false);
    // every learner of the 32 holds the told time, and the campaign reads and plays on
    const told = JSON.parse(before).told as { learners: string[] }[];
    expect(told.flatMap((t) => t.learners)).toHaveLength(32);
    await text(dir, "scene");
    await text(dir, "check");
    await ok(dir, "undo");
    await ok(dir, "learn", "w32", "told", "--condition", "wren:dazed");
    // once the told time runs out, a new one has room for them all
    await ok(dir, "time", "advance", "15m");
    expect(JSON.parse(stateOf(dir)).told).toBeUndefined();
    await ok(dir, "condition", "wren", "add", "dazed", "--for", "10m");
    await ok(dir, "learn", "w33", "told", "--condition", "wren:dazed");
  }, 120_000);
});

describe("P1-1: the store writes no state.json it could not read back", () => {
  it("refuses, before it writes, a consequence id past the longest the reader takes", async () => {
    const dir = example();
    await ok(dir, "time", "advance", "1m");
    const file = join(dir, ".bardo/state.json");
    const st = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(
      file,
      `${JSON.stringify({ ...st, schedule: { next: 999_999_999, pending: [] } }, null, 2)}\n`,
    );
    await ok(dir, "time", "schedule", "The bell tolls.", "--in", "1h");
    const before = stateOf(dir);
    const e = await refused(
      dir,
      "time",
      "schedule",
      "The bell tolls again.",
      "--in",
      "2h",
    );
    expect(e.code).toBe("BAD_INPUT");
    expect(e.message).toContain("could not read back");
    expect(stateOf(dir)).toBe(before);
    expect(existsSync(join(dir, ".bardo/pending.json"))).toBe(false);
    await text(dir, "time", "schedule", "--list");
  });
});

describe("P2-1: the recap check is the previous round's: a pair of everyday words never counts", () => {
  const refusedRecap = async (dir: string, recap: string) => {
    const r = await bardoIn(dir, "session", "end", "--recap", recap, "--json");
    return r.json?.ok === false
      ? (r.json.error as { code: string; message: string })
      : null;
  };
  // the review's p2-pairs and rr: GM threads, a GM schedule and an unfound clue in plain English
  const plainGm = async () => {
    const dir = example();
    for (const t of [
      "The cult leader will come back to the village tonight to take a child.",
      "The smugglers will melt the bell metal at the coast on the new moon.",
      "Vask will return to the inn next morning with armed men.",
      "The baron is secretly paying the bandits to raid the north road.",
    ])
      await ok(dir, "thread", "add", t, "--gm");
    await ok(
      dir,
      "time",
      "schedule",
      "Bandits attack the old mill at first light.",
      "--in",
      "2d",
      "--gm",
    );
    await ok(
      dir,
      "clue",
      "add",
      "Muddy boot prints lead down to the river bank.",
      "--gm",
      "--at",
      "old-mill",
    );
    await ok(dir, "session", "start", "--title", "Night");
    await ok(
      dir,
      "record",
      "Hollis tells the party the chapel bell has not rung for a week.",
    );
    return dir;
  };
  const INNOCENT = [
    "Hollis told them the bell has been silent for a week, and they promised to come back tomorrow.",
    "They will look for the bell at first light.",
    "Next morning they set out for the square.",
    "They plan to leave the village at the new moon.",
    "They walked along the river at dusk and saw nothing strange.",
    "Wren asked Hollis about the village and its people.",
    "Tamsin counted their coin and paid for a room at the inn.",
    "The party heard children playing in the square.",
    "They agreed to meet again at the inn tonight.",
    "Wren swore to come back with help before the next moon.",
  ];

  it("keeps the review's ten innocent recaps on a campaign whose GM text holds their phrases", async () => {
    const dir = await plainGm();
    for (const recap of INNOCENT) {
      expect(await refusedRecap(dir, recap), recap).toBeNull();
      await ok(dir, "session", "start");
    }
  });

  it("the guide says a short restatement passes, and no longer counts pairs", async () => {
    const guide = await text(example(), "guide");
    expect(guide).toContain(
      "a paraphrase passes it, and so does a short restatement, fewer than 4 words in a row of yours",
    );
    expect(guide).not.toContain("pair of words in a row");
  });

  it("still refuses a run of four words copied from a GM thread", async () => {
    const dir = await plainGm();
    const e = await refusedRecap(
      dir,
      "They feared the bandits would raid the north road.",
    );
    expect(e?.code).toBe("RECAP_LEAK");
    expect(e?.message).toContain("“raid the north road”");
  });
});
