// Review m9-fixes-3: revealing a timed hidden condition, a defeat over a timed `defeated`, a
// learned condition across meetings, a check's untimed `gains` over a timer, and the limits.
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
const state = (dir: string) =>
  JSON.parse(read(dir, ".bardo/state.json")) as {
    timers?: { holder: string; condition: string }[];
    masks?: unknown[];
  };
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
const roll = (check: string, who: string, target: string, gm = false) => [
  "roll",
  ...(gm ? ["--gm"] : []),
  "--check",
  check,
  "--who",
  who,
  "--target",
  target,
  "--reason",
  "r",
];
const hereLine = async (dir: string, who: string, ...as: string[]) =>
  (await ok(dir, "scene", ...as)).stdout
    .split("\n")
    .find((l) => l.startsWith(`Here: ${who} [`)) ?? "";

describe("revealing a timed hidden condition (P2-1)", () => {
  const poisoned = async () => {
    const dir = fresh();
    await rule(dir, "poison", "hit: target gains poisoned for 1h");
    const r = await ok(dir, ...roll("poison", "wren", "hollis", true));
    expect(r.stdout).toContain("Hollis is now poisoned (for 1h)");
    await ok(dir, "time", "advance", "20m");
    return dir;
  };

  it("the GM views show the truth's timer, and what the party sees of it", async () => {
    const dir = await poisoned();
    const gm = await hereLine(dir, "Hollis", "--gm");
    expect(gm).toContain("[poisoned (40m left)]");
    expect(gm).toContain("(the party sees: no poisoned)");
    const j = (await ok(dir, "scene", "--gm", "--json")).json as unknown as {
      data: { scenes: { present: Record<string, unknown>[] }[] };
    };
    const hollis = j.data.scenes[0]?.present.find((p) => p.id === "hollis");
    expect(hollis?.timeLeft).toEqual([{ condition: "poisoned", left: "40m" }]);
    expect(hollis?.partySees).toEqual([{ condition: "poisoned", held: false }]);
    expect((await ok(dir, "scene", "--gm", "--as", "hollis")).stdout).toContain(
      "Conditions: poisoned (40m left) (the party sees: no poisoned)",
    );
    expect((await ok(dir, "history", "--gm", "-n", "3")).stdout).toContain(
      "Hollis is now poisoned (1h)",
    );
    // a player view shows none of it
    expect(await hereLine(dir, "Hollis")).not.toContain("poisoned");
    expect((await ok(dir, "scene", "--json")).stdout).not.toContain(
      "partySees",
    );
  });

  it("condition add --for the time left that scene --gm shows ends it for the party on time", async () => {
    const dir = await poisoned();
    await ok(dir, "condition", "hollis", "add", "poisoned", "--for", "40m");
    expect(await hereLine(dir, "Hollis")).toContain("[poisoned (40m left)]");
    // the two worlds agree again: nothing is hidden
    expect(state(dir).masks).toBeUndefined();
    expect(await hereLine(dir, "Hollis", "--gm")).not.toContain(
      "the party sees",
    );
    await ok(dir, "time", "advance", "39m");
    expect(await hereLine(dir, "Hollis")).toContain("[poisoned (1m left)]");
    const t = await ok(dir, "time", "advance", "1m");
    expect(t.stdout).toContain("Hollis is no longer poisoned");
    expect(await hereLine(dir, "Hollis")).not.toContain("poisoned");
    expect(await hereLine(dir, "Hollis", "--as", "wren")).not.toContain(
      "poisoned",
    );
    expect(await hereLine(dir, "Hollis", "--gm")).not.toContain("poisoned");
  });

  it("without --for the truth becomes what the party sees: it keeps it until it is removed (review m17)", async () => {
    const dir = await poisoned();
    await ok(dir, "condition", "hollis", "add", "poisoned");
    expect(await hereLine(dir, "Hollis", "--gm")).not.toContain(
      "(the party sees:",
    );
    await ok(dir, "time", "advance", "2h");
    expect(await hereLine(dir, "Hollis")).toContain("[poisoned]");
    expect(await hereLine(dir, "Hollis", "--gm")).toContain("[poisoned]");
    expect(state(dir).masks).toBeUndefined();
    await ok(dir, "condition", "hollis", "remove", "poisoned");
    expect(await hereLine(dir, "Hollis", "--gm")).not.toContain("poisoned");
  });

  it("the guide gives that advice and promises nothing else", () => {
    const g = guideAll("X", MODULE_IDS);
    expect(g).toMatch(
      /To show the party a hidden timed condition, give `--for` with the time it has left in `bardo scene --gm`/,
    );
    expect(g).not.toContain("keeps the time the condition has left");
    expect(g).toContain(
      "`bardo scene --gm` marks each condition the party's views have otherwise",
    );
  });
});

