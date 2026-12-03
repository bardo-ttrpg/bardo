// The fourth M10 fix review's findings, each pinned: no command writes a state.json Bardo cannot
// read back, the recap check is the previous round's again, a secret quest parts no roll in a
// party view, a told end prints once, the learner sees the time they were told, and a party
// --cancel of a g id refuses as an unknown id does.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";
import { SLOW } from "./slow.ts";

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
  it(
    "the 33rd learner of one told time is refused, nothing is written, and the campaign plays on",
    async () => {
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
    },
    120_000 * SLOW,
  );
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
    expect(e.code).toBe("INTERNAL_STATE");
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
    const guide = await text(example(), "guide", "--all");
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

describe("P2-2: a secret quest's events part no roll in a party view", () => {
  const norm = (s: string) =>
    s
      .replace(/"revision":\d+/g, '"revision":#')
      .replace(/"ts":"[^"]*"/g, '"ts":"#"')
      .replace(/\bev-\d+/g, "ev-#")
      .replace(/\bevent \d+/g, "event #");
  const ROLL = ["roll", "1d6", "--who", "wren", "--reason", "search"];
  /** A campaign with a secret quest q1, and what each GM-only quest command between two rolls is. */
  const secretQuest = async () => {
    const dir = example();
    await ok(
      dir,
      "quest",
      "add",
      "Flood the tunnel",
      "--kind",
      "secret",
      "--goal",
      "Hollis floods it.",
    );
    return dir;
  };
  const BETWEEN: Record<string, string[][]> = {
    add: [
      [
        "quest",
        "add",
        "Bury the bell",
        "--kind",
        "secret",
        "--goal",
        "Hollis buries it.",
      ],
    ],
    step: [["quest", "step", "q1", "Open the sluice"]],
    clue: [["quest", "clue", "q1", "Wet stones by the sluice."]],
    deadline: [["quest", "deadline", "q1", "--in", "2d", "It floods."]],
    close: [["quest", "close", "q1", "--done", "The tunnel floods."]],
  };
  for (const [name, between] of Object.entries(BETWEEN))
    it(`quest ${name} of a secret quest between two identical rolls: the second is a re-roll, as with nothing between`, async () => {
      const run = async (gm: boolean) => {
        const dir = await secretQuest();
        await ok(dir, ...ROLL);
        if (gm) for (const args of between) await ok(dir, ...args);
        const r = await ok(dir, ...ROLL);
        // the dice and the numbers events and rolls take are not what is compared
        const plainer = (s: string) =>
          norm(s)
            .replace(/^\d+ /gm, "# ")
            .replace(/\br-\d+/g, "r-#")
            .replace(/= \d+/g, "= #");
        return {
          codes: r.warnings.map((w) => w.code),
          history: plainer(await text(dir, "history", "-n", "2")),
          rolls: plainer(await text(dir, "history", "--rolls", "-n", "2")),
        };
      };
      const plain = await run(false);
      const hidden = await run(true);
      expect(plain.codes).toContain("REROLL");
      expect(hidden).toEqual(plain);
    });

  it("the guide counts a secret quest's commands among the hidden events undo names nothing of", async () => {
    expect(await text(example(), "guide", "--all")).toContain(
      "of an event the party's view does not show (any `--gm` command, a secret quest's,",
    );
  });

  it("undo of a secret quest's event reads as undo of any GM-only event", async () => {
    const undoAfter = async (args: string[]) => {
      const dir = example();
      await ok(dir, ...args);
      return [
        norm(await text(dir, "undo")),
        norm((await bardoIn(dir, "history", "-n", "3")).stdout),
      ];
    };
    const quest = await undoAfter([
      "quest",
      "add",
      "Flood the tunnel",
      "--kind",
      "secret",
      "--goal",
      "Hollis floods it.",
    ]);
    const thread = await undoAfter([
      "thread",
      "add",
      "Hollis floods the tunnel.",
      "--gm",
    ]);
    expect(quest).toEqual(thread);
  });
});

/** The example with a check that always dazes its target for 10 minutes. */
const dazing = async () => {
  const dir = example();
  await ok(dir, "set", "hollis", "pow=20");
  await ok(
    dir,
    "rules",
    "add",
    "daze",
    "--roll",
    "1d6+POW",
    "--band",
    "21+:hit",
    "--band=-20:miss",
    "--effect",
    "hit: target gains dazed for 10m",
  );
  await ok(dir, "rules", "approve", "daze");
  return dir;
};
const daze = (dir: string, target: string, ...gm: string[]) =>
  ok(
    dir,
    "roll",
    ...gm,
    "--check",
    "daze",
    "--who",
    "hollis",
    "--target",
    target,
    "--reason",
    "trap",
  );

describe("P3-1: a told end and the truth's own end print one line", () => {
  it("Tamsin sees her daze end and Wren was told its time: the party hears of it once", async () => {
    const dir = await dazing();
    await ok(dir, "move", "wren", "--to", "square");
    await daze(dir, "tamsin");
    await ok(dir, "learn", "wren", "told", "--condition", "tamsin:dazed");
    const t = await text(dir, "time", "advance", "15m");
    expect(t.match(/Tamsin is no longer dazed/g)).toHaveLength(1);
    const h = await text(dir, "history", "-n", "1");
    expect(h.match(/Tamsin is no longer dazed/g)).toHaveLength(1);
    // each character alone still hears of it once, as before
    for (const who of ["wren", "tamsin"]) {
      const mine = await text(dir, "history", "-n", "1", "--as", who);
      expect(mine.match(/Tamsin is no longer dazed/g), who).toHaveLength(1);
    }
    await ok(dir, "undo");
    const j = await ok(dir, "time", "advance", "15m");
    expect(
      (j.data.ended as { condition: string }[]).filter(
        (e) => e.condition === "dazed",
      ),
    ).toHaveLength(1);
  });
});

