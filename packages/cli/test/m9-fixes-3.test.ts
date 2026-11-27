// Review m9-fixes-2: a player view's output depends only on what the view believes, never on the
// truth. Each test here pins one finding of that review; the differential property in
// noninterference/play.ts (played by the noninterference-*.test.ts files) proves the rule as a whole.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

// the dice are a fixed sequence, set anew before each command the twins compare
const dice = vi.hoisted(() => ({ n: 1 }));
vi.mock("node:crypto", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:crypto")>();
  return {
    ...real,
    randomInt: (max: number) => {
      dice.n = (dice.n * 48271) % 2147483647;
      return dice.n % max;
    },
  };
});
beforeEach(() => {
  dice.n = 1;
});

const made: string[] = [];
const fresh = () => {
  const d = copyExample();
  made.push(join(d, ".."));
  return d;
};
afterAll(() => {
  for (const d of made) cleanup(d);
});
const read = (dir: string, f: string) => readFileSync(join(dir, f), "utf8");
const ok = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r;
};
/** An approved rule that always hits whoever rolls it with pow 20 (wren, hollis, tamsin). */
const rule = async (dir: string, id: string, ...effects: string[]) => {
  for (const [who, folder] of [
    ["wren", "characters"],
    ["tamsin", "characters"],
    ["hollis", "npcs"],
  ] as const)
    if (!read(dir, `${folder}/${who}.md`).includes("pow:"))
      await ok(dir, "set", who, "pow=20", "--gm");
  await ok(
    dir,
    "rules",
    "add",
    id,
    "--roll",
    "1d6+POW",
    "--band",
    "21+:hit",
    "--band=-20:miss",
    ...effects.flatMap((e) => ["--effect", e]),
  );
  await ok(dir, "rules", "approve", id);
};
const sceneLine = async (dir: string, who: string, ...as: string[]) =>
  (await ok(dir, "scene", ...as)).stdout
    .split("\n")
    .find((l) => l.startsWith(`Here: ${who} [`)) ?? "";

describe("where someone stands is where their routine has them (P2-5)", () => {
  /** Vask, at home at the old mill, spends 01:00 to 03:00 at the inn, where the party is. */
  const withVaskAtInn = async () => {
    const dir = fresh();
    await ok(
      dir,
      "add",
      "npc",
      "Vask",
      "--at",
      "old-mill",
      "--text",
      "A thin man",
    );
    await ok(
      dir,
      "world",
      "routine",
      "vask",
      "--home",
      "old-mill",
      "--slot",
      "01:00-03:00 lantern-inn",
    );
    await ok(dir, "time", "advance", "70m");
    expect(await sceneLine(dir, "Vask")).toContain("A thin man");
    return dir;
  };

  it("set: the party at the inn sees a change to Vask there by routine (main's set was wrong)", async () => {
    const dir = await withVaskAtInn();
    const r = await ok(dir, "set", "vask", "mood=angry");
    expect(r.stdout).not.toContain("no party member saw it");
    expect(r.stdout).toMatch(/Seen by: .*Wren/);
    expect((await ok(dir, "history", "-n", "1")).stdout).toContain("mood");
  });

  it("a check reaches Vask where his routine has him, and the party sees what it did", async () => {
    const dir = await withVaskAtInn();
    await rule(dir, "poison", "hit: target gains poisoned");
    const r = await ok(
      dir,
      "roll",
      "--check",
      "poison",
      "--who",
      "wren",
      "--target",
      "vask",
      "--reason",
      "r1",
    );
    expect(r.stdout).toContain("Vask is now poisoned");
    expect(await sceneLine(dir, "Vask")).toContain("[poisoned]");
  });

  it("a condition put on Vask in front of the party shows to them, and its end too", async () => {
    const dir = await withVaskAtInn();
    const r = await ok(
      dir,
      "condition",
      "vask",
      "add",
      "cursed",
      "--for",
      "10m",
    );
    expect(r.stdout).toContain("Vask is now cursed for 10m");
    expect(await sceneLine(dir, "Vask")).toContain("[cursed");
    const t = await ok(dir, "time", "advance", "15m");
    expect(t.stdout).toContain("Vask is no longer cursed");
  });

  it("undo of a change to Vask names his file to the party he stands beside", async () => {
    const dir = await withVaskAtInn();
    await ok(dir, "condition", "vask", "add", "cursed");
    expect((await ok(dir, "undo")).stdout).toContain("Restored: Vask.");
  });

  it("Hollis away by routine is not seen at the inn: neither a condition nor its end", async () => {
    const dir = fresh();
    await ok(
      dir,
      "world",
      "routine",
      "hollis",
      "--home",
      "lantern-inn",
      "--slot",
      "01:00-03:00 square",
    );
    await ok(dir, "time", "advance", "70m");
    expect(await sceneLine(dir, "Hollis")).toBe("");
    const r = await ok(
      dir,
      "condition",
      "hollis",
      "add",
      "drunk",
      "--for",
      "20m",
    );
    expect(r.stdout).toMatch(/no party member saw it/i);
    await ok(dir, "time", "advance", "30m");
    const h = (await ok(dir, "history", "-n", "5")).stdout;
    expect(h).not.toContain("drunk");
    await rule(dir, "poison", "hit: target gains poisoned");
    const refused = await bardoIn(
      dir,
      "roll",
      "--check",
      "poison",
      "--who",
      "wren",
      "--target",
      "hollis",
      "--reason",
      "r1",
    );
    expect(refused.stdout + refused.stderr).toContain("NOT_TOGETHER");
    expect(read(dir, "npcs/hollis.md")).toContain("at: lantern-inn");
  });
});

