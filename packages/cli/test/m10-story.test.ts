// M10 part 1: threads and clues through the CLI. Each change is an event undo takes back; a
// GM-only thread, and a clue nobody in a view found, show in no player view; finding a clue
// teaches its finder, once; check validates the files and warns of a stalled thread.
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
  };
};
const text = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  return r.stdout + r.stderr;
};
const PLAYER_VIEWS = [
  ["thread"],
  ["thread", "--all"],
  ["clue"],
  ["scene"],
  ["scene", "--as", "wren"],
  ["history", "-n", "200"],
  ["history", "-n", "200", "--as", "wren"],
  ["quest", "list"],
  ["check"],
];
const playerText = async (dir: string) => {
  const out: string[] = [];
  for (const v of PLAYER_VIEWS)
    for (const j of [[], ["--json"]]) out.push(await text(dir, ...v, ...j));
  return out.join("\n");
};

describe("bardo thread", () => {
  it("adds, lists, shows, closes and reopens threads, each an event undo takes back", async () => {
    const dir = example();
    const a = await ok(
      dir,
      "thread",
      "add",
      "Hollis promised a free room if the bell rings again.",
      "--about",
      "hollis",
      "--quest",
      "q0",
    );
    const id = String(a.data.threadId);
    expect(id).toBe(`th${a.revision}`);
    const file = readFileSync(join(dir, `story/threads/${id}.md`), "utf8");
    expect(file).toContain("Text: Hollis promised a free room");
    expect(file).toContain("about:hollis");
    const list = await text(dir, "thread");
    expect(list).toContain(`${id} [open] Hollis promised a free room`);
    expect(list).toContain("About: Hollis");
    expect(list).toContain("Quest: The silent bell (q0)");
    const show = await ok(dir, "thread", "show", id);
    expect(show.data).toMatchObject({ threadId: id, threadStatus: "open" });
    await ok(dir, "thread", "close", id, "--outcome", "He kept his word.");
    expect(await text(dir, "thread")).toContain("No open threads.");
    expect(await text(dir, "thread", "--all")).toContain(
      "Outcome: He kept his word.",
    );
    const again = await bardoIn(
      dir,
      "thread",
      "close",
      id,
      "--outcome",
      "x",
      "--json",
    );
    expect(again.json).toMatchObject({ error: { code: "THREAD_CLOSED" } });
    await ok(dir, "thread", "reopen", id);
    expect(await text(dir, "thread")).toContain(`${id} [open]`);
    await ok(dir, "undo");
    expect(await text(dir, "thread")).toContain("No open threads.");
    await ok(dir, "undo");
    await ok(dir, "undo");
    expect(await text(dir, "thread", "--all")).toContain("No threads yet.");
  });

  it("refuses a thread about nothing that exists, or with bad text, or closed without an outcome", async () => {
    const dir = example();
    const codes = async (...args: string[]) =>
      (
        (await bardoIn(dir, ...args, "--json")).json as {
          error?: { code: string };
        }
      ).error?.code;
    expect(await codes("thread", "add", "x", "--about", "nobody")).toBe(
      "UNKNOWN_ENTITY",
    );
    expect(await codes("thread", "add", "x", "--quest", "q99")).toBe(
      "UNKNOWN_QUEST",
    );
    expect(await codes("thread", "add", "<!-- x -->")).toBe("BAD_TEXT");
    const t = await ok(dir, "thread", "add", "A promise.");
    expect(await codes("thread", "close", String(t.data.threadId))).toBe(
      "USAGE",
    );
    expect(await codes("thread", "show", "th999")).toBe("UNKNOWN_THREAD");
  });

  it("keeps a --gm thread out of every player view, and shows it to the GM", async () => {
    const dir = example();
    const t = await ok(
      dir,
      "thread",
      "add",
      "The zealous abbot wants the bell melted down.",
      "--gm",
    );
    const id = String(t.data.threadId);
    expect(JSON.stringify(t.data)).not.toContain("abbot");
    expect(await text(dir, "thread", "--gm")).toContain(
      `${id} [open, GM only] The zealous abbot`,
    );
    expect(await text(dir, "history", "--gm")).toContain("[GM] New thread");
    const shown = await playerText(dir);
    expect(shown).not.toContain("abbot");
    expect(shown).not.toContain(id);
    const show = await bardoIn(dir, "thread", "show", id, "--json");
    expect(show.json).toMatchObject({ error: { code: "UNKNOWN_THREAD" } });
    await ok(dir, "thread", "close", id, "--outcome", "The abbot relents.");
    expect(await playerText(dir)).not.toContain("abbot");
  });
});

