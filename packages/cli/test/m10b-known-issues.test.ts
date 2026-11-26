// The secrecy items left open at the M10 merge (private known issues), each resolved under the
// sight model (docs/perception.md) and pinned here.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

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

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
const example = () => {
  dice.n = 7;
  const dir = copyExample();
  made.push(join(dir, ".."));
  return dir;
};
const ok = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args, "--json");
  expect(r.json?.ok, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(true);
  return r.json as unknown as {
    data: Record<string, unknown>;
    warnings: { code: string; message: string }[];
  };
};
const text = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r.stdout + r.stderr;
};
/** The log as main wrote it: no sights, and a roll recorded only who saw it (`seen`). */
const asMainWrote = (dir: string) => {
  const file = join(dir, ".bardo/events.jsonl");
  const out = readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => {
      const { sights: _, ...e } = JSON.parse(l);
      if (e.command === "roll") {
        delete e.data.whoSeen;
        delete e.data.vsSeen;
        delete e.data.targetSeen;
      }
      return JSON.stringify(e);
    });
  writeFileSync(file, `${out.join("\n")}\n`);
};

/** A rule whose hit takes 2 hp from its target, whatever the dice. */
const hurts = async (dir: string) => {
  await ok(
    dir,
    "rules",
    "add",
    "maul",
    "--roll",
    "1d20+30",
    "--band",
    "40+:hit",
    "--band=-39:graze",
    "--effect",
    "hit: target hp -2",
    "--effect",
    "graze: target hp -2",
    "--text",
    "A maul.",
  );
  await ok(dir, "rules", "approve", "maul");
};

describe("known issue 2: an old check names its sides to those who saw it", () => {
  // a check with no reason cannot have been forced (a forced one needs a reason): review m10b P3-2
  it("main recorded `seen` on every check: one that cannot have been forced names its roller and target there", async () => {
    const dir = example();
    await ok(dir, "rules", "approve", "struggle");
    await ok(dir, "setup", "done");
    await ok(
      dir,
      "roll",
      "--check",
      "struggle",
      "--who",
      "hollis",
      "--vs",
      "hooded-pilgrim",
    );
    const before = await text(dir, "history");
    expect(before).toMatch(/hollis vs hooded-pilgrim/);
    asMainWrote(dir);
    // read as main's log, the line still names both sides
    const after = await text(dir, "history");
    expect(after).toMatch(/hollis vs hooded-pilgrim/);
    expect(after).not.toContain("someone");
  });
  it("one with a reason, which may have been forced, names no one but a viewer, and never the GM's reason", async () => {
    const dir = example();
    await ok(dir, "rules", "approve", "struggle");
    await ok(dir, "setup", "done");
    await ok(
      dir,
      "roll",
      "--check",
      "struggle",
      "--who",
      "hollis",
      "--vs",
      "hooded-pilgrim",
      "--reason",
      "an old feud",
    );
    asMainWrote(dir);
    const after = await text(dir, "history");
    expect(after).toMatch(/someone vs someone/);
    expect(after).not.toContain("old feud");
  });
  it("a forced old check, whose sides may have stood apart, names no one but a viewer", async () => {
    const dir = example();
    await ok(dir, "add", "npc", "Vask", "--id", "vask", "--at", "old-mill");
    await hurts(dir);
    await ok(dir, "setup", "done");
    await ok(
      dir,
      "roll",
      "--check",
      "maul",
      "--who",
      "vask",
      "--target",
      "wren",
      "--force",
      "--reason",
      "from afar",
    );
    asMainWrote(dir);
    const h = await text(dir, "history");
    expect(h).toContain("someone rolled maul");
    expect(h).not.toMatch(/vask/i);
    expect(h).toContain("[forced]");
  });
});

describe("known issue 3: the fight's tally counts what the party saw its own take", () => {
  it("a hit from a dealer no party member perceived reads as taken alone", async () => {
    const dir = example();
    await ok(dir, "add", "npc", "Vask", "--id", "vask", "--at", "old-mill");
    await hurts(dir);
    await ok(dir, "setup", "done");
    await ok(
      dir,
      "fight",
      "start",
      "wren",
      "vask",
      "--force",
      "--reason",
      "an ambush from the mill",
    );
    await ok(
      dir,
      "roll",
      "--check",
      "maul",
      "--who",
      "vask",
      "--target",
      "wren",
      "--force",
      "--reason",
      "a sling stone",
    );
    await ok(dir, "fight", "end");
    const party = await text(dir, "history", "-n", "1");
    expect(party).toContain("Wren took 2 hp");
    expect(party).not.toMatch(/Vask dealt|vask/i);
    expect(await text(dir, "history", "-n", "1", "--as", "wren")).toContain(
      "Wren took 2 hp",
    );
    // the GM's tally keeps both sides
    expect(await text(dir, "history", "-n", "1", "--gm")).toContain(
      "Vask dealt 2 hp",
    );
  });
});

