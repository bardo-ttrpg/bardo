// The findings of the review of the eighth M10 fix round, each pinned. A player view's line for an
// event whose cause it does not perceive is built from what it perceives alone; rounds belong to
// those in the fight and to those who see it; a separate roll can say it is one.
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
  ["search", "scarred"],
  ["search", "fight"],
  ["search", "travel"],
  ["search", "move"],
  ["search", "passed"],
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

/** Orla and a scarred man at the old mill, far from the party at the inn; rounds of 4m. */
const farOff = async () => {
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
  await ok(dir, "fight", "settings", "--round", "4m");
  await bardoIn(dir, "setup", "done");
  await ok(dir, "session", "start");
  // the party sees this end, in whichever event ran the clock past it
  await ok(dir, "condition", "tamsin", "add", "dazed", "--for", "10m");
  return dir;
};

describe("P1-1: an unseen event that runs the clock reads exactly as time advance", () => {
  it(
    "a far fight's rounds read as the GM passing each round's time, in every player view",
    async () => {
      // the review's p1-timepassed-label.sh, twins F and T: four new rounds of 4m
      const f = await farOff();
      const t = await farOff();
      await ok(f, "fight", "start", "orla", "scar", "--order", "orla,scar");
      for (let round = 0; round < 4; round++) {
        await ok(f, "fight", "turn");
        await ok(f, "fight", "turn");
        await ok(t, "time", "advance", "4m");
        await expectAlike(f, t);
      }
      await ok(f, "fight", "end");
      await expectAlike(f, t);
      const h = await text(f, "history", "-n", "4");
      expect(h).toMatch(
        /^\d+ time: Time passed: 4m, to [^\n]*00:12 \(Spring\); Tamsin is no longer dazed$/m,
      );
      expect(h).not.toMatch(/fight|Round/);
    },
    120_000 * SLOW,
  );
  for (const how of ["travel", "move"] as const)
    it(
      `Orla's unseen ${how} reads as time advance of its 16 minutes, and names no one`,
      async () => {
        // twins V and M against T
        const a = await farOff();
        const t = await farOff();
        await ok(a, how, "orla", "--to", "square");
        await ok(t, "time", "advance", "16m");
        await expectAlike(a, t);
        const j = await ok(a, "history", "-n", "1");
        expect(j.data.events).toEqual([
          expect.objectContaining({
            command: "time",
            rolls: [],
            summary: expect.stringMatching(
              /^Time passed: 16m, to .*; Tamsin is no longer dazed$/,
            ),
          }),
        ]);
        // its undo reads as the undo of the GM's time advance
        const [ua, ut] = [await text(a, "undo"), await text(t, "undo")];
        expect(norm(ua)).toBe(norm(ut));
        expect(ua).toMatch(/^Undid event \d+ \(time: Time passed: 16m/);
        await expectAlike(a, t);
      },
      120_000 * SLOW,
    );
  it("a far round's line in --json carries the time advance's command, and none of the fight's rolls or ids", async () => {
    const f = await farOff();
    await ok(f, "fight", "start", "orla", "scar", "--order", "orla,scar");
    await ok(f, "fight", "turn");
    await ok(f, "fight", "turn");
    for (const view of [[], ["--as", "wren"], ["--as", "tamsin"]]) {
      const j = await ok(f, "history", "-n", "1", ...view);
      expect(j.data.events).toEqual([
        expect.objectContaining({ command: "time", rolls: [] }),
      ]);
      expect(JSON.stringify(j)).not.toMatch(/orla|scar|fight|Round/i);
      const forWho = view.length ? ["--for", view[1] as string] : [];
      expect(await text(f, "brief", "--long", ...forWho)).toMatch(
        /ev-\d+ time: Time passed: 4m/,
      );
    }
    const d = await ok(f, "session", "draft");
    expect(JSON.stringify(d.data)).toMatch(/"command":"time"/);
    expect(JSON.stringify(d.data)).not.toMatch(/orla|scar|fight/i);
  });
  it(
    "someone seen leaving reads `move`, a move or a journey alike",
    async () => {
      const twin = async (how: "travel" | "move") => {
        const dir = example();
        await ok(
          dir,
          "add",
          "npc",
          "Orla",
          "--id",
          "orla",
          "--at",
          "lantern-inn",
        );
        await bardoIn(dir, "setup", "done");
        await ok(dir, how, "orla", "--to", "square");
        return dir;
      };
      const [a, b] = [await twin("travel"), await twin("move")];
      await expectAlike(a, b);
      expect(await text(a, "history", "-n", "1")).toMatch(
        /^\d+ move: Orla leaves\. Time passed: 4m, to /m,
      );
    },
    60_000 * SLOW,
  );
  it("a defeat by hand in front of the party reads as the fight's, not as a counter", async () => {
    const dir = example();
    await bardoIn(dir, "setup", "done");
    await ok(dir, "fight", "settings", "--defeat", "hp<=0");
    await ok(dir, "fight", "start", "wren", "hollis", "--order", "wren,hollis");
    await ok(dir, "counter", "hollis", "hp", "-20", "--reason", "a blow");
    const j = await ok(dir, "history", "-n", "1");
    expect(j.data.events).toEqual([
      expect.objectContaining({
        command: "fight",
        summary: "Hollis is defeated and out of the fight",
      }),
    ]);
  });
});

/** The far fight's twins: twin A runs Orla's fight at the old mill, twin B none. */
const farFight = async (fight: boolean) => {
  const dir = await farOff();
  if (fight)
    await ok(dir, "fight", "start", "orla", "scar", "--order", "orla,scar");
  return dir;
};
const TRIP = `---
bardo: rule
id: trip
status: draft
roll: 2d6
bands:
  - 7+: hit
  - -6: miss
effects:
  - hit: target gains off-balance for 1r
  - miss: target gains off-balance for 1r
---

# Trip

Knock someone off balance.
`;

describe("P2-1: a duration in rounds needs its holder in the running fight", () => {
  it(
    "a far fight changes nothing: condition --for 1r refuses alike with it and without",
    async () => {
      // the review's p2-roundcond.sh
      const [a, b] = [await farFight(true), await farFight(false)];
      const [ra, rb] = [
        await refused(a, "condition", "wren", "add", "dazed", "--for", "1r"),
        await refused(b, "condition", "wren", "add", "dazed", "--for", "1r"),
      ];
      expect(ra.error.code).toBe("NO_FIGHT");
      expect(ra).toEqual(rb);
      await expectAlike(a, b);
    },
    60_000 * SLOW,
  );
  it(
    "a rule's `for 1r` on someone outside the fight refuses alike with a far fight and without",
    async () => {
      // the review's p2-roundeffect.sh
      const twin = async (fight: boolean) => {
        const dir = await farFight(fight);
        const { writeFileSync } = await import("node:fs");
        writeFileSync(join(dir, "rules", "trip.md"), TRIP);
        // the rule is approved in setup's place: a build event, alike in both twins
        await ok(dir, "rules", "approve", "trip");
        return dir;
      };
      const [a, b] = [await twin(true), await twin(false)];
      const roll = [
        "roll",
        "--check",
        "trip",
        "--who",
        "wren",
        "--target",
        "hollis",
        "--reason",
        "trip him",
      ];
      const [ra, rb] = [await refused(a, ...roll), await refused(b, ...roll)];
      expect(ra.error.code).toBe("NO_FIGHT");
      expect(ra).toEqual(rb);
      await expectAlike(a, b);
    },
    60_000 * SLOW,
  );
  it("a combatant may still take a duration in rounds", async () => {
    const dir = await farFight(true);
    await ok(dir, "condition", "orla", "add", "dazed", "--for", "1r");
    const j = await ok(dir, "fight", "--gm");
    expect(JSON.stringify(j.data)).toContain("orla");
    expect(await text(dir, "scene", "--gm", "--as", "orla")).toMatch(
      /dazed \(1 round left\)/,
    );
  });
});

describe("P2-3: fight join is an arrival, refused NOT_HERE as fight start is", () => {
  it("joining someone at the inn to the fight at the old mill refuses, and the party sees no fight", async () => {
    // the review's p2-farjoin.sh
    const dir = await farFight(true);
    for (const who of ["hollis", "wren"]) {
      const r = await refused(dir, "fight", "join", who);
      expect(r.error.code).toBe("NOT_HERE");
      expect(r.error.message).not.toMatch(/orla|scar|vask|mill/i);
    }
    const f = await bardoIn(dir, "fight", "--json");
    expect(JSON.stringify(f.json)).toContain("NO_FIGHT");
  });
  it("--force needs --reason; with it the newcomer joins", async () => {
    const dir = await farFight(true);
    expect(
      (await refused(dir, "fight", "join", "hollis", "--force")).error.code,
    ).toBe("REASON_REQUIRED");
    await ok(
      dir,
      "fight",
      "join",
      "hollis",
      "--force",
      "--reason",
      "a long reach",
    );
    expect(await text(dir, "fight")).toContain("Hollis");
  });
  it("a newcomer where the fight is joins as before", async () => {
    const dir = example();
    await bardoIn(dir, "setup", "done");
    await ok(dir, "fight", "start", "wren", "hollis", "--order", "wren,hollis");
    await ok(dir, "fight", "join", "tamsin");
    expect(await text(dir, "fight")).toContain("Order: Wren, Hollis, Tamsin");
  });
  it("the guide says so", async () => {
    const guide = await text(example(), "guide", "--all");
    expect(guide).toContain(
      "A newcomer joins where someone still in the fight stands, or `fight join` refuses `NOT_HERE` as `fight start` does",
    );
    expect(guide).toContain(
      "a holder that takes part in that fight, as for `condition --for 2r`",
    );
  });
});

describe("P2-2: a player view counts a fight's rounds and turns from its first sight of it", () => {
  // the review's p2-walkin-rounds.sh: twin A's fight runs six turns before Wren walks in, twin B's none
  const walkIn = async (farTurns: number) => {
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
    await bardoIn(dir, "setup", "done");
    await ok(dir, "fight", "start", "orla", "scar", "--order", "orla,scar");
    for (let i = 0; i < farTurns; i++) await ok(dir, "fight", "turn");
    await ok(dir, "travel", "wren", "--to", "old-mill");
    return dir;
  };
  it(
    "the walk-in twins read alike: the fight view, the brief, a turn, its reply, the end",
    async () => {
      const [a, b] = [await walkIn(6), await walkIn(0)];
      await expectAlike(a, b);
      expect(await text(a, "fight")).toMatch(/^Round 1: Orla's turn\./);
      const [ta, tb] = [
        await text(a, "fight", "turn"),
        await text(b, "fight", "turn"),
      ];
      expect(norm(ta)).toBe(norm(tb));
      await expectAlike(a, b);
      await ok(a, "fight", "turn");
      await ok(b, "fight", "turn");
      expect(await text(a, "fight")).toMatch(/^Round 2: Orla's turn\./);
      await expectAlike(a, b);
      const [ea, eb] = [
        await text(a, "fight", "end"),
        await text(b, "fight", "end"),
      ];
      expect(norm(ea)).toBe(norm(eb));
      await expectAlike(a, b);
      expect(await text(a, "history", "-n", "1")).toMatch(
        /Fight ended after 2 round\(s\), 2 turn\(s\)/,
      );
    },
    120_000 * SLOW,
  );
  it("the GM's views keep the fight's own count", async () => {
    const dir = await walkIn(6);
    expect(await text(dir, "fight", "--gm")).toMatch(/Round 4: Orla's turn\./);
    await ok(dir, "fight", "turn");
    await ok(dir, "fight", "end");
    expect(await text(dir, "history", "--gm", "-n", "1")).toMatch(
      /Fight ended after 4 round\(s\), 7 turn\(s\)/,
    );
  });
  it("undo takes a first sight back with the event that gave it", async () => {
    const dir = await walkIn(6);
    await ok(dir, "fight", "turn");
    await ok(dir, "fight", "turn");
    expect(await text(dir, "fight")).toMatch(/^Round 2: Orla's turn\./);
    await ok(dir, "undo");
    await ok(dir, "undo");
    // Wren's sight is now, again: the fight as it stands is her first round
    expect(await text(dir, "fight")).toMatch(/^Round 1: Orla's turn\./);
    expect(await text(dir, "fight", "--gm")).toMatch(/^GM VIEW[^\n]*\nRound 4/);
  });
  it("a fight the party saw from its start counts as before", async () => {
    const dir = example();
    await bardoIn(dir, "setup", "done");
    await ok(dir, "fight", "start", "wren", "hollis", "--order", "wren,hollis");
    for (let i = 0; i < 3; i++) await ok(dir, "fight", "turn");
    expect(await text(dir, "fight")).toMatch(/^Round 2: Hollis's turn\./);
    await ok(dir, "fight", "end");
    expect(await text(dir, "history", "-n", "1")).toMatch(
      /Fight ended after 2 round\(s\), 3 turn\(s\)/,
    );
  });
});

describe("P3-1: a separate roll can say so where the party sees it", () => {
  const pilgrim = async () => {
    const dir = example();
    await bardoIn(dir, "setup", "done");
    return dir;
  };
  const attack = (...extra: string[]) => [
    "roll",
    "1d6",
    "--who",
    "hooded-pilgrim",
    ...extra,
  ];
  it("the review's two attacks, each with --target: no re-roll, and each party view shows the reason", async () => {
    // p3-twoattacks.sh
    const dir = await pilgrim();
    await ok(dir, ...attack("--target", "wren", "--reason", "claws at Wren"));
    const second = await ok(
      dir,
      ...attack("--target", "tamsin", "--reason", "bites Tamsin"),
    );
    expect(second.warnings.map((w) => w.code)).not.toContain("REROLL");
    expect(await text(dir, "history", "-n", "2")).not.toContain("REROLL");
    expect(await text(dir, "check")).toMatch(/rerolls 0/);
    expect(await text(dir, "history", "-n", "2", "--as", "wren")).toContain(
      "(claws at Wren)",
    );
  });
  it("--label marks a separate roll in every view, and is part of what makes it one", async () => {
    const dir = await pilgrim();
    await ok(dir, ...attack("--label", "first claw", "--reason", "x"));
    const second = await ok(
      dir,
      ...attack("--label", "second claw", "--reason", "x"),
    );
    expect(second.warnings.map((w) => w.code)).not.toContain("REROLL");
    for (const view of [[], ["--as", "wren"], ["--as", "tamsin"]])
      expect(await text(dir, "history", "-n", "2", ...view)).toMatch(
        /hooded-pilgrim rolled 1d6 = \d+ — first claw\n.*rolled 1d6 = \d+ — second claw\n/,
      );
    expect(await text(dir, "check")).toMatch(/rerolls 0/);
    expect(await text(dir, "check", "--gm")).toMatch(/rerolls 0/);
    // the same label again, with nothing in between, is the same roll
    const third = await ok(
      dir,
      ...attack("--label", "Second  claw.", "--reason", "y"),
    );
    expect(third.warnings.map((w) => w.code)).toContain("REROLL");
  });
  it("a check between NPCs after damage by hand: a --label parts the second exchange, a new reason does not", async () => {
    // p3-newreason.sh
    const dir = example();
    await ok(dir, "rules", "approve", "struggle");
    await bardoIn(dir, "setup", "done");
    const check = (...extra: string[]) => [
      "roll",
      "--check",
      "struggle",
      "--who",
      "hollis",
      "--target",
      "hooded-pilgrim",
      ...extra,
    ];
    await ok(dir, ...check("--reason", "first exchange"));
    await ok(dir, "counter", "hooded-pilgrim", "hp", "-2", "--reason", "x");
    const reworded = await ok(dir, ...check("--reason", "a new reason"));
    expect(reworded.warnings.map((w) => w.code)).toContain("REROLL");
    await ok(dir, "undo");
    const labelled = await ok(
      dir,
      ...check("--reason", "a new reason", "--label", "second exchange"),
    );
    expect(labelled.warnings.map((w) => w.code)).not.toContain("REROLL");
    expect(await text(dir, "history", "-n", "1")).toContain(
      "— second exchange",
    );
  });
  it("the reply to a re-roll the party keys without the reason says how to mark a separate roll", async () => {
    const dir = await pilgrim();
    await ok(dir, ...attack("--reason", "claws at Wren"));
    const r = await ok(dir, ...attack("--reason", "bites Tamsin"));
    const w = r.warnings.find((x) => x.code === "REROLL")?.message ?? "";
    expect(w).toContain("--target <whom it is about>");
    expect(w).toContain('--label "<what it is>"');
    expect(w).toContain("bardo record what the first did");
    expect(w).not.toContain("Narrate the first result");
  });
  it("a label goes through the recap's leak check, and must be one short line", async () => {
    const dir = await pilgrim();
    const leak = await refused(
      dir,
      ...attack("--label", "Sister Ide strikes", "--reason", "x"),
    );
    expect(leak.error.code).toBe("RECAP_LEAK");
    expect(leak.error.message).toContain("The --label is player-facing");
    const long = await refused(
      dir,
      ...attack("--label", "a".repeat(61), "--reason", "x"),
    );
    expect(long.error.code).toBe("BAD_TEXT");
    expect(await text(dir, "history", "--gm")).not.toContain("Sister Ide");
  });
  it("the guide says how, and its hand-damage advice works between NPCs", async () => {
    const guide = await text(example(), "guide", "--all");
    expect(guide).toContain(
      "When it is a separate roll (a second attack, on someone else), say so where the party sees it",
    );
    expect(guide).toContain(
      "A new `--reason` is not enough for a check between NPCs: the party never sees your reason.",
    );
    expect(guide).toContain(
      '`bardo roll <dice> [--who] [--target <id>] [--label "<text>"] [--reason] [--gm] [--gm-reply]`',
    );
  });
});

describe("P3-2: an NPC's table roll in front of the party is theirs to see and weigh", () => {
  const tables = async () => {
    const dir = example();
    await ok(
      dir,
      "table",
      "add",
      "complication",
      "--from",
      "starter:complication",
    );
    await ok(dir, "add", "npc", "Orla", "--id", "orla", "--at", "old-mill");
    await bardoIn(dir, "setup", "done");
    return dir;
  };
  const roll = (who: string, reason: string) => [
    "table",
    "roll",
    "complication",
    "--who",
    who,
    "--reason",
    reason,
  ];
  it("in front of the party: the repeat warns in the reply and the party's check, and history shows no reason", async () => {
    // p3-tablewho.sh
    const dir = await tables();
    await ok(dir, ...roll("hollis", "hollis hides the key"));
    const second = await ok(
      dir,
      ...roll("hollis", "hollis lies about the cult"),
    );
    expect(second.warnings.map((w) => w.code)).toContain("REROLL");
    expect(await text(dir, "check")).toMatch(/rerolls 1/);
    const h = await text(dir, "history", "-n", "2");
    expect(h).toMatch(/table: hollis rolled on Complication/);
    expect(h).not.toMatch(/hides the key|lies about/);
  });
  it("far off: only check --gm flags it, and no player view shows it", async () => {
    const dir = await tables();
    await ok(dir, ...roll("orla", "orla's plan"));
    const second = await ok(dir, ...roll("orla", "orla's plan"));
    expect(second.warnings.map((w) => w.code)).not.toContain("REROLL");
    expect(await text(dir, "check")).toMatch(/rerolls 0/);
    expect(await text(dir, "check", "--gm")).toMatch(/rerolls 1/);
    expect(await text(dir, "history")).not.toContain("Complication");
  });
});

describe("decision 1: a duration in rounds belongs to the fight, and ends when its holder leaves it", () => {
  const fight = async () => {
    const dir = example();
    await bardoIn(dir, "setup", "done");
    await ok(dir, "fight", "settings", "--defeat", "hp<=0");
    await ok(dir, "fight", "start", "wren", "hollis", "--order", "wren,hollis");
    await ok(dir, "condition", "hollis", "add", "dazed", "--for", "3r");
    return dir;
  };
  const dazed = async (dir: string) =>
    /Hollis \[hollis\] \(npc\) \[[^\]]*dazed/.test(
      await text(dir, "scene", "--gm"),
    );
  it("fight leave ends it in the same event, with its line, and undo brings it back", async () => {
    const dir = await fight();
    await ok(dir, "fight", "leave", "hollis", "--reason", "slips away");
    expect(await dazed(dir)).toBe(false);
    for (const view of [[], ["--as", "wren"], ["--as", "tamsin"]])
      expect(await text(dir, "history", "-n", "1", ...view)).toMatch(
        /^\d+ fight: Hollis left the fight; Hollis is no longer dazed$/m,
      );
    await ok(dir, "undo");
    expect(await dazed(dir)).toBe(true);
    expect(await text(dir, "scene", "--gm")).toMatch(/dazed \(3 rounds left\)/);
  });
  it("a defeat by hand ends it in the same event, and undo brings it back", async () => {
    const dir = await fight();
    await ok(dir, "counter", "hollis", "hp", "-20", "--reason", "a blow");
    expect(await dazed(dir)).toBe(false);
    expect(await text(dir, "history", "-n", "1")).toMatch(
      /^\d+ fight: Hollis is defeated and out of the fight; Hollis is no longer dazed$/m,
    );
    await ok(dir, "undo");
    expect(await dazed(dir)).toBe(true);
  });
  it("a defeat by a check's effect ends it in the same event", async () => {
    const dir = await fight();
    const { writeFileSync } = await import("node:fs");
    writeFileSync(
      join(dir, "rules", "fell.md"),
      TRIP.replace("id: trip", "id: fell")
        .replace(
          "target gains off-balance for 1r\n  - miss: target gains off-balance for 1r",
          "target hp -50\n  - miss: target hp -50",
        )
        .replace("# Trip", "# Fell"),
    );
    await ok(dir, "rules", "approve", "fell");
    await ok(
      dir,
      "roll",
      "--check",
      "fell",
      "--who",
      "wren",
      "--target",
      "hollis",
    );
    expect(await dazed(dir)).toBe(false);
    expect(await text(dir, "history", "-n", "1")).toMatch(
      /Hollis is defeated and out of the fight; Hollis is no longer dazed$/m,
    );
    await ok(dir, "undo");
    expect(await dazed(dir)).toBe(true);
  });
  it("fight end still ends every one of them", async () => {
    const dir = await fight();
    await ok(dir, "fight", "end");
    expect(await dazed(dir)).toBe(false);
    expect(await text(dir, "history", "-n", "1")).toMatch(
      /Hollis is no longer dazed$/m,
    );
  });
  it(
    "a leaver's rounds condition does not end later at rounds the party does not see",
    async () => {
      // twins: Wren, dazed for 2 rounds, leaves her fight with Hollis and walks off; in twin A the
      // fight goes on at the inn, unseen, for four rounds
      const twin = async (rounds: number) => {
        const dir = example();
        await bardoIn(dir, "setup", "done");
        await ok(
          dir,
          "fight",
          "start",
          "wren",
          "hollis",
          "--order",
          "wren,hollis",
        );
        await ok(dir, "condition", "wren", "add", "dazed", "--for", "2r");
        await ok(dir, "fight", "leave", "wren");
        await ok(dir, "travel", "wren", "tamsin", "--to", "square");
        for (let i = 0; i < rounds; i++) await ok(dir, "fight", "turn");
        return dir;
      };
      await expectAlike(await twin(4), await twin(0));
    },
    60_000 * SLOW,
  );
});

describe("decision 2: someone seen leaving or arriving on a journey that ran the clock", () => {
  it("reads the name, then the time passed as time advance words it", async () => {
    const dir = example();
    await ok(dir, "add", "npc", "Orla", "--id", "orla", "--at", "lantern-inn");
    await bardoIn(dir, "setup", "done");
    await ok(dir, "condition", "tamsin", "add", "dazed", "--for", "2m");
    await ok(dir, "travel", "orla", "--to", "square");
    expect(await text(dir, "history", "-n", "1")).toMatch(
      /^\d+ move: Orla leaves\. Time passed: 4m, to Restday 14 Sowing, year 412, 00:04 \(Spring\); Tamsin is no longer dazed$/m,
    );
    await ok(dir, "move", "orla", "--to", "lantern-inn");
    expect(await text(dir, "history", "-n", "1")).toMatch(
      /^\d+ move: Orla arrives\. Time passed: 4m, to Restday 14 Sowing, year 412, 00:08 \(Spring\)$/m,
    );
  });
  it("a forced move, which spends no time, reads as before", async () => {
    const dir = example();
    await ok(dir, "add", "npc", "Orla", "--id", "orla", "--at", "lantern-inn");
    await bardoIn(dir, "setup", "done");
    await ok(dir, "move", "orla", "--to", "ford", "--force", "--reason", "x");
    expect(await text(dir, "history", "-n", "1")).toMatch(
      /^\d+ move: Orla leaves\.$/m,
    );
  });
});

describe("the guide says both decisions", () => {
  it("rounds belong to the fight, and a seen journey announces its time", async () => {
    const guide = await text(example(), "guide", "--all");
    expect(guide).toContain(
      "when its holder stops taking part in it (a person leaves with `fight leave` or is defeated, a thing no longer at a place where someone in the fight stands, nor carried by anyone in it, a place no one in the fight stands at any more), every condition lasting rounds it holds ends in that same event",
    );
    expect(guide).toContain(
      "and, when it ran the clock, the same `Time passed: <span>, to <clock>` line that `time advance` leaves in their history",
    );
  });
});
