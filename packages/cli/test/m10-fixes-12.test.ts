// The findings of the review of the eleventh M10 fix round, each pinned. A player view's re-roll
// key reads only what that view shows (a forced roll's reason, and a reason's hidden names, it
// does not); a view comes back to an earlier turn only by the orders it saw; a duration that ends
// because its holder left the fight says so; the guide names the forced reasons the party reads.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";
import { SLOW } from "./slow.ts";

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
  ["history", "--rolls", "-n", "300", "--as", "tamsin"],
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

/** Wren at the square; Tamsin and Hollis at the inn; a curse with target effects. */
const apart = async () => {
  const dir = example();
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
  await bardoIn(dir, "setup", "done");
  await ok(dir, "session", "start");
  await ok(dir, "move", "wren", "--to", "square", "--force", "--reason", "cut");
  return dir;
};
const last = async (dir: string, ...view: string[]) =>
  (await text(dir, "history", "-n", "1", ...view)).trim();

/**
 * The three forced rolls of the review's z5-forced-reroll-key.sh (CASE=plain, own and check), and
 * the GM's own forced roll about far Wren (z11-gm-forced-roll.sh), which no one makes.
 */
const FORCED = {
  plain: ["1d20", "--who", "hollis", "--target", "wren"],
  own: ["1d20", "--who", "tamsin"],
  check: ["--check", "curse", "--who", "hollis", "--target", "wren"],
  gm: ["1d20", "--target", "wren"],
} as const;

describe("P2-1: a player view keys a forced roll without its reason, which it does not show", () => {
  for (const [name, args] of Object.entries(FORCED))
    it(
      `two forced rolls alike in all a player sees read alike, whatever the GM's two reasons (z5, CASE=${name})`,
      async () => {
        // A: the same reason twice; B: another reason the second time
        const [a, b] = [await apart(), await apart()];
        const warned: string[][] = [];
        for (const [dir, second] of [
          [a, NOTES[0]],
          [b, NOTES[1]],
        ] as const) {
          dice.n = 3;
          await ok(dir, "roll", ...args, "--force", "--reason", NOTES[0]);
          const r = await ok(
            dir,
            "roll",
            ...args,
            "--force",
            "--reason",
            second,
          );
          warned.push(r.warnings.map((w) => w.code));
        }
        await expectAlike(a, b);
        // both are re-rolls as the party sees them, and the roll's reply says so in both
        expect(await last(a)).toMatch(/\[forced\] \[REROLL of r-\d+\]$/m);
        expect(await last(b)).toMatch(/\[forced\] \[REROLL of r-\d+\]$/m);
        expect(warned[0]).toContain("REROLL");
        expect(warned[1]).toEqual(warned[0]);
        // the GM's key keeps the reason: only A's second roll repeats the first there
        expect(await last(a, "--gm")).toMatch(/\[REROLL of r-\d+\]$/m);
        expect(await last(b, "--gm")).not.toMatch(/REROLL/);
        expect(await text(b, "check", "--gm")).not.toMatch(/REROLL/);
      },
      180_000 * SLOW,
    );
  it(
    "the roll's reply says the party keyed it without the GM's reason",
    async () => {
      const dir = await apart();
      await ok(dir, "roll", ...FORCED.plain, "--force", "--reason", NOTES[0]);
      const r = await ok(
        dir,
        "roll",
        ...FORCED.plain,
        "--force",
        "--reason",
        NOTES[1],
      );
      expect(r.warnings.find((w) => w.code === "REROLL")?.message).toMatch(
        /your --reason on a forced roll, or on a roll about no party character, is no part of what they see/,
      );
    },
    60_000 * SLOW,
  );
  it(
    "an unforced roll about a party character still keys on its reason, which the party reads",
    async () => {
      const dir = await apart();
      for (const why of ["does Hollis notice Wren", "does Hollis follow Wren"])
        await ok(
          dir,
          "roll",
          "1d20",
          "--who",
          "hollis",
          "--target",
          "tamsin",
          "--reason",
          why,
        );
      expect(await last(dir)).not.toMatch(/REROLL/);
    },
    60_000 * SLOW,
  );
});