/** What must differ between two runs that differ only by hidden events: revision and event numbers, and when. */
const norm = (s: string) =>
  s
    .replace(/"revision":\d+/g, '"revision":#')
    .replace(/"(seq|undid)":\d+/g, '"$1":#')
    .replace(/\b(ev|r)-\d+(-\d+)?/g, "$1-#")
    .replace(/\bevent \d+/g, "event #")
    .replace(/^\d+ /gm, "# ")
    .replace(/"ts":"[^"]*"/g, '"ts":"#"');

/** Every player view, in text and --json. */
const partyViews = async (dir: string) => {
  const out: string[] = [];
  for (const args of [
    ["scene"],
    ["scene", "--as", "wren"],
    ["scene", "--as", "tamsin"],
    ["history", "-n", "100"],
    ["history", "-n", "100", "--as", "wren"],
    ["history", "-n", "100", "--as", "tamsin"],
  ])
    for (const json of [[], ["--json"]]) {
      const r = await bardoIn(dir, ...args, ...json);
      out.push(`$ ${args.join(" ")} ${json.join("")}\n${r.stdout}${r.stderr}`);
    }
  return norm(out.join("\n"));
};

/**
 * Two campaigns alike but for `hidden`, the --gm commands run in the second only, after `before`
 * in both: then `after` in both must read alike in every player view, and in its own output.
 */
const twins = async (
  rules: readonly (readonly [string, ...string[]])[],
  before: readonly string[][],
  hidden: readonly string[][],
  after: readonly string[][],
) => {
  const [a, b] = [fresh(), fresh()];
  for (const dir of [a, b]) {
    for (const [id, ...effects] of rules) await rule(dir, id, ...effects);
    for (const c of before) await ok(dir, ...c);
  }
  for (const c of hidden) await ok(b, ...c);
  expect(await partyViews(b)).toBe(await partyViews(a));
  for (const [i, c] of after.entries()) {
    dice.n = 1000 + i;
    const ra = await bardoIn(a, ...c);
    dice.n = 1000 + i;
    const rb = await bardoIn(b, ...c);
    expect(norm(rb.stdout + rb.stderr), c.join(" ")).toBe(
      norm(ra.stdout + ra.stderr),
    );
    expect(await partyViews(b), c.join(" ")).toBe(await partyViews(a));
  }
  return { a, b };
};
const gmRoll = (check: string, who: string, target?: string) => [
  "roll",
  "--gm",
  "--check",
  check,
  "--who",
  who,
  ...(target ? ["--target", target] : []),
  "--reason",
  "hidden",
];
const RULES = [
  ["curse", "hit: target gains cursed"],
  ["heal", "hit: target loses cursed"],
  ["poison", "hit: target gains poisoned for 1h"],
  ["nothing", "hit: target mark +0"],
  ["daze", "hit: target gains dazed for 10m"],
] as const;

