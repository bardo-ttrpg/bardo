// M10 part 3: play sessions and recaps. Sessions are numbered events; ending one needs a recap,
// which is player-facing, so one holding GM-only words is refused; the draft shows what the party
// saw, and --gm what it did not.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample, tempDir } from "./helpers.ts";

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
const code = async (dir: string, ...args: string[]) =>
  ((await bardoIn(dir, ...args, "--json")).json as { error?: { code: string } })
    .error?.code;
const text = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  return r.stdout + r.stderr;
};

describe("bardo session", () => {
  it("starts numbered sessions, ends each with a recap, and undo takes either back", async () => {
    const dir = example();
    const s = await ok(dir, "session", "start", "--title", "The silent bell");
    expect(s.data).toMatchObject({ action: "start", sessionNo: 1 });
    expect(existsSync(join(dir, "story/sessions/s1.md"))).toBe(true);
    expect(await code(dir, "session", "start")).toBe("SESSION_ACTIVE");
    const bare = await bardoIn(dir, "session", "end", "--json");
    expect(bare.json).toMatchObject({
      error: {
        code: "RECAP_REQUIRED",
        hint: expect.stringContaining("bardo session draft"),
      },
    });
    await ok(dir, "record", "The party searched the belfry.");
    await ok(
      dir,
      "session",
      "end",
      "--recap",
      "Wren and Tamsin searched the belfry and found it empty.",
      "--gm-recap",
      "The pilgrim watched them from the square.",
    );
    const file = readFileSync(join(dir, "story/sessions/s1.md"), "utf8");
    expect(file).toContain("## Recap\n\nWren and Tamsin searched the belfry");
    expect(file).toContain("## GM only\n\nThe pilgrim watched them");
    expect(await text(dir, "history")).toContain(
      "Session 1 end: Wren and Tamsin searched the belfry and found it empty.",
    );
    expect(await text(dir, "session")).not.toContain("pilgrim watched");
    expect(await text(dir, "session", "--gm")).toContain(
      "GM only: The pilgrim watched them",
    );
    expect(await code(dir, "session", "end", "--recap", "x")).toBe(
      "NO_SESSION",
    );
    const two = await ok(dir, "session", "start");
    expect(two.data.sessionNo).toBe(2);
    await ok(dir, "undo");
    await ok(dir, "undo");
    expect(await text(dir, "session")).toContain(
      "Session 1: The silent bell (running)",
    );
  });

  it("takes a recap from a file, and refuses one with heading lines or comment markers", async () => {
    const dir = example();
    await ok(dir, "session", "start");
    const f = join(tempDir(), "recap.md");
    made.push(join(f, ".."));
    writeFileSync(f, "# Recap\nThey rested.\n");
    expect(await code(dir, "session", "end", "--recap-file", f)).toBe(
      "BAD_TEXT",
    );
    writeFileSync(f, "They rested.\n\nThe night was quiet.\n");
    await ok(dir, "session", "end", "--recap-file", f);
    expect(await text(dir, "session")).toContain("They rested.");
  });

  it("refuses a recap that copies the GM's words, also in look-alike letters, naming them; keeps them in the GM recap", async () => {
    const dir = example();
    await ok(
      dir,
      "thread",
      "add",
      "The abbot hoards the clapper in his crypt.",
      "--gm",
    );
    await ok(dir, "session", "start");
    const leaks = [
      "The party knew the abbot hoards the clapper.",
      "Sister Ide smiled at them.",
      "They never learned of the cellar key.",
      "The аbbot hоards the clapper.",
    ];
    for (const recap of leaks)
      expect(await code(dir, "session", "end", "--recap", recap), recap).toBe(
        "RECAP_LEAK",
      );
    const refused = await bardoIn(
      dir,
      "session",
      "end",
      "--recap",
      leaks[0] ?? "",
    );
    // the refusal is the GM's: it names what counted, so the agent can rewrite
    expect(refused.stdout + refused.stderr).toContain(
      "“abbot hoards the clapper”",
    );
    // one ordinary word the GM's prose also holds is no leak (review m10 P2-3)
    await ok(
      dir,
      "session",
      "end",
      "--recap",
      "A hooded pilgrim watched the party walk past the crypt.",
      "--gm-recap",
      "The abbot watched from his crypt.",
    );
  });

  it("waits for session zero", async () => {
    const dir = join(tempDir(), "c");
    made.push(join(dir, ".."));
    await bardoIn(tempDir(), "init", dir);
    await bardoIn(dir, "init", "--name", "x");
    expect(await code(dir, "session", "start")).toBe("SETUP_PENDING");
  });
});

describe("bardo session draft", () => {
  it("shows what the party saw this session; --gm adds what it did not", async () => {
    const dir = example();
    await ok(dir, "record", "Before the session.");
    await ok(dir, "session", "start");
    await ok(dir, "record", "Hollis pours the ale.");
    await ok(dir, "record", "The pilgrim slips a note under the door.", "--gm");
    await ok(dir, "roll", "2d6", "--who", "wren", "--reason", "spot the note");
    await ok(dir, "roll", "1d20", "--gm", "--reason", "secret");
    await ok(dir, "travel", "wren", "tamsin", "--to", "square");
    await ok(dir, "thread", "add", "Who rings the bell at night?");
    const c = await ok(dir, "clue", "add", "Fresh rope fibres.");
    await ok(dir, "clue", "found", String(c.data.clueId), "--by", "tamsin");
    const party = await text(dir, "session", "draft");
    expect(party).toContain("Session 1 draft (party view): events after event");
    expect(party).toContain("Hollis pours the ale.");
    expect(party).not.toContain("Before the session.");
    expect(party).not.toContain("slips a note");
    expect(party).toContain("2d6 = ");
    expect(party).toContain("spot the note");
    expect(party).not.toContain("secret");
    expect(party).toContain("Places visited:\n- Millbrook Square");
    expect(party).toContain("Quests and threads:\n- New thread");
    expect(party).toContain("Clues found:\n- Tamsin found clue");
    const gm = await text(dir, "session", "draft", "--gm");
    expect(gm).toContain("Unseen by the party (GM only: never in the recap):");
    expect(gm).toContain("The pilgrim slips a note under the door.");
    expect(gm).toContain("secret");
    const before = readFileSync(join(dir, ".bardo/events.jsonl"), "utf8");
    await text(dir, "session", "draft", "--json");
    expect(readFileSync(join(dir, ".bardo/events.jsonl"), "utf8")).toBe(before);
  });
});