describe("a defeat over a timed defeated (P3-1)", () => {
  const inFight = async () => {
    const dir = fresh();
    await ok(dir, "fight", "settings", "--round", "1m", "--defeat", "hp<=0");
    await ok(dir, "counter", "hollis", "hp", "=5");
    await ok(dir, "fight", "start", "wren", "hollis", "--order", "wren,hollis");
    await ok(dir, "condition", "hollis", "add", "defeated", "--for", "10m");
    return dir;
  };
  const after = async (dir: string) => {
    expect(state(dir).masks).toBeUndefined();
    expect(state(dir).timers ?? []).toEqual([]);
    await ok(dir, "fight", "end");
    await ok(dir, "time", "advance", "20m");
    expect(await hereLine(dir, "Hollis")).toContain("[defeated]");
    expect(await hereLine(dir, "Hollis", "--gm")).toContain("[defeated]");
  };
  it("bardo counter: the defeat lasts until removed in both worlds, and makes no mask", async () => {
    const dir = await inFight();
    const r = await ok(dir, "counter", "hollis", "hp", "=0");
    expect(r.stdout).toContain("Hollis is defeated and out of the fight");
    await after(dir);
  });
  it("a check's effect: the same", async () => {
    const dir = await inFight();
    await rule(dir, "fell", "hit: target hp =0");
    const r = await ok(dir, ...roll("fell", "wren", "hollis"));
    expect(r.stdout).toContain("defeated");
    await after(dir);
  });
});

describe("a learned condition survives meetings until the party's world changes it (P3-3)", () => {
  const taught = async () => {
    const dir = fresh();
    await rule(dir, "curse", "hit: target gains cursed");
    await ok(dir, ...roll("curse", "wren", "hollis", true));
    await ok(
      dir,
      "learn",
      "wren",
      "Hollis has a black mark on his hand",
      "--condition",
      "hollis:cursed",
    );
    expect(await hereLine(dir, "Hollis", "--as", "wren")).toContain("[cursed]");
    return dir;
  };
  it("a round trip keeps what Wren was told", async () => {
    const dir = await taught();
    await ok(dir, "travel", "wren", "--to", "square");
    await ok(dir, "travel", "wren", "--to", "lantern-inn");
    expect(await hereLine(dir, "Hollis", "--as", "wren")).toContain("[cursed]");
    // the rest of the party was told nothing
    expect(await hereLine(dir, "Hollis", "--as", "tamsin")).not.toContain(
      "cursed",
    );
  });
  it("a change she did not see, then a meeting, shows her the change", async () => {
    const dir = await taught();
    await ok(dir, "travel", "wren", "--to", "square");
    await ok(dir, "condition", "hollis", "remove", "cursed");
    await ok(dir, "travel", "wren", "--to", "lantern-inn");
    expect(await hereLine(dir, "Hollis", "--as", "wren")).not.toContain(
      "cursed",
    );
  });
  it("a change she sees replaces what she was told", async () => {
    const dir = await taught();
    await ok(dir, "condition", "hollis", "remove", "cursed");
    expect(await hereLine(dir, "Hollis", "--as", "wren")).not.toContain(
      "cursed",
    );
  });
  it("a --gm change after the learn shows in no player view, round trip and all", async () => {
    const norm = (t: string) =>
      t
        .replace(/"revision":\d+/g, '"revision":#')
        .replace(/"(seq|undid)":\d+/g, '"$1":#')
        .replace(/\b(ev|r)-\d+(-\d+)?/g, "$1-#")
        .replace(/\bevent \d+/g, "event #")
        .replace(/^\d+ /gm, "# ")
        .replace(/"ts":"[^"]*"/g, '"ts":"#"')
        .replace(/\bk_[0-9a-f]+/g, "k_#");
    const views = async (dir: string) => {
      const out: string[] = [];
      for (const args of [
        ["scene"],
        ["scene", "--as", "wren"],
        ["scene", "--as", "tamsin"],
        ["history", "-n", "100", "--as", "wren"],
      ])
        for (const json of [[], ["--json"]])
          out.push((await ok(dir, ...args, ...json)).stdout);
      return norm(out.join("\n"));
    };
    const [a, b] = [fresh(), fresh()];
    for (const dir of [a, b]) {
      await rule(dir, "heal", "hit: target loses cursed");
      await ok(dir, "condition", "hollis", "add", "cursed");
      await ok(dir, "travel", "wren", "--to", "square");
      await ok(dir, "travel", "wren", "--to", "lantern-inn");
      await ok(
        dir,
        "learn",
        "wren",
        "A black mark",
        "--condition",
        "hollis:cursed",
      );
    }
    await ok(b, ...roll("heal", "tamsin", "hollis", true));
    for (const dir of [a, b]) {
      await ok(dir, "travel", "wren", "tamsin", "--to", "square");
      await ok(dir, "travel", "wren", "tamsin", "--to", "lantern-inn");
    }
    expect(await views(b)).toBe(await views(a));
    expect(await hereLine(b, "Hollis", "--as", "wren")).toContain("[cursed]");
    expect(read(b, "npcs/hollis.md")).not.toContain("cursed");
  });
  it("the guide says so", () => {
    expect(guideAll("X", MODULE_IDS)).toMatch(
      /That character keeps it until a change to it in the party's views: one they see, one their next meeting with the holder shows \(a `--gm` change is never one\), or the end of the time they were told/,
    );
  });
});

