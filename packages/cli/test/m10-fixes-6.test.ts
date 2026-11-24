// The findings of the review of the fifth M10 fix round, each pinned. Every judgment in a player
// view uses the events that view shows: a --gm clue on a public quest is one no player view shows,
// and a quest's or a thread's stall counts in a view from the latest event that view shows that
// touched it.
import { readFileSync, writeFileSync } from "node:fs";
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
/** Only what must differ between twins: event and roll numbers, and check's counts. */
const norm = (s: string) =>
  s
    .replace(/"revision":\d+/g, '"revision":#')
    .replace(/"ts":"[^"]*"/g, '"ts":"#"')
    .replace(/"(undid|seq|undoes|sinceEvent)":\d+/g, '"$1":#')
    .replace(/\b(ev|r)-\d+/g, "$1-#")
    .replace(/\bevent \d+/g, "event #")
    .replace(/^(- )?\d+ /gm, "$1# ")
    .replace(/\bk_[0-9a-f]+/g, "k_#")
    .replace(/"events":\d+,"rolls":\d+,"voided":\d+/g, '"events":#')
    .replace(/\bevents \d+, rolls \d+, voided \d+/g, "events #");

/** Every player view the review compared, in text and --json. */
const PLAYER_VIEWS = [
  ["history", "-n", "300"],
  ["history", "-n", "300", "--as", "wren"],
  ["history", "-n", "300", "--as", "tamsin"],
  ["history", "--rolls", "-n", "300"],
  ["scene"],
  ["check"],
  ["quest", "list"],
  ["quest", "show", "q0"],
  ["thread", "--all"],
  ["clue"],
  ["brief"],
  ["brief", "--long"],
  ["session", "draft"],
  ["search", "bell"],
  ["search", "sickle"],
];
const views = async (dir: string) => {
  const out: string[] = [];
  for (const v of PLAYER_VIEWS)
    for (const j of [[], ["--json"]]) {
      const r = await bardoIn(dir, ...v, ...j);
      out.push(`$ ${[...v, ...j].join(" ")}\n${norm(r.stdout + r.stderr)}`);
    }
  return out;
};

const GM_CLUE = [
  "quest",
  "clue",
  "q0",
  "The bell-rope was cut with a cultist's sickle.",
  "--gm",
];
const GM_THREAD = ["thread", "add", "The smugglers return.", "--gm"];
const ROLL = ["roll", "1d6", "--who", "wren", "--reason", "search"];

