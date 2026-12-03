// The findings of the review of the tenth M10 fix round, each pinned. A forced roll's reason is
// the GM's note, whoever it is about; a thing's or place's duration in rounds ends when it stops
// taking part in the fight; a view's round number goes up when the order comes round again; a
// time advance's reason is the GM's note.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { bardoBin, bardoIn, cleanup, copyExample } from "./helpers.ts";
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
  it(
    "a forced plain roll in front of the party about a far party character reads [forced] (the review's k3-forced-far-roll.sh)",
    async () => {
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
        /^\d+ roll: hollis rolled 1d20 about Wren = \d+ \[forced\]$/,
      );
      expect(await last(a, "--as", "tamsin")).toMatch(/\[forced\]$/);
      expect(await last(a, "--gm")).toContain(`(${NOTES[0]})`);
    },
    120_000 * SLOW,
  );
  it(
    "a forced check whose effects reach a far party character reads [forced] in every view, hers too (the review's k13-forced-check-target.sh)",
    async () => {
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
      // each view names only whom its characters perceive (m10-fixes-14): Wren, at the square, does
      // not perceive Hollis, and Tamsin, at the inn, does not perceive Wren
      expect(await last(a)).toMatch(
        /hollis rolled curse \(1d20\+10\) about Wren = \d+: hit; Wren stress 0 to 1 \[forced\]$/,
      );
      expect(await last(a, "--as", "wren")).toMatch(
        /someone rolled curse \(1d20\+10\) about Wren = \d+: hit; Wren stress 0 to 1 \[forced\]$/,
      );
      expect(await last(a, "--as", "tamsin")).toMatch(
        /hollis rolled curse \(1d20\+10\) = \d+: hit \[forced\]$/,
      );
      expect(await last(a, "--gm")).toContain(`(${NOTES[0]})`);
    },
    120_000 * SLOW,
  );
  it(
    "a party character's own forced roll and forced check keep the reason out of history, --rolls and the draft",
    async () => {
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
      expect(rolls).toMatch(/tamsin 1d20 about Hollis = \d+ \[forced\]/);
      expect(rolls).toMatch(/wren 2d6\+WITS about Tamsin = \d+ \[forced\]/);
      expect(await text(a, "history", "--rolls", "--gm")).toContain(NOTES[0]);
    },
    120_000 * SLOW,
  );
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
      /hollis rolled 1d20 about Tamsin = \d+ \(does Hollis notice Tamsin\)$/,
    );
  });
  it("the guide says a forced roll's reason is the GM's, whoever the target is", async () => {
    const guide = await text(example(), "guide", "--all");
    expect(guide).toContain(
      'unless `--force --reason "<why>"`. The reason of any forced roll or check is yours, whoever it is about: no player view shows it, and those who see the roll read `[forced]`',
    );
  });
});

const stateOf = (dir: string) =>
  JSON.parse(readFileSync(join(dir, ".bardo/state.json"), "utf8")) as {
    clock: number;
    timers?: { holder: string; condition: string; round?: number }[];
  };
/** The second twin's fight runs `n` turns no party member sees; the first passes the same minutes. */
const farTurns = async (a: string, b: string, n: number) => {
  for (let k = 0; k < n; k++) {
    const before = stateOf(b).clock;
    await ok(b, "fight", "turn");
    const spent = stateOf(b).clock - before;
    if (spent > 0) await ok(a, "time", "advance", `${spent}m`);
  }
};
const roundsOf = (dir: string, holder: string) =>
  (stateOf(dir).timers ?? []).filter(
    (t) => t.holder === holder && t.round !== undefined,
  );

