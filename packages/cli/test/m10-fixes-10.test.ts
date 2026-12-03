// The findings of the review of the ninth M10 fix round, each pinned. The GM's reason on a forced
// fight start or join about no party character is the GM's note; a player view counts only the
// rounds and turns it was shown; a duration in rounds needs a fight its holder takes part in.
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
const refused = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args, "--json");
  expect(r.json?.ok, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(false);
  return r.json as unknown as {
    error: { code: string; message: string; hint?: string };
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

/** Every player view, in text and --json, and searches for the words the twins differ in. */
const PLAYER_VIEWS = [
  ["history", "-n", "300"],
  ["history", "-n", "300", "--as", "wren"],
  ["history", "-n", "300", "--as", "tamsin"],
  ["history", "--rolls", "-n", "300"],
  ["scene"],
  ["scene", "--as", "wren"],
  ["scene", "--as", "tamsin"],
  ["check"],
  ["fight"],
  ["brief"],
  ["brief", "--long"],
  ["brief", "--for", "tamsin", "--long"],
  ["session", "draft"],
  ["search", "orla"],
  ["search", "vask"],
  ["search", "abbot"],
  ["search", "blade"],
  ["search", "knife"],
  ["search", "forced"],
  ["search", "round"],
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
};

/** Orla and Vask at the old mill, far from the party at the inn. */
const millFolk = async () => {
  const dir = example();
  await ok(dir, "add", "npc", "Orla", "--id", "orla", "--at", "old-mill");
  await ok(dir, "add", "npc", "Vask", "--id", "vask", "--at", "old-mill");
  await bardoIn(dir, "setup", "done");
  await ok(dir, "session", "start");
  return dir;
};

describe("P1-1: the GM's reason on a forced fight start or join about no party character is the GM's note", () => {
  it(
    "a forced join of an NPC reads [forced] and no reason, in every player view and search",
    async () => {
      // the review's j1-forced-reason.sh: Vask brought in from the old mill by story fiat
      const twin = async (reason: string) => {
        const dir = await millFolk();
        await ok(
          dir,
          "fight",
          "start",
          "wren",
          "hollis",
          "--order",
          "wren,hollis",
        );
        await ok(dir, "fight", "join", "vask", "--force", "--reason", reason);
        return dir;
      };
      const a = await twin("the abbot's second blade");
      const b = await twin("a hired knife from the ford");
      await expectAlike(a, b);
      for (const view of [[], ["--as", "wren"], ["--as", "tamsin"]])
        expect(await text(a, "history", "-n", "1", ...view)).toMatch(
          /^\d+ fight: \[forced\] Vask joined the fight$/m,
        );
      expect(await text(a, "search", "abbot")).not.toMatch(/abbot/);
      // the GM keeps the note
      expect(await text(a, "history", "--gm", "-n", "1")).toMatch(
        /\[forced: the abbot's second blade\] Vask joined the fight/,
      );
      // and the undo's reply reads the line as the view showed it
      const [ua, ub] = [await text(a, "undo"), await text(b, "undo")];
      expect(norm(ua)).toBe(norm(ub));
      expect(ua).toMatch(/\[forced\] Vask joined the fight/);
      await expectAlike(a, b);
    },
    120_000 * SLOW,
  );
  it(
    "a forced start of NPCs alone in front of the party reads [forced] and no reason",
    async () => {
      const twin = async (reason: string) => {
        const dir = await millFolk();
        await ok(
          dir,
          "fight",
          "start",
          "hollis",
          "orla",
          "--force",
          "--reason",
          reason,
        );
        return dir;
      };
      const a = await twin("the abbot sent Orla");
      const b = await twin("a knife for hire from the ford");
      await expectAlike(a, b);
      expect(await text(a, "history", "-n", "1")).toMatch(
        /^\d+ fight: \[forced\] Fight started: Hollis, Orla\. Round 1: Hollis's turn$/m,
      );
      expect(await text(a, "history", "--gm", "-n", "1")).toMatch(
        /\[forced: the abbot sent Orla\]/,
      );
    },
    120_000 * SLOW,
  );
  it("a forced start with a party character in it keeps the reason, as every event about the party does", async () => {
    const dir = await millFolk();
    await ok(
      dir,
      "fight",
      "start",
      "wren",
      "orla",
      "--force",
      "--reason",
      "Orla's ambush",
    );
    expect(await text(dir, "history", "-n", "1")).toMatch(
      /\[forced: Orla's ambush\] Fight started: Wren, Orla/,
    );
  });
});

describe("P3-4: a --reason without --force is recorded as move's and give's are", () => {
  it("fight join --reason is the GM's note for an NPC and the party's for a party character", async () => {
    // the review's j2-join-reason.sh
    const dir = await millFolk();
    await ok(dir, "fight", "start", "wren", "hollis", "--order", "wren,hollis");
    await ok(dir, "fight", "leave", "hollis");
    const r = await ok(
      dir,
      "fight",
      "join",
      "hollis",
      "--reason",
      "drawn in by the noise",
    );
    expect(JSON.stringify(r.data)).not.toMatch(/drawn in/);
    expect(await text(dir, "history", "--gm", "-n", "1")).toMatch(
      /^\d+ fight: Hollis joined the fight \(drawn in by the noise\)$/m,
    );
    for (const view of [[], ["--as", "wren"], ["--as", "tamsin"]])
      expect(await text(dir, "history", "-n", "1", ...view)).toMatch(
        /^\d+ fight: Hollis joined the fight$/m,
      );
    await ok(
      dir,
      "fight",
      "join",
      "tamsin",
      "--reason",
      "she hears Wren shout",
    );
    expect(await text(dir, "history", "-n", "1")).toMatch(
      /^\d+ fight: Tamsin joined the fight \(she hears Wren shout\)$/m,
    );
  });
  it("fight start --reason without --force is kept the same way", async () => {
    const dir = await millFolk();
    await ok(
      dir,
      "fight",
      "start",
      "wren",
      "hollis",
      "--order",
      "wren,hollis",
      "--reason",
      "a spilled drink",
    );
    expect(await text(dir, "history", "-n", "1")).toMatch(
      /^\d+ fight: Fight started: Wren, Hollis\. Round 1: Wren's turn \(a spilled drink\)$/m,
    );
    const npcs = await millFolk();
    await ok(
      npcs,
      "fight",
      "start",
      "hollis",
      "hooded-pilgrim",
      "--reason",
      "an old grudge",
    );
    expect(await text(npcs, "history", "--gm", "-n", "1")).toMatch(
      /\(an old grudge\)/,
    );
    expect(await text(npcs, "history", "-n", "1")).not.toMatch(/grudge/);
  });
});

describe("the guide says what a reason shows", () => {
  it("a forced start or join about NPCs, and the time advance's reason", async () => {
    const guide = await text(example(), "guide", "--all");
    expect(guide).toContain(
      "a `fight start` of NPCs alone, a `fight join` or `fight leave` of an NPC, a `give`, a `move`) is for you alone: no player view shows it, and a forced one reads `[forced]`.",
    );
    expect(guide).toContain(
      "The reason is for you alone: no player view shows it",
    );
    expect(guide).toContain("join [--side] [--reason] [--force --reason]");
  });
});

/** Orla and a scarred man at the old mill, far from the party at the inn; rounds of 1m, unless not. */
const mill = async (clock = true) => {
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
  if (clock) await ok(dir, "fight", "settings", "--round", "1m");
  await bardoIn(dir, "setup", "done");
  await ok(dir, "session", "start");
  return dir;
};
const cut = (dir: string, to: string) =>
  ok(dir, "move", "wren", "--to", to, "--force", "--reason", "scene cut");

describe("P2: a player view counts only the rounds and turns it was shown", () => {
  it(
    "rounds that ran while the viewer was away do not count (the review's f1-away-rounds.sh)",
    async () => {
      const twin = async (away: boolean) => {
        const dir = await mill();
        await cut(dir, "old-mill");
        await ok(dir, "fight", "start", "orla", "scar", "--order", "orla,scar");
        await ok(dir, "fight", "turn");
        await cut(dir, "square");
        // three rounds unseen in one twin, the same three minutes passed in the other
        if (away) for (let i = 0; i < 6; i++) await ok(dir, "fight", "turn");
        else for (let i = 0; i < 3; i++) await ok(dir, "time", "advance", "1m");
        await cut(dir, "old-mill");
        return dir;
      };
      const [a, b] = [await twin(true), await twin(false)];
      await expectAlike(a, b);
      expect(await text(a, "fight")).toMatch(
        /^Round 1: a scarred man's turn\./,
      );
      const fa = await ok(a, "fight");
      expect([fa.data.round, fa.data.turns]).toEqual([1, 1]);
      const [ta, tb] = [
        await text(a, "fight", "turn"),
        await text(b, "fight", "turn"),
      ];
      expect(norm(ta)).toBe(norm(tb));
      const [ea, eb] = [
        await text(a, "fight", "end"),
        await text(b, "fight", "end"),
      ];
      expect(norm(ea)).toBe(norm(eb));
      await expectAlike(a, b);
      expect(await text(a, "history", "-n", "2")).toMatch(
        /Round 2: Orla's turn[^\n]*\n\d+ fight: Fight ended after 2 round\(s\), 2 turn\(s\)/,
      );
      // the GM keeps the fight's own count
      expect(await text(a, "history", "--gm", "-n", "1")).toMatch(
        /Fight ended after 5 round\(s\), 8 turn\(s\)/,
      );
    },
    180_000 * SLOW,
  );
  it(
    "an undone event keeps the count it was shown with, and gives no sight (the review's f3-undone-sight.sh)",
    async () => {
      const twin = async (farTurns: number) => {
        const dir = await mill(false);
        await ok(dir, "fight", "start", "orla", "scar", "--order", "orla,scar");
        for (let i = 0; i < farTurns; i++) await ok(dir, "fight", "turn");
        await cut(dir, "old-mill");
        await ok(dir, "fight", "turn");
        await ok(dir, "fight", "end");
        return dir;
      };
      const [a, b] = [await twin(4), await twin(0)];
      await expectAlike(a, b);
      const read = await text(a, "history", "-n", "2");
      expect(read).toMatch(/Round 1: a scarred man's turn/);
      expect(read).toMatch(/Fight ended after 1 round\(s\), 1 turn\(s\)/);
      for (const step of [0, 1]) {
        const [ua, ub] = [await text(a, "undo"), await text(b, "undo")];
        expect(norm(ua), `undo ${step}`).toBe(norm(ub));
        await expectAlike(a, b);
      }
      // nothing rewrote a line the party had read: each reads as it did, marked undone
      const after = await text(a, "history", "-n", "4");
      expect(after).toMatch(/Round 1: a scarred man's turn[^\n]*\[undone\]/);
      expect(after).toMatch(
        /Fight ended after 1 round\(s\), 1 turn\(s\)[^\n]*\[undone\]/,
      );
      expect(after).toMatch(
        /Undid event \d+: Fight ended after 1 round\(s\), 1 turn\(s\)/,
      );
      expect(after).not.toMatch(/Round 3|3 round/);
      // the fight runs on, and the party, still there, counts it from its first round again
      expect(await text(a, "fight")).toMatch(/^Round 1: /);
    },
    180_000 * SLOW,
  );
  it("a turn the view saw and the GM undid gives no sight to the next one", async () => {
    const dir = example();
    await bardoIn(dir, "setup", "done");
    await ok(dir, "fight", "start", "wren", "hollis", "--order", "wren,hollis");
    await ok(dir, "fight", "turn");
    await ok(dir, "fight", "turn");
    expect(await text(dir, "history", "-n", "1")).toMatch(
      /Round 2: Wren's turn/,
    );
    await ok(dir, "undo");
    await ok(dir, "fight", "turn");
    expect(await text(dir, "history", "-n", "1")).toMatch(
      /Round 2: Wren's turn/,
    );
    await ok(dir, "fight", "end");
    expect(await text(dir, "history", "-n", "1")).toMatch(
      /Fight ended after 2 round\(s\), 2 turn\(s\)/,
    );
  });
});

describe("P2-3: a duration in rounds needs a fight its holder takes part in", () => {
  /** The party's own fight at the inn: Wren against Hollis; the brass key in Wren's hands. */
  const innFight = async () => {
    const dir = await millFolk();
    await ok(
      dir,
      "add",
      "thing",
      "Pewter Cup",
      "--id",
      "cup",
      "--at",
      "lantern-inn",
    );
    await ok(
      dir,
      "give",
      "brass-key",
      "--to",
      "wren",
      "--force",
      "--reason",
      "found it",
    );
    await ok(dir, "fight", "start", "wren", "hollis", "--order", "wren,hollis");
    return dir;
  };
  it("a place takes part in a fight held there, a thing in one where it lies or its carrier fights (the review's c1-rounds-place.sh)", async () => {
    const dir = await innFight();
    await ok(dir, "condition", "lantern-inn", "add", "on-fire", "--for", "3r");
    await ok(dir, "condition", "brass-key", "add", "glowing", "--for", "2r");
    await ok(dir, "condition", "cup", "add", "rattling", "--for", "1r");
    // the fight's end ends them, as every condition lasting its rounds
    await ok(dir, "fight", "end");
    const end = await text(dir, "history", "--gm", "-n", "1");
    expect(end).toMatch(/The Lantern Inn is no longer on-fire/);
    expect(end).toMatch(/Brass Key is no longer glowing/);
    expect(end).toMatch(/Pewter Cup is no longer rattling/);
  });
  it("a holder the party's fight does not involve is refused, with a hint that can be followed", async () => {
    const dir = await innFight();
    const place = await refused(
      dir,
      "condition",
      "old-mill",
      "add",
      "burning",
      "--for",
      "2r",
    );
    expect(place.error.code).toBe("NOT_IN_FIGHT");
    expect(place.error.message).toMatch(
      /“old-mill” takes no part in the running fight/,
    );
    expect(place.error.hint).toMatch(/clock duration/);
    // a thing lying far off, carried by no one in it
    await ok(
      dir,
      "add",
      "thing",
      "Old Rope",
      "--id",
      "rope",
      "--at",
      "old-mill",
    );
    const thing = await refused(
      dir,
      "condition",
      "rope",
      "add",
      "frayed",
      "--for",
      "2r",
    );
    expect(thing.error.code).toBe("NOT_IN_FIGHT");
    expect(thing.error.hint).toMatch(/clock duration/);
    // Hollis stands there but is out of it: the hint brings him in
    await ok(dir, "fight", "leave", "hollis");
    await ok(dir, "fight", "join", "tamsin");
    const person = await refused(
      dir,
      "condition",
      "hollis",
      "add",
      "dazed",
      "--for",
      "2r",
    );
    expect(person.error.code).toBe("NOT_IN_FIGHT");
    expect(person.error.hint).toMatch(/bardo fight join hollis/);
    await ok(dir, "fight", "join", "hollis");
    await ok(dir, "condition", "hollis", "add", "dazed", "--for", "2r");
  });
  it(
    "where the party's views show no fight, the refusal reads alike whether none runs or one runs far off",
    async () => {
      const twin = async (far: boolean) => {
        const dir = await millFolk();
        if (far)
          await ok(
            dir,
            "fight",
            "start",
            "orla",
            "vask",
            "--order",
            "orla,vask",
          );
        return dir;
      };
      const [a, b] = [await twin(true), await twin(false)];
      for (const holder of ["lantern-inn", "wren", "hollis"]) {
        const [ra, rb] = [
          await refused(a, "condition", holder, "add", "dazed", "--for", "1r"),
          await refused(b, "condition", holder, "add", "dazed", "--for", "1r"),
        ];
        expect(ra.error.code).toBe("NO_FIGHT");
        expect(ra).toEqual(rb);
      }
      await expectAlike(a, b);
    },
    60_000 * SLOW,
  );
});

describe("the guide says the count and the holder rules", () => {
  it("what a player view counts, and who takes part in a fight", async () => {
    const guide = await text(example(), "guide", "--all");
    expect(guide).toContain(
      "The party's views count a fight's rounds and turns from what they were shown alone",
    );
    expect(guide).toContain(
      "a character or NPC in it, a place where someone in it stands, or a thing at such a place, lying there or carried by someone there, or carried by someone in it",
    );
    expect(guide).toContain(
      "it refuses `NO_FIGHT` in the same words whether none runs or one runs out of their sight",
    );
  });
});

describe("P3-1: a check that gives a duration in rounds and defeats its holder", () => {
  it("shows the gain and its end in the line, the reply and the scene (the review's r3-gain-and-fall.sh)", async () => {
    for (const order of [
      ["hit: target gains dazed for 3r", "hit: target hp -50"],
      ["hit: target hp -50", "hit: target gains dazed for 3r"],
    ]) {
      const dir = example();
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
        ...order.flatMap((e) => ["--effect", e]),
      );
      await ok(dir, "rules", "approve", "fell");
      await bardoIn(dir, "setup", "done");
      await ok(dir, "fight", "start", "wren", "tamsin", "hollis");
      const reply = await text(
        dir,
        "roll",
        "--check",
        "fell",
        "--who",
        "hollis",
        "--target",
        "wren",
      );
      expect(reply).toMatch(/Wren is now dazed \(for 3r\)/);
      expect(reply).toMatch(/Wren is no longer dazed \(out of the fight\)\./);
      for (const view of [[], ["--as", "wren"], ["--as", "tamsin"]]) {
        const line = await text(dir, "history", "-n", "1", ...view);
        expect(line).toMatch(/Wren is now dazed \(3r\)/);
        expect(line).toMatch(
          /Wren is defeated and out of the fight; Wren is no longer dazed/,
        );
      }
      expect(await text(dir, "scene")).toMatch(
        /Wren \[wren\][^\n]*\[defeated\]/,
      );
      expect(await text(dir, "scene")).not.toMatch(/Wren \[wren\][^\n]*dazed/);
    }
  });
});

describe("P3-2: --target on a plain roll follows a check's reach rule", () => {
  it("a far roll about a party character refuses NOT_TOGETHER and records nothing (the review's l1-target-far.sh)", async () => {
    const dir = await millFolk();
    const before = await text(dir, "history", "--gm", "-n", "300");
    const r = await refused(
      dir,
      "roll",
      "1d20",
      "--who",
      "orla",
      "--target",
      "wren",
      "--reason",
      "does the curse find Wren",
    );
    expect(r.error.code).toBe("NOT_TOGETHER");
    expect(r.error.hint).toMatch(/--force --reason/);
    expect(await text(dir, "history", "--gm", "-n", "300")).toBe(before);
    const f = await refused(
      dir,
      "roll",
      "1d20",
      "--who",
      "orla",
      "--target",
      "wren",
      "--force",
    );
    expect(f.error.code).toBe("REASON_REQUIRED");
  });
  it(
    "forced, it is the GM's: no player view shows it, and it makes no one known",
    async () => {
      const a = await millFolk();
      const b = await millFolk();
      await ok(
        a,
        "roll",
        "1d20",
        "--who",
        "orla",
        "--target",
        "wren",
        "--force",
        "--reason",
        "does the curse find Wren",
      );
      await expectAlike(a, b);
      expect(await text(a, "history", "--gm", "-n", "1")).toMatch(
        /orla rolled 1d20/,
      );
    },
    60_000 * SLOW,
  );
  it("a roll about someone beside the roller is shown as before", async () => {
    const dir = await millFolk();
    await ok(
      dir,
      "roll",
      "1d20",
      "--who",
      "hollis",
      "--target",
      "wren",
      "--reason",
      "does Hollis notice Wren",
    );
    expect(await text(dir, "history", "-n", "1", "--as", "wren")).toMatch(
      /hollis rolled 1d20 about Wren = \d+ \(does Hollis notice Wren\)/i,
    );
  });
  it("the guide says so", async () => {
    const guide = await text(example(), "guide", "--all");
    expect(guide).toContain(
      'on a plain roll, as for a check\'s target, the target must be where the roller is (`NOT_TOGETHER`) unless `--force --reason "<why>"`. The reason of any forced roll or check is yours, whoever it is about: no player view shows it, and those who see the roll read `[forced]`; their views key it for re-rolls on what they see, never on your reason)',
    );
  });
});

describe("P3-3: a roll's label shows everywhere the roll does, and never hides a re-roll from the GM", () => {
  it("history --rolls and the draft's Rolls show the label", async () => {
    const dir = await millFolk();
    await ok(
      dir,
      "roll",
      "1d6",
      "--who",
      "wren",
      "--reason",
      "swing",
      "--label",
      "second swing",
    );
    expect(await text(dir, "history", "--rolls", "-n", "1")).toMatch(
      /^r-\d+ wren 1d6 = \d+ — second swing \(swing\)$/m,
    );
    const rolls = await ok(dir, "history", "--rolls", "-n", "1");
    expect(JSON.stringify(rolls.data)).toContain('"label":"second swing"');
    expect(await text(dir, "session", "draft")).toMatch(
      /^- r-\d+ wren 1d6 = \d+ — second swing: swing$/m,
    );
  });
  it("check --gm lists a pair that differs only in its label as a labelled repeat (the review's l2-label-key.sh)", async () => {
    const dir = await millFolk();
    await ok(
      dir,
      "roll",
      "1d6",
      "--who",
      "wren",
      "--reason",
      "swing",
      "--gm",
      "--label",
      "peek",
    );
    await ok(dir, "roll", "1d6", "--who", "wren", "--reason", "swing");
    const gm = await ok(dir, "check", "--gm");
    expect(JSON.stringify(gm.data)).toMatch(/"rerolls":0/);
    expect(await text(dir, "check", "--gm")).toMatch(/LABELLED_REPEAT/);
    // the party's check and the plain pair are as before
    expect(await text(dir, "check")).not.toMatch(/LABELLED_REPEAT/);
    const plain = await millFolk();
    await ok(
      plain,
      "roll",
      "1d6",
      "--who",
      "wren",
      "--reason",
      "swing",
      "--gm",
    );
    await ok(plain, "roll", "1d6", "--who", "wren", "--reason", "swing");
    expect(JSON.stringify((await ok(plain, "check", "--gm")).data)).toMatch(
      /"rerolls":1/,
    );
    expect(await text(plain, "check", "--gm")).not.toMatch(/LABELLED_REPEAT/);
  });
  it("the guide's --label row says so", async () => {
    const guide = await text(example(), "guide", "--all");
    expect(guide).toContain(
      "`bardo check --gm` still lists two rolls alike but for their labels, as a labelled repeat",
    );
  });
});