describe("bardo clue", () => {
  it("a clue shows to no player view until a party member finds it; finding teaches a claim, once", async () => {
    const dir = example();
    const t = await ok(dir, "thread", "add", "Who took the clapper?");
    const th = String(t.data.threadId);
    const c = await ok(
      dir,
      "clue",
      "add",
      "Grey wool caught on the belfry ladder.",
      "--points-to",
      th,
      "--at",
      "square",
    );
    const id = String(c.data.clueId);
    expect(id).toBe(`cl${c.revision}`);
    expect(await playerText(dir)).not.toContain("Grey wool");
    expect(await text(dir, "clue", "--gm")).toContain(
      `${id}: Grey wool caught on the belfry ladder.\n  points to thread Who took the clapper? [${th}]; lies at Millbrook Square; not found`,
    );
    const f = await ok(
      dir,
      "clue",
      "found",
      id,
      "--by",
      "wren",
      "--reason",
      "searching",
    );
    expect(f.data).toMatchObject({
      clueId: id,
      clueFinder: "wren",
      partyFound: true,
    });
    const k = readFileSync(join(dir, "knowledge/wren.md"), "utf8");
    expect(k).toContain("- Grey wool caught on the belfry ladder.");
    const list = await text(dir, "clue");
    expect(list).toContain(`${id}: Grey wool caught on the belfry ladder.`);
    expect(list).toContain("points to thread Who took the clapper?");
    expect(list).toContain("found by Wren");
    expect(list).not.toContain("Millbrook Square");
    expect(await text(dir, "thread", "show", th)).toContain(
      "Clue: Grey wool caught on the belfry ladder.",
    );
    expect(await text(dir, "history", "--as", "wren")).toContain(
      `Wren found clue ${id}: Grey wool caught on the belfry ladder. (searching)`,
    );
    const before = readFileSync(join(dir, ".bardo/events.jsonl"), "utf8");
    const again = await bardoIn(
      dir,
      "clue",
      "found",
      id,
      "--by",
      "wren",
      "--json",
    );
    expect(again.json).toMatchObject({
      ok: true,
      warnings: [{ code: "ALREADY_FOUND" }],
    });
    expect(readFileSync(join(dir, ".bardo/events.jsonl"), "utf8")).toBe(before);
    await ok(dir, "undo");
    expect(existsSync(join(dir, "knowledge/wren.md"))).toBe(false);
    expect(await text(dir, "clue")).toContain("No clues found yet.");
  });

  it("an NPC's find shows to no player view", async () => {
    const dir = example();
    const c = await ok(dir, "clue", "add", "A torn letter under the bar.");
    const r = await ok(
      dir,
      "clue",
      "found",
      String(c.data.clueId),
      "--by",
      "hollis",
    );
    expect(JSON.stringify(r.data)).not.toContain("torn letter");
    expect(await playerText(dir)).not.toContain("torn letter");
    expect(readFileSync(join(dir, "knowledge/hollis.md"), "utf8")).toContain(
      "A torn letter under the bar.",
    );
  });

  it("a found --gm clue shows its text, never what it points to; a target the party does not know stays hidden", async () => {
    const dir = example();
    const g = await ok(dir, "thread", "add", "The pilgrim is a thief.", "--gm");
    const gmClue = await ok(
      dir,
      "clue",
      "add",
      "A key-shaped bulge in a grey sleeve.",
      "--points-to",
      String(g.data.threadId),
      "--gm",
    );
    const hidden = await ok(
      dir,
      "clue",
      "add",
      "A pilgrim's badge from a far shrine.",
      "--points-to",
      "hooded-pilgrim",
    );
    const fact = await ok(
      dir,
      "clue",
      "add",
      "Hollis keeps glancing at the door.",
      "--points-to",
      "hollis#mood",
    );
    for (const c of [gmClue, hidden, fact])
      await ok(dir, "clue", "found", String(c.data.clueId), "--by", "wren");
    const list = await text(dir, "clue");
    expect(list).toContain("A key-shaped bulge in a grey sleeve.");
    expect(list).not.toContain("thief");
    expect(list).not.toContain(String(g.data.threadId));
    expect(list).not.toContain("Sister Ide");
    expect(list).not.toContain("hooded-pilgrim");
    expect(list).not.toContain("points to fact");
    expect(await playerText(dir)).not.toContain("thief");
    const gm = await text(dir, "clue", "--gm");
    expect(gm).toContain("[GM only]: A key-shaped bulge");
    expect(gm).toContain("points to entity Sister Ide [hooded-pilgrim]");
    expect(gm).toContain("points to fact Hollis: mood [hollis#mood]");
    // once Wren knows of Hollis's mood, the link shows
    await ok(
      dir,
      "learn",
      "wren",
      "Hollis is worried.",
      "--secret",
      "hollis:mood",
    );
    expect(await text(dir, "clue")).toContain("points to fact Hollis: mood");
  });

  it("refuses a clue pointing to nothing, or lying with a player character", async () => {
    const dir = example();
    const code = async (...args: string[]) =>
      (
        (await bardoIn(dir, ...args, "--json")).json as {
          error?: { code: string };
        }
      ).error?.code;
    expect(await code("clue", "add", "x", "--points-to", "th9")).toBe(
      "UNKNOWN_THREAD",
    );
    expect(await code("clue", "add", "x", "--points-to", "q9")).toBe(
      "UNKNOWN_QUEST",
    );
    expect(await code("clue", "add", "x", "--points-to", "nobody")).toBe(
      "UNKNOWN_ENTITY",
    );
    expect(await code("clue", "add", "x", "--points-to", "hollis#nope")).toBe(
      "UNKNOWN_SECRET",
    );
    expect(await code("clue", "add", "x", "--points-to", "Bad Id")).toBe(
      "USAGE",
    );
    expect(await code("clue", "add", "x", "--at", "wren")).toBe("BAD_LOCATION");
    expect(await code("clue", "found", "cl9", "--by", "wren")).toBe(
      "UNKNOWN_CLUE",
    );
  });

  it("a clue pointing to a quest shows in the quest's view once found", async () => {
    const dir = example();
    const c = await ok(
      dir,
      "clue",
      "add",
      "The bell rope is cut clean.",
      "--points-to",
      "q0",
    );
    expect(await text(dir, "quest", "show", "q0")).not.toContain("bell rope");
    expect(await text(dir, "quest", "show", "q0", "--gm")).toContain(
      `Clue: The bell rope is cut clean. (${String(c.data.clueId)}, not found)`,
    );
    await ok(dir, "clue", "found", String(c.data.clueId), "--by", "tamsin");
    expect(await text(dir, "quest", "show", "q0")).toContain(
      "Clue: The bell rope is cut clean.",
    );
  });
});