describe("P3-3: a party --cancel of a GM-only id refuses as an unknown id does", () => {
  const cancel = async (dir: string, id: string) => {
    const r = await bardoIn(dir, "time", "schedule", "--cancel", id, "--json");
    const t = await bardoIn(dir, "time", "schedule", "--cancel", id);
    return [r.code, r.stdout, t.code, t.stdout + t.stderr]
      .map((x) => String(x).replaceAll(id, "<id>"))
      .join("\n");
  };
  it("g1 that exists reads as g2 that does not, and --gm cancels it", async () => {
    const dir = example();
    await ok(
      dir,
      "time",
      "schedule",
      "Smugglers raid the cellar",
      "--in",
      "3h",
      "--gm",
    );
    const exists = await cancel(dir, "g1");
    expect(exists).toBe(await cancel(dir, "g2"));
    expect(exists).toContain("UNKNOWN_CONSEQUENCE");
    expect(exists).toBe(await cancel(dir, "c7"));
    expect(await text(dir, "time", "schedule", "--list", "--gm")).toContain(
      "Smugglers raid the cellar",
    );
    const done = await ok(dir, "time", "schedule", "--cancel", "g1", "--gm");
    expect(done.data).toMatchObject({ cancelled: "g1", gm: true });
  });
  it("an old campaign's GM-only c id is refused alike without --gm", async () => {
    const dir = example();
    await ok(dir, "time", "schedule", "Old hidden", "--in", "3d");
    const file = join(dir, ".bardo/state.json");
    const st = JSON.parse(readFileSync(file, "utf8"));
    st.schedule.pending[0].gm = true;
    writeFileSync(file, `${JSON.stringify(st, null, 2)}\n`);
    expect(await cancel(dir, "c1")).toBe(await cancel(dir, "c2"));
    await ok(dir, "time", "schedule", "--cancel", "c1", "--gm");
  });
});

describe("P3-2: the learner's views show the time learn --condition told them", () => {
  const wrenLine = async (dir: string, ...view: string[]) =>
    (await text(dir, "scene", ...view))
      .split("\n")
      .find((l) => l.startsWith("Here: Wren [wren]")) ?? "";
  it("a --gm daze told to Tamsin shows its time left to her and the party, as a daze they saw does", async () => {
    const dir = await dazing();
    await daze(dir, "wren", "--gm");
    await ok(dir, "learn", "tamsin", "felt dizzy", "--condition", "wren:dazed");
    expect(await wrenLine(dir, "--as", "tamsin")).toContain("dazed (10m left)");
    expect(await wrenLine(dir)).toContain("dazed (10m left)");
    // Wren was told nothing, and saw nothing of a --gm change
    expect(await wrenLine(dir, "--as", "wren")).not.toContain("dazed");
    await ok(dir, "time", "advance", "4m");
    expect(await wrenLine(dir, "--as", "tamsin")).toContain("dazed (6m left)");
    const j = await ok(dir, "scene", "--as", "tamsin");
    expect(JSON.stringify(j.data)).toContain(
      '"timeLeft":[{"condition":"dazed","left":"6m"}]',
    );
    // as a daze seen shows it
    await daze(dir, "tamsin");
    expect(
      (await text(dir, "scene", "--as", "wren"))
        .split("\n")
        .find((l) => l.startsWith("Here: Tamsin [tamsin]")),
    ).toContain("dazed (10m left)");
  });
  it("a public daze told to one who was away shows its time left when they meet, which a meeting alone does not", async () => {
    const run = async (told: boolean) => {
      const dir = await dazing();
      await ok(dir, "move", "tamsin", "--to", "square");
      await daze(dir, "wren");
      if (told)
        await ok(
          dir,
          "learn",
          "tamsin",
          "heard of it",
          "--condition",
          "wren:dazed",
        );
      await ok(dir, "move", "wren", "--to", "square");
      return wrenLine(dir, "--as", "tamsin");
    };
    expect(await run(true)).toContain("[dazed (6m left)]");
    expect(await run(false)).toContain("[dazed]");
  });
});

describe("the guide says what this round changed", () => {
  it("names the told limits, the time left the learner sees, and --cancel --gm", async () => {
    const guide = await text(example(), "guide", "--all");
    expect(guide).toContain(
      "how long it has left, which their views then show.",
    );
    expect(guide).toContain(
      "At most 32 characters can hold one told time, and at most 64 told times are kept at once: past that, learn refuses and changes nothing (`TOO_LARGE`).",
    );
    expect(guide).toContain(
      "cancelling a GM-only one takes `--cancel <id> --gm` (its reply is the GM view), and without `--gm` it is refused as an unknown id is (`UNKNOWN_CONSEQUENCE`).",
    );
  });
});