/** Wren walks in on Orla's fight with a scarred man at the old mill, her lamp in hand (k2-away-timers.sh). */
const walkIn = async () => {
  const dir = example();
  await ok(dir, "add", "npc", "Orla", "--id", "orla", "--at", "old-mill");
  await ok(
    dir,
    "add",
    "npc",
    "Vask",
    "--id",
    "scar",
    "--at",
    "old-mill",
    "--shown-as",
    "a scarred man",
  );
  await ok(dir, "add", "thing", "Lamp", "--id", "lamp", "--at", "wren");
  await ok(dir, "fight", "settings", "--round", "1m");
  await bardoIn(dir, "setup", "done");
  await ok(dir, "session", "start");
  await ok(
    dir,
    "move",
    "wren",
    "--to",
    "old-mill",
    "--force",
    "--reason",
    "in",
  );
  await ok(dir, "fight", "start", "orla", "scar");
  await ok(dir, "condition", "orla", "add", "dazed", "--for", "2r");
  await ok(dir, "condition", "old-mill", "add", "smoky", "--for", "2r");
  await ok(dir, "condition", "lamp", "add", "glowing", "--for", "2r");
  return dir;
};
/** Wren, Hollis and Vask fight at the inn, Wren's lamp lit and Wren dazed for 3 rounds (k2b-leaver-lamp.sh). */
const innFight = async () => {
  const dir = example();
  await ok(dir, "add", "npc", "Vask", "--id", "vask", "--at", "lantern-inn");
  await ok(dir, "add", "npc", "Orla", "--id", "orla", "--at", "old-mill");
  await ok(dir, "add", "thing", "Lamp", "--id", "lamp", "--at", "wren");
  await ok(dir, "fight", "settings", "--round", "1m");
  await bardoIn(dir, "setup", "done");
  await ok(dir, "session", "start");
  await ok(
    dir,
    "fight",
    "start",
    "wren",
    "hollis",
    "vask",
    "--order",
    "wren,hollis,vask",
  );
  await ok(dir, "condition", "lamp", "add", "lit", "--for", "3r");
  await ok(dir, "condition", "wren", "add", "dazed", "--for", "3r");
  return dir;
};