describe("a condition change in front of the party reads the same whatever the truth was (P2-1, P2-2)", () => {
  const undoAfter = (cmd: string[]) => [
    cmd,
    ["undo"],
    [...cmd, "--json"],
    ["undo", "--json"],
  ];
  it("a teaching add, and its undo, read as a real add", async () => {
    const { a, b } = await twins(
      RULES,
      [["counter", "hollis", "mark", "=1"]],
      [gmRoll("curse", "wren", "hollis")],
      [
        ["condition", "hollis", "add", "cursed"],
        ["undo"],
        ["condition", "hollis", "add", "cursed", "--json"],
        ["undo", "--json"],
      ],
    );
    expect(read(a, "npcs/hollis.md")).not.toContain("cursed");
    expect(read(b, "npcs/hollis.md")).toContain("cursed");
  });
  it("a teaching remove, and its undo, read as a real remove", async () => {
    await twins(
      RULES,
      [["condition", "hollis", "add", "cursed"]],
      [gmRoll("heal", "wren", "hollis")],
      undoAfter(["condition", "hollis", "remove", "cursed"]),
    );
  });
  it("a check that adds what a --gm check added, and its undo, read as a real one", async () => {
    await twins(
      RULES,
      [],
      [gmRoll("curse", "wren", "hollis")],
      undoAfter([
        "roll",
        "--check",
        "curse",
        "--who",
        "wren",
        "--target",
        "hollis",
        "--reason",
        "seen",
      ]),
    );
  });
  it("a --for add after a --gm add reads as a real one", async () => {
    await twins(
      RULES,
      [],
      [gmRoll("curse", "wren", "hollis")],
      undoAfter(["condition", "hollis", "add", "cursed", "--for", "1h"]),
    );
  });
  it("an add the party believes done already, which a --gm change undid, reads as no news either way", async () => {
    await twins(
      RULES,
      [["condition", "hollis", "add", "cursed"]],
      [gmRoll("heal", "wren", "hollis")],
      undoAfter(["condition", "hollis", "add", "cursed"]),
    );
  });
  it("a remove the party believes done already, which a --gm change undid, reads as no news either way", async () => {
    await twins(
      RULES,
      [],
      [gmRoll("curse", "wren", "hollis")],
      undoAfter(["condition", "hollis", "remove", "cursed"]),
    );
  });
});

describe("the end of what a --gm change did is the GM's alone (found by the differential test)", () => {
  it("undo of time passing names no file a --gm condition's end wrote", async () => {
    await twins(
      RULES,
      [],
      [gmRoll("daze", "hollis", "wren")],
      [
        ["time", "advance", "15m"],
        ["undo"],
        ["time", "advance", "15m"],
        ["undo", "--json"],
      ],
    );
  });
});

