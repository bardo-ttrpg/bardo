// Review m9-fixes P2-A, P2-B and the P3s. A party's stale belief about a condition can be put
// right: by `condition` in front of them (worded as they see it, never "still"), by
// `learn --condition`, and by arriving where the holder is. A defeat put back by hand, then the
// same check again, is a re-roll.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MODULE_IDS } from "@bardo/core";
import { afterAll, describe, expect, it } from "vitest";
import { guideAll } from "../src/templates/guide.ts";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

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
      out.push(r.stdout + r.stderr);
    }
  return out.join("\n");
};
const lastLine = async (dir: string, ...as: string[]) =>
  (await ok(dir, "history", "-n", "1", ...as)).stdout.trim().split("\n").at(-1);
/** An approved rule that always hits: wren and hollis have pow 20. */
const rule = async (dir: string, id: string, ...effects: string[]) => {
  for (const who of ["wren", "hollis"])
    if (
      !read(
        dir,
        `${who === "wren" ? "characters" : "npcs"}/${who}.md`,
      ).includes("pow:")
    )
      await ok(dir, "set", who, "pow=20");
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
const gmTrap = (dir: string) =>
  ok(
    dir,
    "roll",
    "--gm",
    "--check",
    "trap",
    "--who",
    "hollis",
    "--target",
    "wren",
    "--reason",
    "hidden trap",
  );
const sceneLine = async (dir: string, who: string, ...as: string[]) =>
  (await ok(dir, "scene", ...as)).stdout
    .split("\n")
    .find((l) => l.startsWith(`Here: ${who} [`)) ?? "";

describe("a condition the party believes wrongly can be put right (P2-A)", () => {
  it("condition in front of the party teaches what a --gm check did, worded as they see it", async () => {
    const dir = fresh();
    await rule(dir, "trap", "hit: target gains cursed");
    await gmTrap(dir);
    expect(await sceneLine(dir, "Wren")).not.toContain("cursed");
    const r = await ok(dir, "condition", "wren", "add", "cursed");
    expect(r.stdout).toContain("Wren is now cursed.");
    expect(r.stdout).not.toMatch(/still|already|Nothing changed/);
    expect(await sceneLine(dir, "Wren")).toContain("[cursed]");
    expect((await ok(dir, "scene", "--as", "wren")).stdout).toContain(
      "Conditions: cursed",
    );
    for (const as of [[], ["--as", "tamsin"], ["--gm"]])
      expect(await lastLine(dir, ...as)).toMatch(
        /condition: Wren is (now )?cursed$/,
      );
    expect(await lastLine(dir)).toContain("Wren is now cursed");
    // the file did not change: the truth was cursed already
    expect(read(dir, "characters/wren.md")).toContain("- cursed");
  });
  it("a remove teaches the end of a condition a --gm check took away", async () => {
    const dir = fresh();
    await rule(dir, "heal", "hit: target loses cursed");
    await ok(dir, "condition", "hollis", "add", "cursed");
    await ok(
      dir,
      "roll",
      "--gm",
      "--check",
      "heal",
      "--who",
      "wren",
      "--target",
      "hollis",
      "--reason",
      "quiet cure",
    );
    expect(await sceneLine(dir, "Hollis")).toContain("[cursed]");
    const r = await ok(dir, "condition", "hollis", "remove", "cursed");
    expect(r.stdout).toContain("Hollis is no longer cursed.");
    expect(await sceneLine(dir, "Hollis")).not.toContain("cursed");
    expect(await lastLine(dir)).toContain("Hollis is no longer cursed");
  });
  it("a re-add with --for after a --gm one never says still", async () => {
    const dir = fresh();
    await rule(dir, "trap", "hit: target gains cursed");
    await gmTrap(dir);
    const r = await ok(
      dir,
      "condition",
      "wren",
      "add",
      "cursed",
      "--for",
      "1h",
    );
    expect(r.stdout).toContain("Wren is now cursed for 1h.");
    const views = await partyViews(dir);
    expect(views).not.toMatch(/still|already/);
    expect(await lastLine(dir)).toContain("Wren is now cursed (for 1h)");
    await ok(dir, "undo");
    expect(await lastLine(dir)).toContain(
      "Undid event 6: Wren is now cursed (for 1h)",
    );
    expect(await partyViews(dir)).not.toMatch(/still|already/);
  });
  it("a re-add the party saw before reads as what it is to them", async () => {
    const dir = fresh();
    await ok(dir, "condition", "hollis", "add", "cursed");
    const r = await ok(
      dir,
      "condition",
      "hollis",
      "add",
      "cursed",
      "--for",
      "1h",
    );
    expect(r.stdout).toContain("Hollis is cursed for 1h.");
    expect(await lastLine(dir)).toMatch(
      /condition: Hollis is cursed \(for 1h\)$/,
    );
    expect(await partyViews(dir)).not.toMatch(/still|already/);
  });
  it("where the truth and everyone's beliefs match, it is still an event, worded as they see it (review m9-fixes-2 P2-2)", async () => {
    const dir = fresh();
    await ok(dir, "condition", "hollis", "add", "cursed");
    const n = read(dir, ".bardo/events.jsonl").trim().split("\n").length;
    const r = await ok(dir, "condition", "hollis", "add", "cursed");
    expect(r.stdout).toContain("Hollis is cursed. Conditions: cursed.");
    const r2 = await ok(dir, "condition", "hollis", "remove", "prone");
    expect(r2.stdout).toContain("Hollis is not prone.");
    expect(read(dir, ".bardo/events.jsonl").trim().split("\n")).toHaveLength(
      n + 2,
    );
  });
  it("away from the party, a change and no change read alike and tell nothing", async () => {
    const dir = fresh();
    await ok(dir, "move", "hollis", "--to", "square");
    await ok(dir, "condition", "hollis", "add", "poisoned");
    const again = await ok(dir, "condition", "hollis", "add", "poisoned");
    const fresh2 = await ok(dir, "condition", "hollis", "add", "tired");
    for (const r of [again, fresh2]) {
      expect(r.stdout).not.toMatch(/still|already|Nothing changed/);
      expect(r.stdout).toMatch(/no party member saw it/i);
    }
    expect(again.stdout.replace("poisoned", "X")).toBe(
      fresh2.stdout.replace("tired", "X"),
    );
    const j1 = await ok(
      dir,
      "condition",
      "hollis",
      "remove",
      "prone",
      "--json",
    );
    expect(JSON.stringify(j1.json?.data)).not.toContain("poisoned");
    // the party did not see it (docs/perception.md, "Replies": the unseen reply)
    expect(j1.json?.data).toMatchObject({ seen: false });
  });
});

describe("the party sees a holder's conditions when it arrives (P2-A)", () => {
  it("arriving where a condition was added unseen shows it", async () => {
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
    const r = await ok(dir, "condition", "vask", "add", "poisoned");
    expect(r.stdout).toMatch(/no party member saw it/i);
    await ok(dir, "travel", "wren", "tamsin", "--to", "old-mill");
    expect(await sceneLine(dir, "Vask")).toContain("[poisoned]");
    expect(await sceneLine(dir, "Vask", "--as", "tamsin")).toContain(
      "[poisoned]",
    );
    // they know it now: worded as no news
    expect(
      (await ok(dir, "condition", "vask", "add", "poisoned")).stdout,
    ).toContain("Vask is poisoned.");
  });
  it("a timed condition that ended while the party was away does not show for good (the review's Hollis [cursed])", async () => {
    const dir = fresh();
    await ok(dir, "condition", "hollis", "add", "cursed", "--for", "10m");
    expect(await sceneLine(dir, "Hollis")).toContain("cursed");
    await ok(dir, "travel", "wren", "tamsin", "--to", "old-mill");
    await ok(dir, "travel", "wren", "tamsin", "--to", "lantern-inn");
    expect(await sceneLine(dir, "Hollis")).not.toContain("cursed");
    expect(await sceneLine(dir, "Hollis", "--as", "wren")).not.toContain(
      "cursed",
    );
    // the ending itself, away from them, is still no line of theirs
    expect((await ok(dir, "history", "-n", "50")).stdout).not.toContain(
      "no longer cursed",
    );
    // undoing the arrival gives back what they believed before it
    await ok(dir, "undo");
    expect(
      (await ok(dir, "condition", "hollis", "add", "tired")).stdout,
    ).toContain("Conditions as the party knows them: cursed.");
  });
  it("a --gm condition of a fellow traveller stays hidden: they arrive together", async () => {
    const dir = fresh();
    await rule(dir, "trap", "hit: target gains cursed");
    await gmTrap(dir);
    await ok(dir, "travel", "wren", "tamsin", "--to", "square");
    expect(await partyViews(dir)).not.toMatch(/\[cursed\]|Conditions: cursed/);
  });
  it("someone who walks in where the party is shows them their conditions (review m9-fixes-2 P2-3)", async () => {
    const dir = fresh();
    await ok(dir, "move", "hollis", "--to", "square");
    await ok(dir, "condition", "hollis", "add", "poisoned");
    expect(await partyViews(dir)).not.toContain("poisoned");
    await ok(dir, "move", "hollis", "--to", "lantern-inn");
    expect(await sceneLine(dir, "Hollis")).toContain("[poisoned]");
    expect(await sceneLine(dir, "Hollis", "--as", "tamsin")).toContain(
      "[poisoned]",
    );
  });
  it("arriving shows no time left: the party sees the condition, not how long it lasts", async () => {
    const dir = fresh();
    await ok(dir, "move", "hollis", "--to", "square");
    await ok(dir, "condition", "hollis", "add", "poisoned", "--for", "2h");
    await ok(dir, "move", "wren", "tamsin", "--to", "square");
    const line = await sceneLine(dir, "Hollis");
    expect(line).toContain("[poisoned]");
    expect(line).not.toContain("left");
  });
});

describe("learn --condition (P2-A)", () => {
  it("teaches one character the truth of a condition, and no one else", async () => {
    const dir = fresh();
    await rule(dir, "poison", "hit: target gains poisoned");
    await ok(
      dir,
      "roll",
      "--gm",
      "--check",
      "poison",
      "--who",
      "wren",
      "--target",
      "hollis",
      "--reason",
      "a hidden dart",
    );
    expect(await sceneLine(dir, "Hollis")).not.toContain("poisoned");
    const r = await ok(
      dir,
      "learn",
      "wren",
      "Hollis looks pale",
      "--condition",
      "hollis:poisoned",
    );
    expect(r.stdout).toContain("wren learned");
    expect(await sceneLine(dir, "Hollis", "--as", "wren")).toContain(
      "[poisoned]",
    );
    expect(await sceneLine(dir, "Hollis", "--as", "tamsin")).not.toContain(
      "poisoned",
    );
    expect(await sceneLine(dir, "Hollis")).toContain("[poisoned]");
  });
  it("teaches that a condition is gone", async () => {
    const dir = fresh();
    await rule(dir, "heal", "hit: target loses cursed");
    await ok(dir, "condition", "hollis", "add", "cursed");
    await ok(
      dir,
      "roll",
      "--gm",
      "--check",
      "heal",
      "--who",
      "wren",
      "--target",
      "hollis",
      "--reason",
      "a hidden cure",
    );
    expect(await sceneLine(dir, "Hollis")).toContain("[cursed]");
    await ok(
      dir,
      "learn",
      "tamsin",
      "Hollis shook off the curse",
      "--condition",
      "hollis:cursed",
    );
    expect(await sceneLine(dir, "Hollis")).not.toContain("cursed");
    expect(await sceneLine(dir, "Hollis", "--as", "tamsin")).not.toContain(
      "cursed",
    );
    expect(await sceneLine(dir, "Hollis", "--as", "wren")).toContain(
      "[cursed]",
    );
  });
  it("refuses a bad holder or condition, and another kind at once", async () => {
    const dir = fresh();
    const bad = async (code: string, ...args: string[]) => {
      const r = await bardoIn(dir, "learn", "wren", "x", ...args, "--json");
      expect(r.code).not.toBe(0);
      expect(r.json?.error, r.stdout).toMatchObject({ code });
    };
    await bad("UNKNOWN_ENTITY", "--condition", "nobody:cursed");
    await bad("USAGE", "--condition", "hollis");
    await bad("USAGE", "--condition", "hollis:Not A Name");
    await bad(
      "USAGE",
      "--condition",
      "hollis:cursed",
      "--secret",
      "hollis:mood",
    );
  });
});

describe("a check's condition lines never tell of a change the view did not see (P2-A)", () => {
  it("a witnessed check adding what a --gm one added reads as news to the party", async () => {
    const dir = fresh();
    await rule(dir, "trap", "hit: target gains cursed");
    await gmTrap(dir);
    const r = await ok(
      dir,
      "roll",
      "--check",
      "trap",
      "--who",
      "hollis",
      "--target",
      "wren",
      "--reason",
      "open trap",
    );
    expect(r.stdout).toContain("Wren is now cursed");
    const j = await ok(dir, "history", "-n", "1", "--json");
    expect(JSON.stringify(j.json)).not.toMatch(/still/);
    expect(await lastLine(dir)).toContain("Wren is now cursed");
    expect(await lastLine(dir, "--gm")).toContain("Wren is still cursed");
    // and what the party saw already reads as it is
    const again = await ok(
      dir,
      "roll",
      "--check",
      "trap",
      "--who",
      "hollis",
      "--target",
      "wren",
      "--reason",
      "second trap",
      "--json",
    );
    expect(JSON.stringify(again.json)).not.toMatch(/still/);
    expect(await lastLine(dir)).toMatch(/Wren is cursed \(second trap\)$/);
  });
});

describe("the guide says how to put a party's belief right (P2-A)", () => {
  const g = guideAll("X", MODULE_IDS);
  it("names the arrival rule, condition in front of them, and learn --condition", () => {
    // review m9-fixes-2: meetings are symmetric, and a condition change reads alike whatever the truth was
    expect(g).toMatch(
      /Whenever a party member and someone come to be in one place .* sees that one's conditions/,
    );
    expect(g).toMatch(/it is the same event whatever the truth was/);
    expect(g).toMatch(/No `--gm` change shows in any of these ways/);
    expect(g).toContain("--condition <id>:<name>");
  });
  it("names fight join among the reverts that do not part a re-roll (P2-B)", () => {
    expect(g).toMatch(
      /A `bardo fight join` that brings back someone a check took out is no new situation either/,
    );
  });
});

describe("a defeat put back by hand, then the same check, is a re-roll (P2-B)", () => {
  const swing = (dir: string, ...extra: string[]) =>
    ok(
      dir,
      "roll",
      "--check",
      "hit",
      "--who",
      "wren",
      "--target",
      "hollis",
      "--reason",
      "swing",
      "--json",
      ...extra,
    );
  const setup = async () => {
    const dir = fresh();
    await rule(dir, "hit", "hit: target hp -1d4");
    await ok(dir, "fight", "settings", "--defeat", "hp<=0");
    await ok(dir, "counter", "hollis", "hp", "=1");
    await ok(dir, "fight", "start", "wren", "hollis", "--order", "wren,hollis");
    const first = await swing(dir);
    expect(JSON.stringify(first.json)).toContain('"defeated":[{');
    return dir;
  };
  const flagged = async (dir: string) => {
    const again = await swing(dir);
    const codes = (again.json?.warnings ?? []) as {
      code: string;
      message: string;
    }[];
    const gm = (await ok(dir, "history", "--gm", "-n", "1")).stdout;
    const party = (await ok(dir, "history", "-n", "1")).stdout;
    return {
      reroll: codes.find((w) => w.code === "REROLL")?.message ?? null,
      gm: gm.includes("[REROLL of"),
      party: party.includes("[REROLL of"),
    };
  };
  it("with the fight join that brings them back", async () => {
    const dir = await setup();
    await ok(dir, "condition", "hollis", "remove", "defeated");
    await ok(dir, "counter", "hollis", "hp", "=1");
    await ok(dir, "fight", "join", "hollis");
    const f = await flagged(dir);
    expect(f.reroll).toMatch(
      /repeats r-\d+ after only putting back what the first roll did/,
    );
    expect(f.gm).toBe(true);
    expect(f.party).toBe(true);
    const check = await bardoIn(dir, "check", "--json");
    expect(JSON.stringify(check.json)).toContain(
      "after only putting back what the first roll did",
    );
  });
  it("without the join", async () => {
    const dir = await setup();
    await ok(dir, "condition", "hollis", "remove", "defeated");
    await ok(dir, "counter", "hollis", "hp", "=1");
    const f = await flagged(dir);
    expect(f.reroll).not.toBeNull();
    expect(f.gm && f.party).toBe(true);
  });
  it("a newcomer's join, or a change that puts nothing back, still parts the rolls", async () => {
    const dir = await setup();
    await ok(dir, "fight", "join", "hooded-pilgrim");
    expect((await flagged(dir)).reroll).toBeNull();
    const d2 = await setup();
    await ok(d2, "condition", "hollis", "remove", "defeated");
    await ok(d2, "counter", "hollis", "hp", "=5");
    await ok(d2, "fight", "join", "hollis");
    // the GM saw Hollis's hp set to what the check never left; the party, to whom an NPC's
    // counters are the GM's, saw only the join that put back what the check did (review
    // m10-fixes-4 P2-1)
    const f2 = await flagged(d2);
    expect(f2.gm).toBe(false);
    expect(f2.party).toBe(true);
  });
  it("an ordinary re-roll with nothing in between says so", async () => {
    const dir = fresh();
    await rule(dir, "hit", "hit: target hp -1d4");
    await swing(dir);
    const again = await swing(dir);
    expect(JSON.stringify(again.json)).toContain(
      "with nothing happening in between",
    );
  });
});

describe("the GM agent is pointed at an NPC's counters, the same way whatever happened (P3)", () => {
  const LINE =
    "An NPC's or a thing's counters are the GM's: bardo scene --gm --as hollis shows them, and any at 0 or below, never to the player.";
  it("in the counter reply, one fixed line, and nothing that tells a 0", async () => {
    const dir = fresh();
    const small = await ok(dir, "counter", "hollis", "hp", "-1");
    const big = await ok(dir, "counter", "hollis", "hp", "-10");
    for (const r of [small, big]) expect(r.stdout).toContain(LINE);
    expect(big.stdout.replace("-10", "-1")).toBe(small.stdout);
    const j1 = await ok(dir, "counter", "hollis", "hp", "-1", "--json");
    // the party's reply shows nothing of the change, so nothing of a 0 either
    expect(j1.json?.data).toMatchObject({
      gmView: ["bardo scene --gm --as hollis"],
      seen: false,
    });
    expect(JSON.stringify(j1.json?.data)).not.toContain("atOrBelowZero");
    expect(JSON.stringify(j1.json?.warnings)).not.toContain("COUNTER_AT_ZERO");
    // a party character's counter has no such line
    const wren = await ok(dir, "counter", "wren", "hp", "-1");
    expect(wren.stdout).not.toContain("counters are the GM's");
  });
  it("in a check's output, for a hit and a miss alike; the GM view still warns COUNTER_AT_ZERO", async () => {
    const dir = fresh();
    await rule(dir, "hit", "hit: target hp -9");
    await ok(dir, "set", "wren", "pow=-20");
    const miss = await ok(
      dir,
      "roll",
      "--check",
      "hit",
      "--who",
      "wren",
      "--target",
      "hollis",
      "--reason",
      "a",
    );
    await ok(dir, "set", "wren", "pow=20");
    const hit = await ok(
      dir,
      "roll",
      "--check",
      "hit",
      "--who",
      "wren",
      "--target",
      "hollis",
      "--reason",
      "b",
    );
    for (const r of [miss, hit]) expect(r.stdout).toContain(LINE);
    expect(JSON.stringify(hit.json ?? "")).not.toContain("COUNTER_AT_ZERO");
    const hj = await ok(
      dir,
      "roll",
      "--check",
      "hit",
      "--who",
      "wren",
      "--target",
      "hollis",
      "--reason",
      "c",
      "--json",
    );
    expect(hj.json?.data).toMatchObject({
      gmView: ["bardo scene --gm --as hollis"],
    });
    const gm = await ok(
      dir,
      "roll",
      "--gm",
      "--check",
      "hit",
      "--who",
      "wren",
      "--target",
      "hollis",
      "--reason",
      "d",
      "--json",
    );
    expect(JSON.stringify(gm.json?.warnings)).toContain("COUNTER_AT_ZERO");
    // a check between party characters has none
    await ok(dir, "set", "tamsin", "pow=0");
    const onWren = await ok(
      dir,
      "roll",
      "--check",
      "hit",
      "--who",
      "tamsin",
      "--target",
      "wren",
      "--reason",
      "e",
    );
    expect(onWren.stdout).not.toContain("counters are the GM's");
  });
});

describe("a thing a party character carries shows its counters to the party (P3)", () => {
  it("as the character's own do", async () => {
    const dir = fresh();
    await ok(
      dir,
      "add",
      "thing",
      "Quiver",
      "--at",
      "wren",
      "--counter",
      "arrows=12",
    );
    const r = await ok(dir, "counter", "quiver", "arrows", "-1");
    expect(r.stdout).toContain("Quiver: arrows 12 -> 11");
    expect(r.stdout).not.toContain("counters are the GM's");
    expect((await ok(dir, "history", "-n", "1")).stdout).toContain(
      "Quiver: arrows 12 to 11",
    );
    // one lying at a place stays the GM's
    await ok(
      dir,
      "add",
      "thing",
      "Barrel",
      "--at",
      "lantern-inn",
      "--counter",
      "ale=30",
    );
    const b = await ok(dir, "counter", "barrel", "ale", "-1");
    expect(b.stdout).not.toContain("30");
    expect(b.stdout).toContain("counters are the GM's");
  });
});

describe("an NPC-on-NPC check the party stands beside shows in their history (P3)", () => {
  it("to those there, as scene and the tally have it; not to anyone away", async () => {
    const dir = fresh();
    for (const n of ["Vask", "Mira"])
      await ok(
        dir,
        "add",
        "npc",
        n,
        "--at",
        "old-mill",
        "--counter",
        "hp=9",
        "--fact",
        "pow=20",
      );
    await rule(dir, "hit", "hit: target hp -2", "hit: target gains poisoned");
    const far = await ok(
      dir,
      "roll",
      "--check",
      "hit",
      "--who",
      "vask",
      "--target",
      "mira",
      "--reason",
      "far away",
    );
    // the GM's pointer names neither side of a check the party did not see
    expect(far.stdout).not.toMatch(/--as (vask|mira)/);
    expect(far.stdout).not.toMatch(/mira/i);
    expect(far.stdout).toContain("bardo scene --gm --as <id> shows them");
    expect(await partyViews(dir)).not.toMatch(/far away|Mira/);
    await ok(dir, "travel", "wren", "tamsin", "--to", "old-mill");
    await ok(
      dir,
      "roll",
      "--check",
      "hit",
      "--who",
      "vask",
      "--target",
      "mira",
      "--reason",
      "right here",
    );
    for (const as of [[], ["--as", "wren"], ["--as", "tamsin"]]) {
      const h = (await ok(dir, "history", "-n", "50", ...as)).stdout;
      // the check, as those there saw it; its reason is the GM's note on two NPCs (review
      // m10-fixes-6: a witness line holds only what someone standing there perceives)
      expect(h).toContain("vask rolled hit (1d6+POW)");
      expect(h).not.toContain("right here");
      expect(h).toContain("Mira takes 2 hp");
      expect(h).not.toContain("far away");
      expect(h).not.toMatch(/hp 9|hp 7|to 7|to 5/);
    }
  });
});

describe("the guide on what the next seen change gives away (P3)", () => {
  it("says it, and how to avoid it", () => {
    const g = guideAll("X", MODULE_IDS);
    expect(g).toMatch(/the next change the party sees shows the true value/);
    expect(g).toMatch(/teach it first as something they notice/);
    expect(g).toMatch(/names that command, the same whatever it did/);
  });
});
