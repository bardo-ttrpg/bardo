// The findings of the review of the fourth M10 fix round, each pinned: a player view judges
// "something happened" only by the events it shows (re-rolls and undo), a told time counts in a
// view only while it is that view's latest news, and the store guard's refusal says it is Bardo's
// fault.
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
};
// A public time schedule and a change of an NPC's counter in front of the party were here: the
// party's view shows both now, so they part the rolls (m10-fixes-6.test.ts, review m10-fixes-5
// P2-1 and P3-3).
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
    const guide = await text(example(), "guide", "--all");
    expect(guide).toContain(
      "`bardo undo` of an event the party's view does not show (any `--gm` command, a secret quest's, an `add`, a `set --secret`, a clue not yet found) names no command, file or roll",
    );
    expect(guide).toContain(
      "Only an event a player view shows parts two rolls in that view",
    );
  });
});

/** The example with a check that always dazes its target, and one that dazes for 30 minutes. */
const dazing = async () => {
  const dir = example();
  await ok(dir, "set", "hollis", "pow=20");
  for (const [id, span] of [
    ["daze", "10m"],
    ["daze2", "30m"],
  ] as const) {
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
      "--effect",
      `hit: target gains dazed for ${span}`,
    );
    await ok(dir, "rules", "approve", id);
  }
  return dir;
};
const gmDaze = (dir: string, rule = "daze") =>
  ok(
    dir,
    "roll",
    "--gm",
    "--check",
    rule,
    "--who",
    "hollis",
    "--target",
    "hollis",
    "--reason",
    "trap",
  );
const hollis = async (dir: string, ...view: string[]) =>
  (await text(dir, "scene", ...view))
    .split("\n")
    .find((l) => l.includes("Hollis [hollis]")) ?? "";
const hollisJson = async (dir: string, ...view: string[]) => {
  const j = await ok(dir, "scene", ...view);
  const scenes = j.data.scenes as {
    present: { id?: string; conditions?: string[]; timeLeft?: unknown }[];
  }[];
  const h = scenes.flatMap((s) => s.present).find((p) => p.id === "hollis");
  return { conditions: h?.conditions, timeLeft: h?.timeLeft };
};

describe("P2-2: a told time counts in a view only while it is that view's latest news", () => {
  it("told to Tamsin, then shown to Wren with --for: the party has Wren's 30m, and no early end", async () => {
    const dir = await dazing();
    await ok(dir, "move", "tamsin", "--to", "square");
    await gmDaze(dir);
    await ok(
      dir,
      "learn",
      "tamsin",
      "Word reaches her that Hollis reels.",
      "--condition",
      "hollis:dazed",
    );
    await ok(dir, "condition", "hollis", "add", "dazed", "--for", "30m");
    for (const view of [[], ["--as", "wren"]]) {
      expect(await hollis(dir, ...view), view.join(" ")).toContain(
        "[dazed (30m left)]",
      );
      expect(await hollisJson(dir, ...view)).toEqual({
        conditions: ["dazed"],
        timeLeft: [{ condition: "dazed", left: "30m" }],
      });
    }
    const t = await text(dir, "time", "advance", "15m");
    expect(t).not.toContain("Hollis is no longer dazed");
    expect(await text(dir, "history", "-n", "1")).not.toContain(
      "Hollis is no longer dazed",
    );
    for (const view of [[], ["--as", "wren"]])
      expect(await hollis(dir, ...view), view.join(" ")).toContain(
        "[dazed (15m left)]",
      );
    // Tamsin alone still had only what she was told: it ran out for her
    expect(await text(dir, "history", "-n", "1", "--as", "tamsin")).toContain(
      "Hollis is no longer dazed",
    );
    await ok(dir, "undo");
    const j = await ok(dir, "time", "advance", "15m");
    expect(JSON.stringify(j.data.ended ?? [])).not.toContain("hollis");
  });
  it("told to Tamsin, then a later, longer time told to Wren: the party has Wren's, and ends with it", async () => {
    const dir = await dazing();
    await gmDaze(dir);
    await ok(
      dir,
      "learn",
      "tamsin",
      "Hollis looks unsteady.",
      "--condition",
      "hollis:dazed",
    );
    await ok(dir, "time", "advance", "5m");
    await gmDaze(dir, "daze2");
    await ok(
      dir,
      "learn",
      "wren",
      "Hollis looks worse now.",
      "--condition",
      "hollis:dazed",
    );
    expect(await hollis(dir)).toContain("[dazed (30m left)]");
    expect(await hollis(dir, "--as", "wren")).toContain("[dazed (30m left)]");
    expect(await hollis(dir, "--as", "tamsin")).toContain("[dazed (5m left)]");
    const t = await text(dir, "time", "advance", "7m");
    expect(t).not.toContain("Hollis is no longer dazed");
    expect(await hollis(dir)).toContain("[dazed (23m left)]");
    expect(await hollisJson(dir)).toEqual({
      conditions: ["dazed"],
      timeLeft: [{ condition: "dazed", left: "23m" }],
    });
    expect(await hollis(dir, "--as", "wren")).toContain("[dazed (23m left)]");
    expect(await hollis(dir, "--as", "tamsin")).not.toContain("dazed");
    const end = await text(dir, "time", "advance", "30m");
    expect(end.match(/Hollis is no longer dazed/g)).toHaveLength(1);
    expect(await hollis(dir)).not.toContain("dazed");
  });
});

describe("P2-2: the guide says how the party's view combines told times", () => {
  it("names the newest news any of them has", async () => {
    expect(await text(example(), "guide", "--all")).toContain(
      "A view of several characters (the party's) takes the newest news any of them has: a time told to one counts there, and its end comes there, only while nothing newer reached another",
    );
  });
});

describe("P3-1: the store guard's refusal says it is Bardo's fault", () => {
  it("INTERNAL_STATE, with a hint to run bardo check and report it", async () => {
    const dir = example();
    await ok(dir, "time", "advance", "1m");
    const file = join(dir, ".bardo/state.json");
    const st = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(
      file,
      `${JSON.stringify({ ...st, schedule: { next: 999_999_999, pending: [] } }, null, 2)}\n`,
    );
    await ok(dir, "time", "schedule", "The bell tolls.", "--in", "1h");
    const r = await bardoIn(dir, "time", "schedule", "Again.", "--in", "2h");
    expect(r.code).toBe(5);
    const j = await bardoIn(
      dir,
      "time",
      "schedule",
      "Again.",
      "--in",
      "2h",
      "--json",
    );
    const e = j.json?.error as { code: string; message: string; hint: string };
    expect(e.code).toBe("INTERNAL_STATE");
    expect(e.message).toContain("could not read back");
    expect(e.hint).toContain("bardo check");
    expect(e.hint).toContain("report");
    expect(r.stdout + r.stderr).toContain("bardo check");
  });
  it("the guide names INTERNAL_STATE", async () => {
    expect(await text(example(), "guide", "--all")).toContain(
      "`INTERNAL_STATE`",
    );
  });
});