describe("meetings are symmetric, and show no --gm change (P2-3, P2-4)", () => {
  it("someone who comes back to the party after their condition ended unseen shows without it", async () => {
    const dir = fresh();
    await ok(dir, "condition", "hollis", "add", "poisoned", "--for", "1h");
    await ok(dir, "move", "hollis", "--to", "square");
    await ok(dir, "time", "advance", "2h");
    expect(await sceneLine(dir, "Hollis")).toBe("");
    await ok(dir, "move", "hollis", "--to", "lantern-inn");
    expect(await sceneLine(dir, "Hollis")).not.toContain("poisoned");
    await ok(dir, "time", "advance", "3d");
    expect(await sceneLine(dir, "Hollis")).not.toContain("poisoned");
    // undo of the advance, then of the walk-in: the stale belief is back
    await ok(dir, "undo");
    await ok(dir, "undo");
    expect(
      (await ok(dir, "condition", "hollis", "add", "tired")).stdout,
    ).toContain("Conditions as the party knows them: poisoned.");
  });
  it("an NPC whose routine brings them home on time advance shows as they are", async () => {
    const dir = fresh();
    await ok(
      dir,
      "world",
      "routine",
      "hollis",
      "--home",
      "lantern-inn",
      "--slot",
      "01:00-03:00 square",
    );
    await ok(dir, "condition", "hollis", "add", "poisoned", "--for", "90m");
    await ok(dir, "time", "advance", "70m");
    expect(await sceneLine(dir, "Hollis")).toBe("");
    // it ended away from them; they see him come home without it
    await ok(dir, "time", "advance", "2h");
    expect(await sceneLine(dir, "Hollis")).not.toContain("poisoned");
    expect(await sceneLine(dir, "Hollis", "--as", "tamsin")).not.toContain(
      "poisoned",
    );
    await ok(dir, "undo");
    expect(
      (await ok(dir, "condition", "hollis", "add", "tired")).stdout,
    ).toContain("Conditions as the party knows them: poisoned.");
  });
  it("one added unseen shows when its holder walks in", async () => {
    const dir = fresh();
    await ok(
      dir,
      "add",
      "npc",
      "Vask",
      "--at",
      "old-mill",
      "--text",
      "A thin man",
    );
    await ok(dir, "condition", "vask", "add", "cursed");
    await ok(
      dir,
      "move",
      "vask",
      "--to",
      "lantern-inn",
      "--force",
      "--reason",
      "x",
    );
    expect(await sceneLine(dir, "Vask")).toContain("[cursed]");
    await ok(dir, "undo");
    await ok(dir, "travel", "wren", "--to", "old-mill");
    expect(await sceneLine(dir, "Vask", "--as", "wren")).toContain("[cursed]");
  });
  it("a round trip after a --gm curse beside the party shows no curse", async () => {
    await twins(
      RULES,
      [],
      [gmRoll("curse", "wren", "hollis")],
      [
        ["travel", "wren", "tamsin", "--to", "square"],
        ["travel", "wren", "tamsin", "--to", "lantern-inn"],
      ],
    );
  });
  it("a party member's round trip shows no --gm curse of another, in any view", async () => {
    const { b } = await twins(
      RULES,
      [],
      [gmRoll("curse", "hollis", "wren")],
      [
        ["move", "tamsin", "--to", "square"],
        ["move", "tamsin", "--to", "lantern-inn"],
      ],
    );
    expect(await sceneLine(b, "Wren")).not.toContain("cursed");
    expect(read(b, "characters/wren.md")).toContain("cursed");
  });
  it("one party member walking in on another shows a condition the first did not see come", async () => {
    const dir = fresh();
    await ok(dir, "move", "tamsin", "--to", "square");
    await ok(dir, "condition", "wren", "add", "cursed");
    expect(await sceneLine(dir, "Wren", "--as", "tamsin")).toBe("");
    await ok(dir, "move", "tamsin", "--to", "lantern-inn");
    expect(await sceneLine(dir, "Wren", "--as", "tamsin")).toContain(
      "[cursed]",
    );
  });
});

