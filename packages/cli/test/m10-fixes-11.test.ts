// The findings of the review of the tenth M10 fix round, each pinned. A forced roll's reason is
// the GM's note, whoever it is about; a thing's or place's duration in rounds ends when it stops
// taking part in the fight; a view's round number goes up when the order comes round again; a
// time advance's reason is the GM's note.
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

// fixed dice, started anew with each campaign, so that twins roll alike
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
/** Only what must differ between twins: event and roll numbers. */
const norm = (s: string) =>
  s
    .replace(/"revision":\d+/g, '"revision":#')
    .replace(/"ts":"[^"]*"/g, '"ts":"#"')
    .replace(/"(undid|seq|undoes|sinceEvent|started)":\d+/g, '"$1":#')
    .replace(/\b(ev|r)-\d+/g, "$1-#")
    .replace(/\b(event|Undid event) \d+/g, "$1 #")
    .replace(/^(- )?\d+ /gm, "$1# ")
    .replace(/\bk_[0-9a-f]+/g, "k_#")
    .replace(/"events":\d+,"rolls":\d+,"voided":\d+/g, '"events":#')
    .replace(/\bevents \d+, rolls \d+, voided \d+/g, "events #");

/** The two notes the twins differ in, and the words searched for. */
const NOTES = ["the bramble quillon", "the zephyr marrow"] as const;
const WORDS = ["bramble", "quillon", "zephyr", "marrow"];

/** Every player view, in text and --json, and searches for the words the twins differ in. */
const PLAYER_VIEWS = [
  ["history", "-n", "300"],
  ["history", "-n", "300", "--as", "wren"],
  ["history", "-n", "300", "--as", "tamsin"],
  ["history", "--rolls", "-n", "300"],
  ["history", "--rolls", "-n", "300", "--as", "wren"],
  ["scene"],
  ["scene", "--as", "wren"],
  ["scene", "--as", "tamsin"],
  ["check"],
  ["fight"],
  ["brief"],
  ["brief", "--long"],
  ["brief", "--for", "wren", "--long"],
  ["brief", "--for", "tamsin", "--long"],
  ["session", "draft"],
  ...WORDS.map((w) => ["search", w]),
  ["search", "forced"],
  ["search", "the", "--limit", "50"],
];
const views = async (dir: string) => {
  const out: string[] = [];
  for (const v of PLAYER_VIEWS)
    for (const j of [[], ["--json"]]) {
      const r = await bardoIn(dir, ...v, ...j);
      out.push(`$ ${[...v, ...j].join(" ")}\n${norm(r.stdout + r.stderr)}`);
    }
  return out;
};
const expectAlike = async (a: string, b: string) => {
  const [va, vb] = [await views(a), await views(b)];
  for (const [i, v] of va.entries()) expect(vb[i]).toBe(v);
  // and no view but a search's echo of its own query shows the note
  const shown = va
    .filter((v) => !v.startsWith("$ search"))
    .map((v) => v.slice(v.indexOf("\n")))
    .join("\n");
  for (const w of WORDS) expect(shown).not.toMatch(new RegExp(w, "i"));
};

/** Wren at the square; Tamsin and Hollis at the inn; Orla at the far old mill; a curse with target effects. */
const apart = async () => {
  const dir = example();
  await ok(dir, "add", "npc", "Orla", "--id", "orla", "--at", "old-mill");
  await ok(
    dir,
    "rules",
    "add",
    "curse",
    "--roll",
    "1d20+10",
    "--band",
    "12+:hit",
    "--band=-11:miss",
    "--effect",
    "hit: target stress +1",
  );
  await ok(dir, "rules", "approve", "curse");
  await ok(dir, "rules", "approve", "notice");
  await bardoIn(dir, "setup", "done");
  await ok(dir, "session", "start");
  await ok(dir, "move", "wren", "--to", "square", "--force", "--reason", "cut");
  return dir;
};
const last = async (dir: string, ...view: string[]) =>
  (await text(dir, "history", "-n", "1", ...view)).trim();