describe("P2-1, every other key: a reason's hidden names are no part of a player view's key", () => {
  /** A scarred man (Brannoc, whose name the party does not know) beside Hollis and Tamsin at the inn. */
  const hidden = async () => {
    const dir = await apart();
    await ok(
      dir,
      "add",
      "npc",
      "Brannoc",
      "--id",
      "bran",
      "--at",
      "lantern-inn",
      "--shown-as",
      "a scarred man",
    );
    return dir;
  };
  it(
    "two reasons that read alike to the party once the hidden name is redacted key alike for it",
    async () => {
      const [a, b] = [await hidden(), await hidden()];
      for (const [dir, second] of [
        [a, "does Brannoc see Tamsin"],
        [b, "does a scarred man see Tamsin"],
      ] as const) {
        dice.n = 3;
        for (const why of ["does Brannoc see Tamsin", second])
          await ok(
            dir,
            "roll",
            "1d20",
            "--who",
            "hollis",
            "--target",
            "tamsin",
            "--reason",
            why,
          );
      }
      const [va, vb] = [await views(a), await views(b)];
      for (const [i, v] of va.entries()) expect(vb[i]).toBe(v);
      expect(va.join("\n")).not.toMatch(/Brannoc/);
      expect(await last(a)).toMatch(
        /\(does a scarred man see Tamsin\) \[REROLL of r-\d+\]$/m,
      );
    },
    180_000 * SLOW,
  );
});

describe("P2-1, every other key: a hand change puts back only what the party read", () => {
  /** A curse raises Wren's stress in front of the party; Wren's stress is a secret 4173 when `secret`. */
  const cursed = async (secret: boolean, gmFirst = false) => {
    const dir = example();
    if (secret) {
      const file = join(dir, "characters/wren.md");
      writeFileSync(
        file,
        readFileSync(file, "utf8").replace(
          "  stress: 0\n---",
          "  stress: 4173\nsecret:\n  stress: 4173\n---",
        ),
      );
      expect((await bardoIn(dir, "check", "--accept")).code).toBe(0);
    }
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
    await bardoIn(dir, "setup", "done");
    await ok(dir, "session", "start");
    dice.n = 3;
    if (gmFirst) await ok(dir, "roll", ...CURSE, "--gm", "--reason", "unseen");
    await ok(dir, "roll", ...CURSE, "--reason", "does the curse bite");
    return dir;
  };
  const CURSE = ["--check", "curse", "--who", "hollis", "--target", "wren"];
  const again = async (dir: string) => {
    dice.n = 5;
    await ok(dir, "roll", ...CURSE, "--reason", "does the curse bite");
  };
  it(
    "a secret counter set by hand: the party cannot tell whether it was put back, so it parts the rolls",
    async () => {
      // A puts Wren's secret stress back as it was; B sets it to something else
      const [a, b] = [await cursed(true), await cursed(true)];
      await ok(a, "counter", "wren", "stress", "=4173");
      await ok(b, "counter", "wren", "stress", "=4180");
      for (const dir of [a, b]) await again(dir);
      const [va, vb] = [await views(a), await views(b)];
      for (const [i, v] of va.entries()) expect(vb[i]).toBe(v);
      expect(await last(a)).not.toMatch(/REROLL/);
      // the GM's view reads the truth: A only put back what the first curse did
      expect(await last(a, "--gm")).toMatch(/\[REROLL of r-\d+\]$/m);
      expect(await last(b, "--gm")).not.toMatch(/REROLL/);
    },
    180_000 * SLOW,
  );
  it(
    "an open counter put back by hand is still a re-roll for the party, as before",
    async () => {
      const dir = await cursed(false);
      await ok(dir, "counter", "wren", "stress", "=0");
      await again(dir);
      expect(await last(dir)).toMatch(/\[REROLL of r-\d+\]$/m);
    },
    60_000 * SLOW,
  );
  it(
    "the party's put-back reads the value it believed, not the one a GM-only check left",
    async () => {
      // T1: a GM-only curse first raises stress 0 to 1, so the party reads the curse as 0 to 2 and
      // the hand change as 2 to 1, which puts back nothing it saw
      const dir = await cursed(false, true);
      expect(await last(dir)).toMatch(/Wren stress 0 to 2/);
      await ok(dir, "counter", "wren", "stress", "=1");
      await again(dir);
      expect(await last(dir)).not.toMatch(/REROLL/);
      expect(await text(dir, "check")).not.toMatch(/REROLL/);
      // the GM's view: 2 to 1 put back what the curse did in the truth
      expect(await last(dir, "--gm")).toMatch(/\[REROLL of r-\d+\]$/m);
    },
    60_000 * SLOW,
  );
});