describe("known issue 1: a roll's reply is the party's view of it", () => {
  it("leaves out the GM's reason on a roll about no party character, as the party's line does", async () => {
    const dir = example();
    await ok(dir, "setup", "done");
    const r = await bardoIn(
      dir,
      "roll",
      "2d6",
      "--who",
      "hollis",
      "--reason",
      "a secret grudge",
    );
    expect(r.stdout + r.stderr).not.toContain("secret grudge");
    const j = await ok(
      dir,
      "roll",
      "2d6",
      "--who",
      "hollis",
      "--reason",
      "a secret grudge",
    );
    expect(JSON.stringify(j)).not.toContain("secret grudge");
    expect(await text(dir, "history", "--gm")).toContain("secret grudge");
    // a roll about a party character keeps it, as their line does; the GM's open dice too
    expect(
      await text(dir, "roll", "1d6", "--who", "wren", "--reason", "the lock"),
    ).toContain("the lock");
    expect(await text(dir, "roll", "1d6", "--reason", "the weather")).toContain(
      "the weather",
    );
  });
  it("names a roller no party member perceived `someone`, in its effects' dice too, and no forced reason", async () => {
    const dir = example();
    await ok(dir, "add", "npc", "Vask", "--id", "vask", "--at", "old-mill");
    await hurts(dir);
    await ok(dir, "setup", "done");
    const args = [
      "roll",
      "--check",
      "maul",
      "--who",
      "vask",
      "--target",
      "wren",
      "--force",
      "--reason",
      "a sling stone",
    ];
    const r = await bardoIn(dir, ...args);
    expect(r.stdout + r.stderr).not.toMatch(/vask|sling stone/i);
    const j = await ok(dir, ...args);
    const json = JSON.stringify(j.data);
    expect(json).not.toMatch(/vask|sling stone/i);
    expect(json).toContain('"who":"someone"');
    expect(await text(dir, "history", "--gm")).toContain("sling stone");
  });
});

describe("known issue 4: the fight's order shows a fall only to those who saw it", () => {
  it("a far combatant a forced hit defeated reads as the party last saw them", async () => {
    const dir = example();
    await ok(
      dir,
      "add",
      "npc",
      "Vask",
      "--id",
      "vask",
      "--at",
      "old-mill",
      "--counter",
      "hp=1",
    );
    await hurts(dir);
    await ok(dir, "setup", "done");
    await ok(dir, "fight", "settings", "--defeat", "hp<=0");
    await ok(
      dir,
      "fight",
      "start",
      "wren",
      "tamsin",
      "vask",
      "--force",
      "--reason",
      "an ambush from the mill",
    );
    await ok(
      dir,
      "roll",
      "--check",
      "maul",
      "--who",
      "wren",
      "--target",
      "vask",
      "--force",
      "--reason",
      "a long shot",
    );
    // the GM's view has him out, defeated
    expect(await text(dir, "fight", "--gm")).toMatch(/Vask \[out: defeated\]/);
    // the party never saw the shot reach him: he reads as they last saw him
    const f = await text(dir, "fight");
    expect(f).toContain("Vask");
    expect(f).not.toMatch(/Vask[^\n]*\[out/);
    expect(JSON.stringify((await ok(dir, "fight")).data)).not.toMatch(
      /defeated/,
    );
  });
  it("one the party saw fall reads out, defeated", async () => {
    const dir = example();
    await ok(dir, "counter", "hollis", "hp", "=1");
    await hurts(dir);
    await ok(dir, "setup", "done");
    await ok(dir, "fight", "settings", "--defeat", "hp<=0");
    await ok(dir, "fight", "start", "wren", "hollis");
    await ok(
      dir,
      "roll",
      "--check",
      "maul",
      "--who",
      "wren",
      "--target",
      "hollis",
    );
    expect(await text(dir, "fight")).toMatch(/Hollis \[out: defeated\]/);
  });
});
