// The findings of the review of the fourth M10 fix round, each pinned: a player view judges
// "something happened" only by the events it shows (re-rolls and undo).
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
const norm = (s: string) =>
  s
    .replace(/"revision":\d+/g, '"revision":#')
    .replace(/"ts":"[^"]*"/g, '"ts":"#"')
    .replace(/"(undid|seq)":\d+/g, '"$1":#')
    .replace(/\bev-\d+/g, "ev-#")
    .replace(/\bevent \d+/g, "event #")
    .replace(/^\d+ /gm, "# ")
    .replace(/\br-\d+/g, "r-#")
    .replace(/= \d+/g, "= #");

/** Commands the party's view does not show: none of them is something happening to the party. */
const HIDDEN: Record<string, string[]> = {
  "add npc": [
    "add",
    "npc",
    "Vesper",
    "--at",
    "old-mill",
    "--text",
    "A cultist.",
  ],
  "add npc --shown-as": [
    "add",
    "npc",
    "Vesper Crane",
    "--at",
    "old-mill",
    "--shown-as",
    "a cloaked figure",
    "--text",
    "Cloaked.",
  ],
  "add place": [
    "add",
    "place",
    "Sunken Crypt",
    "--text",
    "A flooded crypt where the cult meets.",
  ],
  "set --secret": ["set", "hollis", "--secret", "debt=40"],
  "a public clue add": ["clue", "add", "Wet sand.", "--at", "old-mill"],
  "a public time schedule": ["time", "schedule", "Raid", "--in", "3d"],
  "a change of an NPC's counter": ["counter", "hollis", "hp", "-1"],
};
const GM_THREAD = ["thread", "add", "The smugglers return.", "--gm"];

describe("P2-1: a player view parts two rolls only on an event it shows", () => {
  const ROLL = ["roll", "1d6", "--who", "wren", "--reason", "search"];
  const twice = async (between: string[] | null) => {
    const dir = example();
    await ok(dir, ...ROLL);
    if (between) await ok(dir, ...between);
    const r = await ok(dir, ...ROLL);
    const check = await ok(dir, "check");
    return {
      codes: r.warnings.map((w) => w.code),
      history: norm(await text(dir, "history", "-n", "2")),
      wren: norm(await text(dir, "history", "-n", "2", "--as", "wren")),
      rolls: norm(await text(dir, "history", "--rolls", "-n", "2")),
      check: norm(
        JSON.stringify(
          (check.data.warnings as { code: string }[]).filter(
            (w) => w.code === "REROLL",
          ),
        ),
      ),
    };
  };
  for (const [name, args] of Object.entries(HIDDEN))
    it(`${name} between two identical rolls: the second is a re-roll, as with nothing between`, async () => {
      const plain = await twice(null);
      expect(plain.codes).toContain("REROLL");
      expect(plain.check).toContain("REROLL");
      expect(await twice(args)).toEqual(plain);
    });
  it("an event the party sees still parts them", async () => {
    const seen = await twice(["record", "The lamp gutters."]);
    expect(seen.codes).not.toContain("REROLL");
    expect(seen.check).toBe("[]");
  });
});

describe("P2-1: undo of an event the party's view does not show reads as undo of any hidden event", () => {
  const undoAfter = async (args: string[]) => {
    const dir = example();
    await ok(dir, ...args);
    const t = norm(await text(dir, "undo"));
    await ok(dir, ...args);
    const j = norm((await bardoIn(dir, "undo", "--json")).stdout);
    return { t, j };
  };
  it("the reply names no command, file or entity", async () => {
    const gm = await undoAfter(GM_THREAD);
    expect(gm.t).toBe("Undid event # (an event hidden from the party).\n");
    for (const [name, args] of Object.entries(HIDDEN))
      expect(await undoAfter(args), name).toEqual(gm);
  });
  it("the refusal of a changed file names no command, file or entity", async () => {
    const refusal = async (args: string[]) => {
      const dir = example();
      await ok(dir, ...args);
      const log = readFileSync(join(dir, ".bardo/events.jsonl"), "utf8")
        .trim()
        .split("\n");
      const last = JSON.parse(log.at(-1) ?? "{}") as {
        files: { path: string }[];
      };
      const path = last.files.find((f) => f.path.endsWith(".md"))?.path;
      expect(path, args.join(" ")).toBeDefined();
      const file = join(dir, path ?? "");
      writeFileSync(file, `${readFileSync(file, "utf8")}\nA hand note.\n`);
      const t = await bardoIn(dir, "undo");
      const j = await bardoIn(dir, "undo", "--json");
      return [t.code, norm(t.stdout + t.stderr), norm(j.stdout)];
    };
    const gm = await refusal(GM_THREAD);
    expect(gm[1]).toContain("UNDO_CONFLICT");
    expect(gm[1]).toContain("an event hidden from the party");
    for (const name of ["add npc", "add npc --shown-as", "set --secret"])
      expect(await refusal(HIDDEN[name] ?? []), name).toEqual(gm);
  });
  it("the guide says undo of any event the party does not see names nothing", async () => {
    const guide = await text(example(), "guide");
    expect(guide).toContain(
      "`bardo undo` of an event the party's view does not show (any `--gm` command, a secret quest's, an `add`, a `set --secret`, a clue not yet found) names no command, file or roll",
    );
    expect(guide).toContain(
      "Only an event a player view shows parts two rolls in that view",
    );
  });
});