describe("check and threads", () => {
  it("validates thread and clue files, and warns of a thread untouched for 14 days", async () => {
    const dir = example();
    const t = await ok(dir, "thread", "add", "A debt owed to the miller.");
    const id = String(t.data.threadId);
    const g = await ok(dir, "thread", "add", "A spy in the inn.", "--gm");
    await ok(dir, "time", "advance", "15d");
    const party = await text(dir, "check");
    expect(party).toContain(`THREAD_STALLED: Thread ${id} has not moved`);
    expect(party).not.toContain(String(g.data.threadId));
    expect(await text(dir, "check", "--gm")).toContain(
      `Thread ${String(g.data.threadId)} has not moved`,
    );
    const path = join(dir, `story/threads/${id}.md`);
    writeFileSync(path, readFileSync(path, "utf8").replace("Text:", "Txt:"));
    expect(await text(dir, "check")).toContain(
      "BAD_FILE: A GM-only story file has an issue",
    );
    expect(await text(dir, "check", "--gm")).toContain(
      `BAD_FILE: The thread does not read (BAD_TEXT, UNKNOWN_LINE). (story/threads/${id}.md)`,
    );
  });
});

describe("GM-only story material and re-rolls (found by the noninterference property)", () => {
  it("a --gm thread between two identical rolls leaves the second a re-roll in the party's views", async () => {
    const dir = example();
    await ok(dir, "roll", "2d6", "--who", "wren", "--reason", "climb");
    await ok(dir, "thread", "add", "The abbot watches.", "--gm");
    const r = await bardoIn(
      dir,
      "roll",
      "2d6",
      "--who",
      "wren",
      "--reason",
      "climb",
    );
    expect(r.stdout).toContain("REROLL");
    expect(await text(dir, "history")).toContain("[REROLL of");
  });
  it("a no-op names no event", async () => {
    const dir = example();
    const c = await ok(dir, "clue", "add", "A coin.");
    await ok(dir, "clue", "found", String(c.data.clueId), "--by", "wren");
    const again = await ok(
      dir,
      "clue",
      "found",
      String(c.data.clueId),
      "--by",
      "wren",
    );
    expect(again.data.event).toBeNull();
  });
});