describe("P3-1: back after a gap, a view counts a round only by the orders it saw", () => {
  /**
   * The review's z7-round-rejoin.sh: Orla, Vask, a scarred man and Hollis fight at the old mill.
   * Wren sees the start and the turn pass to Vask, and walks off. Unseen, Vask leaves and joins
   * again after Hollis, while one turn (T1) or four (T2, into round 2) pass before and after it.
   */
  const rejoin = async (before: number, after: number) => {
    const dir = example();
    await ok(dir, "add", "npc", "Orla", "--id", "orla", "--at", "old-mill");
    await ok(dir, "add", "npc", "Vask", "--id", "vask", "--at", "old-mill");
    await ok(
      dir,
      "add",
      "npc",
      "Brannoc",
      "--id",
      "bran",
      "--at",
      "old-mill",
      "--shown-as",
      "a scarred man",
    );
    await bardoIn(dir, "setup", "done");
    await ok(dir, "session", "start");
    for (const who of ["hollis", "wren"])
      await ok(
        dir,
        "move",
        who,
        "--to",
        "old-mill",
        "--force",
        "--reason",
        "cut",
      );
    await ok(
      dir,
      "fight",
      "start",
      "orla",
      "vask",
      "bran",
      "hollis",
      "--order",
      "orla,vask,bran,hollis",
    );
    await ok(dir, "fight", "turn");
    await ok(
      dir,
      "move",
      "wren",
      "--to",
      "square",
      "--force",
      "--reason",
      "cut",
    );
    for (let i = 0; i < before; i++) await ok(dir, "fight", "turn");
    await ok(dir, "fight", "leave", "vask");
    await ok(dir, "fight", "join", "vask", "--after", "hollis");
    for (let i = 0; i < after; i++) await ok(dir, "fight", "turn");
    return dir;
  };
  it(
    "a leave and a join again behind the turn tell the party no round passed, however many did (z7)",
    async () => {
      const [t1, t2] = [await rejoin(1, 1), await rejoin(3, 2)];
      // the GM's: round 1 and round 2, both at Hollis's turn
      expect(await text(t1, "fight", "--gm")).toMatch(/Round 1: Hollis's turn/);
      expect(await text(t2, "fight", "--gm")).toMatch(/Round 2: Hollis's turn/);
      for (const dir of [t1, t2])
        await ok(
          dir,
          "move",
          "wren",
          "--to",
          "old-mill",
          "--force",
          "--reason",
          "cut",
        );
      await expectAlike(t1, t2);
      for (const dir of [t1, t2]) {
        expect(await text(dir, "fight")).toMatch(/^Round 1: Hollis's turn/);
        await ok(dir, "fight", "turn");
        expect(await last(dir, "--as", "wren")).toMatch(/Round 1: Vask's turn/);
      }
      await expectAlike(t1, t2);
    },
    180_000 * SLOW,
  );
});

describe("P3-2: a duration that ends because its holder left the fight says so, in every reply", () => {
  /** The review's z13-ended-wording.sh: Wren and Hollis fight at the inn, with durations in rounds. */
  const lit = async () => {
    const dir = example();
    await ok(dir, "add", "thing", "Lamp", "--id", "lamp", "--at", "wren");
    await ok(
      dir,
      "add",
      "thing",
      "Charm",
      "--id",
      "charm",
      "--at",
      "lantern-inn",
    );
    await bardoIn(dir, "setup", "done");
    await ok(dir, "fight", "start", "wren", "hollis", "--order", "wren,hollis");
    await ok(dir, "condition", "wren", "add", "dazed", "--for", "3r");
    await ok(dir, "condition", "lamp", "add", "lit", "--for", "3r");
    await ok(dir, "condition", "hollis", "add", "bleeding", "--for", "1r");
    await ok(dir, "condition", "charm", "add", "warm", "--for", "3r");
    return dir;
  };
  it(
    "a round that runs out reads as its time, a leave, a walk off and a give far off as out of the fight (z13)",
    async () => {
      const dir = await lit();
      await ok(dir, "fight", "turn");
      expect(await text(dir, "fight", "turn")).toContain(
        "Hollis is no longer bleeding (its time ran out).",
      );
      const leave = await text(dir, "fight", "leave", "wren");
      expect(leave).toContain("Wren is no longer dazed (out of the fight).");
      const walk = await text(dir, "move", "wren", "--to", "square");
      expect(walk).toContain("Lamp is no longer lit (out of the fight).");
      expect(walk).not.toContain("time ran out");
      const give = await text(
        dir,
        "give",
        "charm",
        "--to",
        "wren",
        "--force",
        "--reason",
        "fiat",
      );
      expect(give).toContain("Charm is no longer warm (out of the fight).");
      // a walk's JSON says why
      await ok(dir, "move", "wren", "--to", "lantern-inn");
      await ok(dir, "fight", "join", "wren");
      await ok(dir, "condition", "lamp", "add", "lit", "--for", "3r");
      await ok(dir, "fight", "leave", "wren");
      const back = await ok(dir, "move", "wren", "--to", "square");
      expect(back.data.ended).toEqual([
        { who: { id: "lamp", name: "Lamp" }, condition: "lit", cause: "out" },
      ]);
    },
    60_000 * SLOW,
  );
  it(
    "the fight's end reads as that, and a defeat as out of the fight",
    async () => {
      const dir = await lit();
      const end = await text(dir, "fight", "end");
      expect(end).toContain("Wren is no longer dazed (the fight ended).");
      expect(end).toContain("Lamp is no longer lit (the fight ended).");
      expect(end).not.toContain("time ran out");
      const fell = await lit();
      await ok(fell, "fight", "settings", "--defeat", "hp<=0");
      const r = await text(fell, "counter", "wren", "hp", "=0");
      expect(r).toContain("Wren is defeated and out of the fight.");
      expect(r).toContain("Wren is no longer dazed (out of the fight).");
    },
    60_000 * SLOW,
  );
  it(
    "a defeat by a check's effects says the same",
    async () => {
      const dir = await lit();
      await ok(dir, "fight", "settings", "--defeat", "hp<=0");
      await ok(
        dir,
        "rules",
        "add",
        "fell",
        "--roll",
        "1d20+10",
        "--band",
        "12+:hit",
        "--band=-11:miss",
        "--effect",
        "hit: target hp -99",
      );
      await ok(dir, "rules", "approve", "fell");
      const r = await text(
        dir,
        "roll",
        "--check",
        "fell",
        "--who",
        "hollis",
        "--target",
        "wren",
        "--reason",
        "a blow",
      );
      expect(r).toContain("Wren is no longer dazed (out of the fight).");
    },
    60_000 * SLOW,
  );
});

describe("P3-3: the guide says which forced reasons the party reads", () => {
  it("those on an event about a party character; every other, and every forced roll's, is the GM's", async () => {
    const guide = await text(example(), "guide", "--all");
    expect(guide).toContain(
      "The forced reasons the party does read are those on an event about a party character: a forced `move` or `give` of one of them, or a forced `fight start` or `fight join` with one of them in it, shows your `--reason` in their views (`[forced: <why>]`), so write there only what they may know. Every other forced reason, and that of every forced roll or check, whoever it is about, is yours alone.",
    );
    expect(guide).toContain(
      "it is flagged in history, and a party character's forced move shows your reason to the party, as their forced `give` and `fight join` do: write only what they may know.",
    );
    // P2-1: the party keys a forced roll on what it sees
    expect(guide).toContain(
      "those who see the roll read `[forced]`; their views key it for re-rolls on what they see, never on your reason",
    );
    // P3-2: the replies' words
    expect(guide).toContain(
      "A reply says why each ended: `(its time ran out)`, `(out of the fight)` or `(the fight ended)`.",
    );
  });
  it(
    "what the guide says a forced event shows is what it shows (a party character's forced move, give, start and join)",
    async () => {
      const dir = await apart();
      await ok(dir, "add", "npc", "Orla", "--id", "orla", "--at", "old-mill");
      await ok(
        dir,
        "move",
        "wren",
        "--to",
        "old-mill",
        "--force",
        "--reason",
        "the ward pulls",
      );
      expect(await last(dir)).toContain("[forced: the ward pulls]");
      await ok(
        dir,
        "give",
        "brass-key",
        "--to",
        "tamsin",
        "--force",
        "--reason",
        "it appears",
      );
      expect(await last(dir)).toContain("[forced] (it appears)");
      await ok(
        dir,
        "fight",
        "start",
        "wren",
        "orla",
        "--force",
        "--reason",
        "an ambush",
      );
      expect(await last(dir)).toContain("[forced: an ambush]");
      await ok(
        dir,
        "fight",
        "join",
        "tamsin",
        "--force",
        "--reason",
        "she runs in",
      );
      expect(await last(dir)).toContain("[forced: she runs in]");
    },
    60_000 * SLOW,
  );
});
