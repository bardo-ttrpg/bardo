// M14 review round 1. A player view's undo reply is what its sight of the undone event held: the
// rolls it showed, the files of whom it saw change (P1-1, P1-2, P2-1). The recap leak check knows
// a puzzle's solution (P2-2); a public encounter roll reads only what the party knows (P2-3).
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
const ok = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r;
};
const campaign = () => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  return dir;
};
/** The party's undo reply, without what differs between any two campaigns. */
const undone = async (dir: string) => {
  const out: string[] = [];
  for (const j of [[], ["--json"]])
    out.push(
      (await ok(dir, "undo", ...j)).stdout
        .replace(/"revision":\d+/g, "")
        .replace(/\b(ev|r)-\d+/g, "$1-#")
        .replace(/"(seq|undid)":\d+/g, '"$1":#')
        .replace(/event \d+/g, "event #"),
    );
  return out;
};

describe("a player view's undo reply is its own sight of the undone event", () => {
  it("P1-1: undoing time passing names no encounter check's dice, however many ran", async () => {
    const twin = async (gm: boolean) => {
      const dir = campaign();
      await ok(dir, "module", "on", "encounters");
      await ok(
        dir,
        "encounter",
        "add",
        "trail",
        "--name",
        "Trail",
        "--entry",
        "a fallen tree",
        "--entry",
        "a stranger",
        "--chance",
        "0",
      );
      await ok(dir, "set", "lantern-inn", "terrain=road", "--gm");
      if (gm)
        await ok(
          dir,
          "encounter",
          "add",
          "wolves",
          "--name",
          "Wolves",
          "--entry",
          "a wolf pack",
          "--entry",
          "an old wolf",
          "--terrain",
          "road",
          "--chance",
          "50",
          "--gm",
        );
      await ok(dir, "time", "advance", "8h");
      await ok(dir, "time", "advance", "8h");
      const a = await undone(dir);
      // and the redone advance's undo
      await ok(dir, "time", "advance", "8h");
      return [...a, ...(await undone(dir))];
    };
    const plain = await twin(false);
    const gm = await twin(true);
    expect(gm.join("\n")).not.toMatch(/Voided|"voided":\["/);
    expect(gm).toEqual(plain.map((v) => v));
  });

  it("P1-2: undoing an NPC's downtime names neither his file nor his dice, whatever they did", async () => {
    const twin = async (wits: number) => {
      const dir = campaign();
      await ok(dir, "module", "on", "downtime");
      writeFileSync(
        join(dir, "rules/study.md"),
        '---\nbardo: activity\nid: study\nname: "Study"\ncheck: notice\nevery: day\nresults:\n  - success: self skill +1d4\n---\n',
      );
      await ok(dir, "check", "--accept");
      await ok(dir, "rules", "approve", "notice");
      await ok(dir, "set", "hollis", `wits=${wits}`, "--gm");
      await ok(dir, "counter", "hollis", "skill", "=0");
      await ok(dir, "downtime", "hollis", "study", "--for", "1d");
      return undone(dir);
    };
    const high = await twin(20);
    const low = await twin(-20);
    expect(high.join("\n")).not.toMatch(/Hollis|Voided/);
    expect(high).toEqual(low);
  });

  it("P2-1: a public puzzle links to no secret quest, and its solve's undo names no quest file", async () => {
    const dir = campaign();
    await ok(dir, "module", "on", "puzzles");
    await ok(
      dir,
      "quest",
      "add",
      "Poison",
      "--kind",
      "secret",
      "--goal",
      "Hollis poisons the well",
      "--step",
      "Open the well",
    );
    const list = await ok(dir, "quest", "list", "--gm", "--json");
    const q = /"(q[1-9]\d*)"/.exec(JSON.stringify(list.json))?.[1] ?? "q1";
    const r = await bardoIn(
      dir,
      "puzzle",
      "add",
      "well",
      "The well's lock",
      "--solution",
      "rust",
      "--quest",
      q,
      "--step",
      "1",
      "--json",
    );
    expect((r.json?.error as { code?: string } | undefined)?.code).toBe(
      "USAGE",
    );
    // a public quest's step is the party's: its file is theirs to hear restored
    await ok(
      dir,
      "puzzle",
      "add",
      "bell",
      "The bell's lock",
      "--solution",
      "iron",
      "--quest",
      "q0",
      "--step",
      "1",
    );
    await ok(dir, "puzzle", "attempt", "bell", "iron");
    const u = await ok(dir, "undo");
    expect(u.stdout).toContain("story/quests.md");
  });
});

describe("P2-2: the recap leak check knows the puzzles", () => {
  it("refuses a recap that gives away an unsolved solution or a GM-only puzzle's text", async () => {
    const dir = campaign();
    await ok(dir, "module", "on", "puzzles");
    await ok(dir, "session", "start");
    await ok(
      dir,
      "puzzle",
      "add",
      "door",
      "The door asks a word.",
      "--solution",
      "quicksilver lantern|bellwether",
    );
    await ok(
      dir,
      "puzzle",
      "add",
      "vault",
      "The vault of the thornapple sisters.",
      "--solution",
      "nine",
      "--gm",
    );
    for (const recap of [
      "The door's answer is quicksilver lantern.",
      "They whispered bellwether at the door.",
      "Somewhere lies the vault of the thornapple sisters.",
    ]) {
      const r = await bardoIn(
        dir,
        "session",
        "end",
        "--recap",
        recap,
        "--json",
      );
      expect(
        (r.json?.error as { code?: string } | undefined)?.code,
        recap,
      ).toBe("RECAP_LEAK");
    }
    // a solved puzzle's answer is the party's
    await ok(dir, "puzzle", "attempt", "door", "bellwether");
    await ok(
      dir,
      "session",
      "end",
      "--recap",
      "They said bellwether and the door opened.",
    );
  });
});

describe("P2-3: a public encounter roll reads what the party knows of the place", () => {
  it("a terrain set with --gm decides no public roll and is in no refusal", async () => {
    const twin = async (secret: boolean) => {
      const dir = campaign();
      await ok(dir, "module", "on", "encounters");
      await ok(
        dir,
        "encounter",
        "add",
        "road",
        "--from",
        "starter:encounter-road",
      );
      await ok(
        dir,
        "encounter",
        "add",
        "woods",
        "--name",
        "Woods",
        "--entry",
        "an owl",
        "--entry",
        "a stag",
        "--terrain",
        "haunted-mire",
      );
      if (secret)
        await ok(dir, "set", "lantern-inn", "terrain=haunted-mire", "--gm");
      const r = await ok(dir, "encounter", "roll", "--json");
      return (r.json?.data as { tableId?: string } | undefined)?.tableId;
    };
    expect(await twin(true)).toBe(await twin(false));
    const dir = campaign();
    await ok(dir, "module", "on", "encounters");
    await ok(
      dir,
      "encounter",
      "add",
      "woods",
      "--name",
      "Woods",
      "--entry",
      "an owl",
      "--entry",
      "a stag",
      "--terrain",
      "forest",
    );
    await ok(dir, "set", "lantern-inn", "terrain=haunted-mire", "--gm");
    const refused = await bardoIn(dir, "encounter", "roll");
    expect(refused.stdout + refused.stderr).toContain("NO_ENCOUNTER_TABLE");
    expect(refused.stdout + refused.stderr).not.toMatch(
      /haunted|fitsSituation/,
    );
    // the GM's own roll reads the truth
    const gm = await bardoIn(dir, "encounter", "roll", "--gm");
    expect(gm.stdout + gm.stderr).toContain("haunted-mire");
  });
});