describe("P2-1: a duration in rounds ends when its holder stops taking part in the fight, whatever its kind", () => {
  it(
    "a thing carried away from the fight's place: its light ends in the walk, and the far rounds after it end nothing (the review's k2-away-timers.sh)",
    async () => {
      const [a, b] = [await walkIn(), await walkIn()];
      for (const dir of [a, b])
        await ok(
          dir,
          "move",
          "wren",
          "--to",
          "square",
          "--force",
          "--reason",
          "out",
        );
      for (const v of [[], ["--as", "wren"], ["--gm"]])
        expect(await last(a, ...v)).toMatch(/; Lamp is no longer glowing$/);
      expect(roundsOf(a, "lamp")).toEqual([]);
      // the fight's place and those in it keep theirs
      expect(roundsOf(a, "old-mill")).toHaveLength(1);
      expect(roundsOf(a, "orla")).toHaveLength(1);
      await farTurns(a, b, 4);
      await expectAlike(a, b);
    },
    120_000 * SLOW,
  );
  it(
    "a thing carried off on a journey: its light ends in the journey",
    async () => {
      const dir = await walkIn();
      await ok(dir, "travel", "wren", "--to", "ford");
      expect(await last(dir, "--as", "wren")).toMatch(
        /; Lamp is no longer glowing$/,
      );
      expect(roundsOf(dir, "lamp")).toEqual([]);
      expect(roundsOf(dir, "old-mill")).toHaveLength(1);
    },
    60_000 * SLOW,
  );
  it(
    "a thing whose carrier left the fight takes part while it is at the fight's place, and stops when carried off (the review's k2b-leaver-lamp.sh)",
    async () => {
      const [a, b] = [await innFight(), await innFight()];
      for (const dir of [a, b]) {
        expect((await ok(dir, "fight", "leave", "wren")).data).toBeDefined();
        expect(await last(dir)).toMatch(
          /Wren left the fight; Wren is no longer dazed$/,
        );
        expect(roundsOf(dir, "lamp")).toHaveLength(1);
        await ok(
          dir,
          "move",
          "wren",
          "tamsin",
          "--to",
          "square",
          "--force",
          "--reason",
          "cut",
        );
        expect(await last(dir)).toMatch(/; Lamp is no longer lit$/);
      }
      await farTurns(a, b, 8);
      await expectAlike(a, b);
    },
    120_000 * SLOW,
  );
  it(
    "a place whose last combatant leaves it: by walking off, and by leaving the fight",
    async () => {
      const walk = await innFight();
      await ok(walk, "condition", "lantern-inn", "add", "smoky", "--for", "3r");
      await ok(
        walk,
        "move",
        "wren",
        "hollis",
        "vask",
        "--to",
        "square",
        "--force",
        "--reason",
        "the fight spills out",
      );
      // Tamsin, who stays, sees the smoke clear; the lamp goes with Wren into the fight
      expect(await last(walk, "--as", "tamsin")).toMatch(
        /Wren, Hollis and Vask leave\. The Lantern Inn is no longer smoky\.$/,
      );
      expect(await last(walk, "--gm")).toMatch(
        /; The Lantern Inn is no longer smoky$/,
      );
      expect(roundsOf(walk, "lamp")).toHaveLength(1);
      const leave = await innFight();
      await ok(
        leave,
        "condition",
        "lantern-inn",
        "add",
        "smoky",
        "--for",
        "3r",
      );
      await ok(leave, "fight", "leave", "hollis");
      await ok(leave, "fight", "leave", "vask");
      expect(roundsOf(leave, "lantern-inn")).toHaveLength(1);
      await ok(leave, "fight", "leave", "wren");
      expect(await last(leave, "--as", "tamsin")).toMatch(
        /Wren left the fight; .*The Lantern Inn is no longer smoky/,
      );
      expect(roundsOf(leave, "lantern-inn")).toEqual([]);
    },
    60_000 * SLOW,
  );
  it(
    "a place whose last combatant is defeated, by hand and by a check's effects",
    async () => {
      for (const how of ["counter", "check"] as const) {
        const dir = await innFight();
        await ok(dir, "fight", "settings", "--defeat", "hp<=0");
        await ok(
          dir,
          "rules",
          "add",
          "smite",
          "--roll",
          "1d6",
          "--band",
          "4+:hit",
          "--band=-3:graze",
          "--effect",
          "hit: target hp -20",
          "--effect",
          "graze: target hp -20",
        );
        await ok(dir, "rules", "approve", "smite");
        await ok(
          dir,
          "condition",
          "lantern-inn",
          "add",
          "smoky",
          "--for",
          "3r",
        );
        await ok(dir, "fight", "leave", "hollis");
        await ok(dir, "fight", "leave", "vask");
        if (how === "counter") await ok(dir, "counter", "wren", "hp", "=0");
        else
          await ok(
            dir,
            "roll",
            "--check",
            "smite",
            "--who",
            "hollis",
            "--target",
            "wren",
            "--reason",
            "a blow",
          );
        expect(await last(dir, "--as", "tamsin"), how).toMatch(
          /Wren is defeated and out of the fight.*; The Lantern Inn is no longer smoky/,
        );
        expect(roundsOf(dir, "lantern-inn"), how).toEqual([]);
      }
    },
    60_000 * SLOW,
  );
  it(
    "a thing given away from the fight: handed to a bystander there, it takes part; given far off, it stops",
    async () => {
      const dir = await innFight();
      await ok(dir, "give", "lamp", "--to", "tamsin");
      expect(roundsOf(dir, "lamp")).toHaveLength(1);
      await ok(
        dir,
        "give",
        "lamp",
        "--to",
        "orla",
        "--force",
        "--reason",
        "fiat",
      );
      expect(await last(dir, "--gm")).toMatch(/; Lamp is no longer lit$/);
      expect(roundsOf(dir, "lamp")).toEqual([]);
    },
    60_000 * SLOW,
  );
  it(
    "a thing given by story fiat to someone far off: those who see it there see its time end",
    async () => {
      const dir = await innFight();
      await ok(
        dir,
        "move",
        "tamsin",
        "--to",
        "square",
        "--force",
        "--reason",
        "cut",
      );
      await ok(
        dir,
        "give",
        "lamp",
        "--to",
        "tamsin",
        "--force",
        "--reason",
        "fiat",
      );
      expect(await last(dir, "--as", "tamsin")).toMatch(
        /Lamp went to Tamsin \[forced\] \(fiat\); Lamp is no longer lit$/,
      );
      const reply = await ok(dir, "undo");
      expect(reply.data).toBeDefined();
      expect(roundsOf(dir, "lamp")).toHaveLength(1);
    },
    60_000 * SLOW,
  );
  it(
    "a routine that walks the last combatants off in a time advance, or in a round, takes the place out",
    async () => {
      for (const how of ["time", "round"] as const) {
        const dir = example();
        await ok(
          dir,
          "add",
          "npc",
          "Vask",
          "--id",
          "vask",
          "--at",
          "lantern-inn",
        );
        for (const id of ["hollis", "vask"])
          await ok(
            dir,
            "world",
            "routine",
            id,
            "--home",
            "square",
            "--slot",
            "00:00-00:05 lantern-inn",
          );
        if (how === "round")
          await ok(dir, "fight", "settings", "--round", "5m");
        await bardoIn(dir, "setup", "done");
        await ok(dir, "session", "start");
        await ok(
          dir,
          "fight",
          "start",
          "hollis",
          "vask",
          "--order",
          "hollis,vask",
        );
        await ok(
          dir,
          "condition",
          "lantern-inn",
          "add",
          "smoky",
          "--for",
          "3r",
        );
        if (how === "time") await ok(dir, "time", "advance", "10m");
        else {
          await ok(dir, "fight", "turn");
          expect(roundsOf(dir, "lantern-inn"), how).toHaveLength(1);
          // round 2 runs the clock to 00:05, when both walk to the square
          await ok(dir, "fight", "turn");
        }
        expect(await last(dir, "--as", "wren"), how).toMatch(
          /; The Lantern Inn is no longer smoky$/,
        );
        expect(roundsOf(dir, "lantern-inn"), how).toEqual([]);
      }
    },
    60_000 * SLOW,
  );
  it(
    "undo of the event that took the holder out brings its duration back",
    async () => {
      const dir = await walkIn();
      const before = stateOf(dir).timers;
      const scene = await text(dir, "scene", "--as", "wren");
      await ok(
        dir,
        "move",
        "wren",
        "--to",
        "square",
        "--force",
        "--reason",
        "out",
      );
      expect(roundsOf(dir, "lamp")).toEqual([]);
      await ok(dir, "undo");
      expect(stateOf(dir).timers).toEqual(before);
      expect(await text(dir, "scene", "--as", "wren")).toBe(scene);
    },
    60_000 * SLOW,
  );
  it("the guide says so", async () => {
    const guide = await text(example(), "guide", "--all");
    expect(guide).toContain(
      "A duration in rounds belongs to the fight: it ends with its rounds, with the fight, or in the event that takes its holder out of it (a person leaves the fight or is defeated; a thing is no longer at a place where someone in the fight stands, nor carried by someone in it: someone outside the fight carries it away or is given it elsewhere, the one carrying it leaves the fight while standing elsewhere, or the last one in the fight where it lies walks off; no one in the fight stands at a place any more), which says so to those who see the holder.",
    );
  });
});