describe("a check's untimed gains and a hand add treat a timer alike (P3-4)", () => {
  it("both keep the time a condition has left, in the truth and the party's views", async () => {
    const dir = fresh();
    await rule(dir, "curse", "hit: target gains cursed");
    await ok(dir, "condition", "hollis", "add", "cursed", "--for", "1h");
    const r = await ok(dir, ...roll("curse", "wren", "hollis"));
    expect(r.stdout).toContain("Hollis is still cursed");
    expect(await hereLine(dir, "Hollis")).toContain("[cursed (1h left)]");
    expect(await hereLine(dir, "Hollis", "--gm")).toContain(
      "[cursed (1h left)]",
    );
    await ok(dir, "condition", "hollis", "add", "cursed");
    expect(await hereLine(dir, "Hollis")).toContain("[cursed (1h left)]");
    const t = await ok(dir, "time", "advance", "1h");
    expect(t.stdout).toContain("Hollis is no longer cursed");
  });
  it("a --gm check's untimed gains keeps the truth's timer, and hides nothing new", async () => {
    const dir = fresh();
    await rule(dir, "curse", "hit: target gains cursed");
    await ok(dir, "condition", "hollis", "add", "cursed", "--for", "1h");
    await ok(dir, ...roll("curse", "wren", "hollis", true));
    expect(state(dir).masks).toBeUndefined();
    expect(state(dir).timers).toEqual([
      { holder: "hollis", condition: "cursed", minute: 60 },
    ]);
  });
  it("remove, then add, makes a timed condition last until removed", async () => {
    const dir = fresh();
    await ok(dir, "condition", "hollis", "add", "cursed", "--for", "1h");
    await ok(dir, "condition", "hollis", "remove", "cursed");
    await ok(dir, "condition", "hollis", "add", "cursed");
    await ok(dir, "time", "advance", "2h");
    expect(await hereLine(dir, "Hollis")).toContain("[cursed]");
  });
  it("the guide says what both do", () => {
    const g = guideAll("X", MODULE_IDS);
    expect(g).toMatch(
      /`condition add` without `--for`, like a rule's `gains <name>` without `for`, keeps the time a condition has left/,
    );
    expect(g).toMatch(/remove it, then add it again/);
  });
});

describe("the limits count the GM's truth (P3-5)", () => {
  it("the guide says so", () => {
    expect(guideAll("X", MODULE_IDS)).toMatch(
      /These limits count every condition and timer in the truth, the hidden ones a `--gm` change made too/,
    );
  });
});