describe("teaching a timed condition keeps its timer (P3)", () => {
  it("a --gm poison taught by condition add without --for still ends on time in the truth alone", async () => {
    const dir = fresh();
    await rule(dir, ...RULES[2]);
    await ok(dir, ...gmRoll("poison", "wren", "hollis"));
    const r = await ok(dir, "condition", "hollis", "add", "poisoned");
    expect(r.stdout).toContain("Hollis is now poisoned.");
    expect((await ok(dir, "scene", "--gm")).stdout).toMatch(
      /Hollis.*poisoned \(1h left\)/,
    );
    await ok(dir, "time", "advance", "2h");
    // the truth's timer ended it; the party's views, which never had that timer, keep it
    // (review m9-fixes-3 P2-1: the guide says to reveal it with --for the time it has left)
    const gm = await sceneLine(dir, "Hollis", "--gm");
    expect(gm).not.toContain("[poisoned");
    expect(gm).toContain("(the party sees: poisoned until removed)");
    expect(await sceneLine(dir, "Hollis")).toContain("[poisoned]");
  });
  it("adding again without --for keeps the end a witnessed one set", async () => {
    const dir = fresh();
    await ok(dir, "condition", "hollis", "add", "poisoned", "--for", "1h");
    await ok(dir, "condition", "hollis", "add", "poisoned");
    expect(await sceneLine(dir, "Hollis")).toContain("1h left");
    const t = await ok(dir, "time", "advance", "2h");
    expect(t.stdout).toContain("Hollis is no longer poisoned");
  });
});

describe("the P3s of review m9-fixes-2", () => {
  it("REROLL after putting back another check's change says so; after the first's, as before", async () => {
    const dir = fresh();
    await rule(dir, "sethp", "hit: target hp =3");
    const listen = ["roll", "1d20", "--who", "wren", "--reason", "listen"];
    await ok(dir, ...listen);
    const seth = [
      "roll",
      "--check",
      "sethp",
      "--who",
      "wren",
      // a party character's counter, which the party's view shows (an NPC's is the GM's)
      "--target",
      "tamsin",
      "--reason",
      "set",
    ];
    await ok(dir, ...seth);
    await ok(dir, "counter", "tamsin", "hp", "=10");
    const again = await ok(dir, ...listen);
    expect(again.stdout + again.stderr).toContain(
      "after only putting back what another check did",
    );
    expect(again.stdout + again.stderr).not.toContain(
      "what the first roll did",
    );
    expect((await ok(dir, "history")).stdout).toContain(
      "after only putting back what another check did",
    );
    const dir2 = fresh();
    await rule(dir2, "sethp", "hit: target hp =3");
    await ok(dir2, ...seth);
    await ok(dir2, "counter", "tamsin", "hp", "=10");
    const re = await ok(dir2, ...seth);
    expect(re.stdout + re.stderr).toContain(
      "after only putting back what the first roll did",
    );
  });
  it("gmView is a list in counter --json, as in roll --json", async () => {
    const dir = fresh();
    const r = await ok(dir, "counter", "hollis", "hp", "-1", "--json");
    expect(r.json?.data).toMatchObject({
      gmView: ["bardo scene --gm --as hollis"],
    });
  });
  it("learn --condition with the same sentence again keeps one claim", async () => {
    const dir = fresh();
    await ok(dir, "condition", "hollis", "add", "cursed");
    await ok(dir, "travel", "wren", "tamsin", "--to", "square");
    await ok(dir, "condition", "hollis", "remove", "cursed");
    const pale = ["learn", "wren", "Hollis looks pale", "--condition"];
    await ok(dir, ...pale, "hollis:cursed");
    await ok(dir, "condition", "hollis", "add", "cursed");
    const r = await ok(dir, ...pale, "hollis:cursed");
    expect(r.stdout).toContain("wren learned");
    const k = read(dir, "knowledge/wren.md");
    expect(k.split("Hollis looks pale").length - 1).toBe(1);
    expect(
      (await ok(dir, "condition", "hollis", "add", "tired")).stdout,
    ).toContain("Conditions as the party knows them: cursed.");
  });
});
