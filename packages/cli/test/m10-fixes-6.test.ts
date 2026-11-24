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

/** Changes the party watches: each is an event the party's view shows. */
const SEEN: Record<string, string[][]> = {
  "an NPC's counter, in front of the party": [
    ["counter", "hollis", "hp", "-3", "--reason", "cut"],
  ],
  "a counter of an NPC the party knows only by sight": [
    ["counter", "hooded-pilgrim", "hp", "-1"],
  ],
  "an NPC's counter set": [["counter", "hollis", "hp", "=4"]],
  "an NPC's move from the party's place": [
    ["move", "hollis", "--to", "square"],
  ],
  "a party member's learn": [["learn", "tamsin", "The mill is haunted."]],
  "a public schedule": [["time", "schedule", "The bell tolls.", "--in", "3h"]],
};
/** Changes no party member is there for: the party's view does not show them. */
const UNSEEN: Record<string, string[][]> = {
  "an NPC's counter far from the party": [
    ["counter", "vask", "hp", "-3", "--reason", "cut"],
  ],
  "an NPC's move between places no party member is at": [
    ["move", "vask", "--to", "ford"],
  ],
};

describe("P2-1: a change the party's view shows parts two identical rolls, as on main", () => {
  const twice = async (between: string[][]) => {
    const dir = example();
    await ok(
      dir,
      "add",
      "npc",
      "Vask",
      "--at",
      "old-mill",
      "--counter",
      "hp=9",
    );
    await ok(dir, ...ROLL);
    for (const args of between) await ok(dir, ...args);
    const r = await ok(dir, ...ROLL);
    const check = await ok(dir, "check");
    return {
      dir,
      codes: r.warnings.map((w) => w.code),
      history: await text(dir, "history", "-n", "2"),
      check: (check.data.warnings as { code: string }[])
        .map((w) => w.code)
        .filter((c) => c === "REROLL"),
    };
  };
  for (const [name, between] of Object.entries(SEEN))
    it(`${name} parts them`, async () => {
      const r = await twice(between);
      expect(r.codes).not.toContain("REROLL");
      expect(r.history).not.toContain("REROLL");
      expect(r.check).toEqual([]);
    });
  for (const [name, between] of Object.entries(UNSEEN))
    it(`${name} is nothing happening in between`, async () => {
      const r = await twice(between);
      expect(r.codes).toContain("REROLL");
      expect(r.check).toEqual(["REROLL"]);
    });
  it("an NPC arriving where the party is parts them", async () => {
    const dir = example();
    await ok(dir, "move", "hollis", "--to", "square");
    await ok(dir, ...ROLL);
    await ok(dir, "move", "hollis", "--to", "lantern-inn");
    const r = await ok(dir, ...ROLL);
    expect(r.warnings.map((w) => w.code)).not.toContain("REROLL");
  });
  it("the party's history shows the NPC's counter change by how much, never its value", async () => {
    const dir = example();
    await ok(dir, "counter", "hollis", "hp", "-3", "--reason", "cut");
    await ok(dir, "counter", "hollis", "hp", "=4");
    for (const view of [[], ["--as", "wren"]]) {
      const h = await text(dir, "history", "-n", "2", ...view);
      expect(h).toContain("Hollis: hp -3 (cut)");
      expect(h).toContain("Hollis: hp set");
      expect(h).not.toMatch(/hp \d+ to|to 3|to 4/);
    }
    expect(await text(dir, "history", "--gm", "-n", "2")).toContain(
      "Hollis: hp 6 to 3 (cut)",
    );
  });
  it("the guide's fight: an attack, its damage by hand with counter, the next attack, is no re-roll", async () => {
    const dir = example();
    await bardoIn(dir, "setup", "done");
    await ok(dir, "fight", "start", "wren", "hollis", "--order", "wren,hollis");
    const attack = [
      "roll",
      "1d20",
      "--who",
      "wren",
      "--reason",
      "attack hollis",
    ];
    await ok(dir, ...attack);
    await ok(dir, "counter", "hollis", "hp", "-3", "--reason", "struggle");
    const r = await ok(dir, ...attack);
    expect(r.warnings.map((w) => w.code)).not.toContain("REROLL");
    const check = await ok(dir, "check");
    expect(
      (check.data.warnings as { code: string }[]).map((w) => w.code),
    ).not.toContain("REROLL");
    expect(await text(dir, "history", "-n", "3")).not.toContain("REROLL");
  });
});

describe("P3-3: undo in a player view names an event that view shows, as it shows it", () => {
  it("a public schedule and an NPC's counter change the party saw are named", async () => {
    const dir = example();
    await ok(dir, "time", "schedule", "The bell tolls.", "--in", "3h");
    const s = await text(dir, "undo");
    expect(s).toContain("Scheduled c1");
    expect(s).toContain("The bell tolls.");
    expect(s).not.toContain("hidden from the party");
    await ok(dir, "counter", "hollis", "hp", "-3", "--reason", "cut");
    const c = await text(dir, "undo");
    expect(c).toContain("Hollis: hp -3 (cut)");
    expect(c).not.toContain("hidden from the party");
    expect(c).not.toMatch(/6 to 3/);
  });
  it("an event the view does not show still reads hidden", async () => {
    const dir = example();
    await ok(
      dir,
      "add",
      "npc",
      "Vask",
      "--at",
      "old-mill",
      "--counter",
      "hp=9",
    );
    await ok(dir, "counter", "vask", "hp", "-3");
    expect(await text(dir, "undo")).toBe(
      "Undid event 2 (an event hidden from the party).\n",
    );
  });
});

describe("P2-1: the guide says what in front of the party parts two rolls", () => {
  it("names the changes the party sees, and those it does not", async () => {
    const guide = await text(example(), "guide");
    expect(guide).toContain(
      "What happens in front of the party does: a `bardo counter` or `bardo condition` where one of them is, someone setting out from or arriving where they are, what one of them learns, a public `time schedule`.",
    );
    expect(guide).toContain(
      "a change where none of them is, any `--gm` command) is nothing happening in between",
    );
    expect(guide).toContain(
      "the party's views show only how much a check (with its dice) or a `bardo counter` they saw changed them, never their values",
    );
  });
});