describe("P1-1: quest clue --gm on a public quest is an event no player view shows", () => {
  const twin = async (between: string[] | null) => {
    const dir = example();
    await bardoIn(dir, "setup", "done");
    await ok(dir, "time", "advance", "10d");
    if (between) await ok(dir, ...between);
    await ok(dir, "time", "advance", "5d");
    return dir;
  };
  it("every player view reads alike with it and without it, the party's QUEST_STALLED included", async () => {
    const a = await twin(null);
    const b = await twin(GM_CLUE);
    expect(await text(a, "check")).toContain("QUEST_STALLED");
    const [va, vb] = [await views(a), await views(b)];
    for (const [i, v] of va.entries()) expect(vb[i]).toBe(v);
    // the GM's view shows the clue, and counts it as the quest moving
    expect(await text(b, "history", "--gm", "-n", "2")).toContain(
      "Quest q0: clue (GM only)",
    );
    expect(await text(b, "check", "--gm")).not.toContain("QUEST_STALLED");
  });
  it("between two identical rolls the second is a re-roll, as with a --gm thread", async () => {
    const twice = async (between: string[]) => {
      const dir = example();
      await ok(dir, ...ROLL);
      await ok(dir, ...between);
      const r = await ok(dir, ...ROLL);
      return {
        codes: r.warnings.map((w) => w.code),
        history: norm(await text(dir, "history", "-n", "3")).replace(
          /= \d+/g,
          "= #",
        ),
        check: ((await ok(dir, "check")).data.warnings as { code: string }[])
          .map((w) => w.code)
          .filter((c) => c === "REROLL"),
      };
    };
    const gm = await twice(GM_THREAD);
    expect(gm.codes).toContain("REROLL");
    expect(gm.check).toEqual(["REROLL"]);
    expect(await twice(GM_CLUE)).toEqual(gm);
  });
  it("its undo, and the refusal of a changed file, name nothing, as for a --gm thread", async () => {
    const undoAfter = async (args: string[]) => {
      const dir = example();
      await ok(dir, ...args);
      const t = norm(await text(dir, "undo"));
      await ok(dir, ...args);
      const j = norm((await bardoIn(dir, "undo", "--json")).stdout);
      await ok(dir, ...args);
      const log = readFileSync(join(dir, ".bardo/events.jsonl"), "utf8")
        .trim()
        .split("\n");
      const last = JSON.parse(log.at(-1) ?? "{}") as {
        files: { path: string }[];
      };
      const path = last.files.find((f) => f.path.endsWith(".md"))?.path ?? "";
      const file = join(dir, path);
      writeFileSync(file, `${readFileSync(file, "utf8")}\nA hand note.\n`);
      const rt = await bardoIn(dir, "undo");
      const rj = await bardoIn(dir, "undo", "--json");
      return [t, j, rt.code, norm(rt.stdout + rt.stderr), norm(rj.stdout)];
    };
    const gm = await undoAfter(GM_THREAD);
    expect(gm[0]).toBe("Undid event # (an event hidden from the party).\n");
    expect(gm[3]).toContain("UNDO_CONFLICT");
    expect(await undoAfter(GM_CLUE)).toEqual(gm);
  });
  it("a GM-only clue does not move the quest file: its stall start is the party's", async () => {
    const dir = example();
    await ok(dir, ...GM_CLUE);
    expect(readFileSync(join(dir, "story/quests.md"), "utf8")).toContain(
      "moved:0 at:0",
    );
  });
});

describe("P2-2: a clue found out of the party's sight does not move its thread for the party", () => {
  const twin = async (find: boolean) => {
    const dir = example();
    const th = String(
      (
        await ok(
          dir,
          "thread",
          "add",
          "Hollis owes the miller a debt.",
          "--about",
          "hollis",
        )
      ).data.threadId,
    );
    const cl = String(
      (
        await ok(
          dir,
          "clue",
          "add",
          "A tally of debts chalked behind the bar.",
          "--points-to",
          th,
          "--at",
          "square",
        )
      ).data.clueId,
    );
    await bardoIn(dir, "setup", "done");
    await ok(dir, "move", "hollis", "--to", "square");
    await ok(dir, "time", "advance", "10d");
    if (find) await ok(dir, "clue", "found", cl, "--by", "hollis");
    await ok(dir, "time", "advance", "5d");
    return { dir, th };
  };
  it("the party's check warns THREAD_STALLED in both twins; the GM's counts the find", async () => {
    const a = await twin(false);
    const b = await twin(true);
    expect(await text(a.dir, "check")).toContain(
      `THREAD_STALLED: Thread ${a.th}`,
    );
    const [va, vb] = [await views(a.dir), await views(b.dir)];
    for (const [i, v] of va.entries()) expect(vb[i]).toBe(v);
    expect(await text(b.dir, "check", "--gm")).not.toContain(
      `THREAD_STALLED: Thread ${b.th}`,
    );
  });
  it("a clue a party member finds moves the thread for the party", async () => {
    const dir = example();
    const th = String(
      (await ok(dir, "thread", "add", "Who rang the bell?")).data.threadId,
    );
    const cl = String(
      (
        await ok(
          dir,
          "clue",
          "add",
          "A frayed rope.",
          "--points-to",
          th,
          "--at",
          "lantern-inn",
        )
      ).data.clueId,
    );
    await bardoIn(dir, "setup", "done");
    await ok(dir, "time", "advance", "10d");
    await ok(dir, "clue", "found", cl, "--by", "wren");
    await ok(dir, "time", "advance", "5d");
    expect(await text(dir, "check")).not.toContain("THREAD_STALLED");
  });
});