describe("the guide says the round rule", () => {
  it("a view's round goes up when it can tell a new one began", async () => {
    expect(await text(example(), "guide", "--all")).toContain(
      "their round goes up when what they saw tells them a new one began (they see the turn pass into a new round, or come back to find it with someone earlier in the order than the last turn they saw). After leaves and joins again that they did not see, their count can differ from the fight's own by a round, ahead or behind: that is what they saw, not a fault. A line they read keeps the count it had",
    );
  });
});

describe("P3-1: a view's round goes up when it can tell the order came round, so it never reads one round twice", () => {
  /** Wren sees Orla's and the scarred man's turns in round 1, walks out, and one turn passes unseen. */
  const wrapped = async () => {
    const dir = example();
    await ok(dir, "add", "npc", "Orla", "--id", "orla", "--at", "old-mill");
    await ok(
      dir,
      "add",
      "npc",
      "Vask",
      "--id",
      "scar",
      "--at",
      "old-mill",
      "--shown-as",
      "a scarred man",
    );
    await ok(dir, "fight", "settings", "--round", "1m");
    await bardoIn(dir, "setup", "done");
    await ok(dir, "session", "start");
    await ok(
      dir,
      "move",
      "wren",
      "--to",
      "old-mill",
      "--force",
      "--reason",
      "in",
    );
    await ok(dir, "fight", "start", "orla", "scar", "--order", "orla,scar");
    await ok(dir, "fight", "turn");
    await ok(
      dir,
      "move",
      "wren",
      "--to",
      "square",
      "--force",
      "--reason",
      "out",
    );
    return dir;
  };
  it(
    "back to an earlier turn in the order, the fight and the next turn read the next round (the review's k6-count-wrap.sh)",
    async () => {
      const dir = await wrapped();
      await ok(dir, "fight", "turn");
      await ok(
        dir,
        "move",
        "wren",
        "--to",
        "old-mill",
        "--force",
        "--reason",
        "in",
      );
      const lines = await text(dir, "history", "-n", "300", "--as", "wren");
      expect(lines).toMatch(/Round 1: Orla's turn/);
      expect(lines).toMatch(/Round 1: a scarred man's turn/);
      expect(await text(dir, "fight")).toMatch(/^Round 2: Orla's turn/);
      await ok(dir, "fight", "turn");
      const after = await text(dir, "history", "-n", "300", "--as", "wren");
      expect(after).toMatch(/Round 2: a scarred man's turn$/m);
      expect(after.match(/Round 1: a scarred man's turn/g)).toHaveLength(1);
      await ok(dir, "fight", "end");
      expect(await last(dir, "--as", "wren")).toMatch(
        /Fight ended after 2 round\(s\), 2 turn\(s\)/,
      );
      // the GM counts the truth: two rounds, three turns
      expect(await last(dir, "--gm")).toMatch(
        /after 2 round\(s\), 3 turn\(s\)/,
      );
    },
    60_000 * SLOW,
  );
  it(
    "back to the same turn after whole rounds reads as a fight that sat still: no round is counted that the view could not tell",
    async () => {
      const [a, b] = [await wrapped(), await wrapped()];
      // the second runs two whole rounds while Wren is away; the first passes the same minutes
      await farTurns(a, b, 4);
      for (const dir of [a, b]) {
        await ok(
          dir,
          "move",
          "wren",
          "--to",
          "old-mill",
          "--force",
          "--reason",
          "in",
        );
        expect(await text(dir, "fight")).toMatch(
          /^Round 1: a scarred man's turn/,
        );
        await ok(dir, "fight", "turn");
        expect(await last(dir, "--as", "wren")).toMatch(/Round 2: Orla's turn/);
      }
      await expectAlike(a, b);
    },
    120_000 * SLOW,
  );
});

describe("P3-2: time advance --reason is the GM's note", () => {
  const resting = async () => {
    const dir = example();
    await bardoIn(dir, "setup", "done");
    await ok(dir, "session", "start");
    await ok(dir, "condition", "tamsin", "add", "dazed", "--for", "10m");
    return dir;
  };
  it(
    "a time advance with a reason reads, in every player view, as one without (the review's k11-time-reason.sh)",
    async () => {
      const [a, b] = [await resting(), await resting()];
      await ok(a, "time", "advance", "10m", "--reason", NOTES[0]);
      await ok(b, "time", "advance", "10m");
      await expectAlike(a, b);
      expect(await last(a)).toMatch(
        /^\d+ time: Time passed: 10m, to [^()]+ \(Spring\); Tamsin is no longer dazed$/,
      );
      expect(await last(a, "--gm")).toContain(`(${NOTES[0]})`);
    },
    120_000 * SLOW,
  );
  it("an event stored with its reason in the summary, as main wrote it, shows none", async () => {
    const dir = await resting();
    await ok(dir, "time", "advance", "5m", "--reason", "they rest by the fire");
    const stored = readFileSync(join(dir, ".bardo/events.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map(
        (l) => JSON.parse(l) as { summary: string; data: { reason?: unknown } },
      )
      .at(-1);
    expect(stored?.summary).toMatch(/\(they rest by the fire\)$/);
    expect(stored?.data.reason).toBe("they rest by the fire");
    for (const v of [[], ["--as", "wren"], ["--as", "tamsin"]])
      expect(await last(dir, ...v)).not.toMatch(/fire/);
  });
  it("the guide says the agent narrates the time and its reason is its own note", async () => {
    const guide = await text(example(), "guide", "--all");
    expect(guide).toContain(
      "The reason is for you alone: no player view shows it, and every one reads `Time passed: <span>, to <clock>`, so narrate the time passing yourself.",
    );
  });
});

describe("P3-3: the guide says a fight's notes are public, and calls a hidden reason plainly", () => {
  it("fight turn --note and fight end --note are seen by everyone who sees the fight", async () => {
    const guide = await text(example(), "guide", "--all");
    expect(guide).toContain(
      '`fight turn --note "<what happened>"` and `fight end --note` are not yours alone: everyone who sees the fight reads them, so write only what they saw happen.',
    );
    expect(guide).toContain("`turn [--note] [--gm-reply]\\|join");
    expect(guide).toContain("\\|leave\\|end [--note]`");
    // a hidden --reason is never called a note
    expect(guide).not.toMatch(/your note/);
    expect(guide).toContain(
      "a `give`, a `move`) is for you alone: no player view shows it, and a forced one reads `[forced]`.",
    );
    expect(guide).toContain(
      "The reason is for you alone: no player view shows it",
    );
  });
  it("the flags' help says so", async () => {
    for (const cmd of ["turn", "end"]) {
      const help = bardoBin(example(), ["fight", cmd, "--help"]);
      expect(help.stdout, cmd).toMatch(/everyone who sees the fight reads it/);
    }
  });
});