describe("P1-1: the reason given with --force on a roll is always the GM's note", () => {
  it("a forced plain roll in front of the party about a far party character reads [forced] (the review's k3-forced-far-roll.sh)", async () => {
    const [a, b] = [await apart(), await apart()];
    for (const [dir, note] of [
      [a, NOTES[0]],
      [b, NOTES[1]],
    ] as const) {
      dice.n = 3;
      await ok(
        dir,
        "roll",
        "1d20",
        "--who",
        "hollis",
        "--target",
        "wren",
        "--force",
        "--reason",
        note,
      );
    }
    await expectAlike(a, b);
    expect(await last(a)).toMatch(
      /^\d+ roll: hollis rolled 1d20 = \d+ \[forced\]$/,
    );
    expect(await last(a, "--as", "tamsin")).toMatch(/\[forced\]$/);
    expect(await last(a, "--gm")).toContain(`(${NOTES[0]})`);
  }, 120_000);
  it("a forced check whose effects reach a far party character reads [forced] in every view, hers too (the review's k13-forced-check-target.sh)", async () => {
    const [a, b] = [await apart(), await apart()];
    for (const [dir, note] of [
      [a, NOTES[0]],
      [b, NOTES[1]],
    ] as const) {
      dice.n = 3;
      await ok(
        dir,
        "roll",
        "--check",
        "curse",
        "--who",
        "hollis",
        "--target",
        "wren",
        "--force",
        "--reason",
        note,
      );
    }
    await expectAlike(a, b);
    for (const v of [[], ["--as", "wren"], ["--as", "tamsin"]])
      expect(await last(a, ...v)).toMatch(
        /hollis rolled curse \(1d20\+10\) = \d+: hit; Wren stress 0 to 1 \[forced\]$/,
      );
    expect(await last(a, "--gm")).toContain(`(${NOTES[0]})`);
  }, 120_000);
  it("a party character's own forced roll and forced check keep the reason out of history, --rolls and the draft", async () => {
    const [a, b] = [await apart(), await apart()];
    for (const [dir, note] of [
      [a, NOTES[0]],
      [b, NOTES[1]],
    ] as const) {
      dice.n = 3;
      // Tamsin, beside Hollis: --force where it is not needed still makes the reason the GM's
      await ok(
        dir,
        "roll",
        "1d20",
        "--who",
        "tamsin",
        "--target",
        "hollis",
        "--force",
        "--reason",
        note,
      );
      // a check without effects
      await ok(
        dir,
        "roll",
        "--check",
        "notice",
        "--who",
        "wren",
        "--target",
        "tamsin",
        "--force",
        "--reason",
        note,
      );
    }
    await expectAlike(a, b);
    const rolls = await text(a, "history", "--rolls");
    expect(rolls).toMatch(/tamsin 1d20 = \d+ \[forced\]/);
    expect(rolls).toMatch(/wren 2d6\+WITS = \d+ \[forced\]/);
    expect(await text(a, "history", "--rolls", "--gm")).toContain(NOTES[0]);
  }, 120_000);
  it("an unforced roll about a party character keeps its reason, as before", async () => {
    const dir = await apart();
    await ok(
      dir,
      "roll",
      "1d20",
      "--who",
      "hollis",
      "--target",
      "tamsin",
      "--reason",
      "does Hollis notice Tamsin",
    );
    expect(await last(dir, "--as", "tamsin")).toMatch(
      /hollis rolled 1d20 = \d+ \(does Hollis notice Tamsin\)$/,
    );
  });
  it("the guide says a forced roll's reason is the GM's, whoever the target is", async () => {
    const guide = await text(example(), "guide");
    expect(guide).toContain(
      'unless `--force --reason "<why>"`. The reason of any forced roll or check is yours, whoever it is about: no player view shows it, and those who see the roll read `[forced]`',
    );
  });
});
