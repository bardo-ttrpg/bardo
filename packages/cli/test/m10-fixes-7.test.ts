// The findings of the review of the sixth M10 fix round, each pinned. A player view shows an event
// a party member watched by a witness line, built only from what someone standing there perceives:
// never the GM's summary, the far end of a journey, the GM's reason, or a thing in an NPC's pack.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  bardoBin,
  bardoIn,
  cleanup,
  copyExample,
  copyShippedExample,
  hasBin,
} from "./helpers.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
const example = () => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  return dir;
};
const shipped = () => {
  const dir = copyShippedExample();
  made.push(join(dir, ".."));
  return dir;
};

const STEPS = [
  "lock",
  "journal",
  "undo",
  "files",
  "state",
  "events",
  "dice",
  "clear",
] as const;
const fault = (step: string) => ({
  BARDO_TESTING: "1",
  BARDO_TEST_FAULT: step,
});
// Only the stopped command needs its own process; everything around it runs in-process.
const stateEdited = async (dir: string, when: string) => {
  for (const view of [[], ["--gm"]]) {
    const r = await bardoIn(dir, "check", ...view, "--json");
    expect(
      JSON.stringify(r.json),
      `${when} ${view.join(" ")}: ${r.stdout}`,
    ).not.toContain("STATE_EDITED");
    const t = await bardoIn(dir, "check", ...view);
    expect(t.stdout + t.stderr, `${when} ${view.join(" ")}`).not.toContain(
      "STATE_EDITED",
    );
  }
};
const run = async (dir: string, ...args: string[]) =>
  expect((await bardoIn(dir, ...args)).code, args.join(" ")).toBe(0);

describe.skipIf(!hasBin())(
  "a command stopped at any commit step is no hand edit of state.json (review m10-fixes-6 P3-1)",
  () => {
    for (const step of STEPS)
      for (const stopped of [["time", "advance", "1h"], ["undo"]] as const)
        it(`${step}, stopping ${stopped.join(" ")}: no STATE_EDITED before or after recovery`, async () => {
          const dir = example();
          await run(dir, "setup", "done");
          await run(dir, "time", "advance", "10m");
          const r = bardoBin(dir, [...stopped], fault(step));
          expect(r.code, `${step}: ${r.stdout}${r.stderr}`).toBe(86);
          await stateEdited(dir, `pending after ${step}`);
          await run(dir, "time", "advance", "1m");
          await stateEdited(dir, `recovered after ${step}`);
        });
    for (const step of STEPS.filter((s) => s !== "lock"))
      it(`upgrade-${step}: no STATE_EDITED before or after recovery`, async () => {
        const dir = shipped();
        const r = bardoBin(
          dir,
          ["time", "advance", "10m", "--reason", "x"],
          fault(`upgrade-${step}`),
        );
        expect(r.code, `${step}: ${r.stdout}${r.stderr}`).toBe(86);
        await stateEdited(dir, `pending after upgrade-${step}`);
        await run(dir, "time", "advance", "1m");
        await stateEdited(dir, `recovered after upgrade-${step}`);
      });
    it("render: no STATE_EDITED after a command whose text output failed", async () => {
      const dir = example();
      await run(dir, "setup", "done");
      bardoBin(dir, ["time", "advance", "1h"], fault("render"));
      await stateEdited(dir, "after render");
    });
  },
);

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
    .replace(/"(undid|seq|undoes|sinceEvent)":\d+/g, '"$1":#')
    .replace(/\b(ev|r)-\d+/g, "$1-#")
    .replace(/\bevent \d+/g, "event #")
    .replace(/^(- )?\d+ /gm, "$1# ")
    .replace(/\bk_[0-9a-f]+/g, "k_#")
    .replace(/"events":\d+,"rolls":\d+,"voided":\d+/g, '"events":#')
    .replace(/\bevents \d+, rolls \d+, voided \d+/g, "events #");

/** Every player view, in text and --json, and the searches for every word only the GM knows. */
const PLAYER_VIEWS = [
  ["history", "-n", "300"],
  ["history", "-n", "300", "--as", "wren"],
  ["history", "-n", "300", "--as", "tamsin"],
  ["scene"],
  ["scene", "--as", "wren"],
  ["check"],
  ["brief"],
  ["brief", "--long"],
  ["brief", "--for", "tamsin", "--long"],
  ["session", "draft"],
  ["search", "sanctum"],
  ["search", "crypt"],
  ["search", "cult"],
  ["search", "watch"],
  ["search", "fen"],
  ["search", "moor"],
  ["search", "amulet"],
  ["search", "charm"],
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

/**
 * Two far places as far from the ford, a place the party never heard of for each twin, and Vask,
 * known by sight as "a scarred man", at one far place or the other.
 */
const farWorld = async (dir: string, start: "fen" | "moor") => {
  await ok(
    dir,
    "add",
    "place",
    "Fen Hollow",
    "--id",
    "fen",
    "--exit",
    "ford:10",
  );
  await ok(
    dir,
    "add",
    "place",
    "Moor Gate",
    "--id",
    "moor",
    "--exit",
    "ford:10",
  );
  await ok(dir, "add", "place", "Cult Sanctum", "--id", "sanctum");
  await ok(dir, "add", "place", "Sunken Crypt", "--id", "crypt");
  await ok(
    dir,
    "add",
    "npc",
    "Vask",
    "--id",
    "scar",
    "--at",
    start,
    "--shown-as",
    "a scarred man",
  );
  await bardoIn(dir, "setup", "done");
  await ok(dir, "session", "start");
};

describe("P1-1: a party member who watches a move or journey reads a witness line", () => {
  const twin = async (start: "fen" | "moor", to: string, why: string) => {
    const dir = example();
    await farWorld(dir, start);
    await ok(dir, "travel", "scar", "--to", "lantern-inn");
    await ok(dir, "move", "scar", "--to", to, "--force", "--reason", why);
    return dir;
  };
  it("the review's repro: every player view reads alike, wherever he came from or went, and why", async () => {
    const a = await twin("fen", "sanctum", "summoned by the cult leader");
    const b = await twin("moor", "crypt", "fleeing the town watch");
    await expectAlike(a, b);
  });
  it("the party's line is that he arrives, and that he leaves, and nothing more", async () => {
    const dir = await twin("fen", "sanctum", "summoned by the cult leader");
    for (const view of [[], ["--as", "wren"]]) {
      const h = await text(dir, "history", "-n", "2", ...view);
      expect(h).toMatch(
        /^\d+ move: a scarred man arrives\. Time passed: \d+m, to [^\n]*\(Spring\)$/m,
      );
      expect(h).toMatch(/^\d+ move: a scarred man leaves\.$/m);
      expect(h).not.toMatch(/Fen|Ford|Mill|Square|Sanctum|cult|leg|forced/);
    }
    const gm = await text(dir, "history", "--gm", "-n", "2");
    expect(gm).toContain("travelled from Fen Hollow");
    expect(gm).toContain("[forced: summoned by the cult leader]");
  });
  it("the draft's places visited are only where a party member went", async () => {
    const dir = await twin("fen", "sanctum", "summoned by the cult leader");
    const d = await ok(dir, "session", "draft");
    expect(d.data.draftVisited).toEqual([]);
    expect(d.data.draftMet).toEqual([{ name: "a scarred man" }]);
    await ok(dir, "travel", "wren", "tamsin", "--to", "old-mill");
    const after = await ok(dir, "session", "draft");
    expect(
      (after.data.draftVisited as { name: string }[]).map((p) => p.name),
    ).toEqual(["The Old Mill", "Millbrook Square"]);
  });
  it("search finds no place he came from or went to", async () => {
    const dir = await twin("fen", "sanctum", "summoned by the cult leader");
    for (const word of ["sanctum", "cult", "fen", "hollow", "summoned"])
      expect(await text(dir, "search", word), word).toBe("Nothing found.\n");
  });
  it("undo names the move as the party saw it", async () => {
    const dir = await twin("fen", "sanctum", "summoned by the cult leader");
    expect(await text(dir, "undo")).toMatch(
      /^Undid event \d+ \(move: a scarred man leaves\.\)/,
    );
    expect(await text(dir, "undo")).toMatch(
      /^Undid event \d+ \(move: a scarred man arrives\. Time passed: \d+m, to /,
    );
  });
  it("a party member who moves still reads the whole journey", async () => {
    const dir = example();
    await ok(dir, "travel", "wren", "tamsin", "--to", "old-mill");
    expect(await text(dir, "history", "-n", "1")).toContain(
      "travelled from The Lantern Inn to The Old Mill, 2 leg(s)",
    );
  });
});

describe("P1-2: a counter of an NPC, or of a thing an NPC carries, shows no line to the party", () => {
  const pack = async (charges: string) => {
    const dir = example();
    await ok(
      dir,
      "add",
      "thing",
      "Cult Amulet",
      "--id",
      "amulet",
      "--at",
      "hooded-pilgrim",
      "--counter",
      `charges=${charges}`,
    );
    await bardoIn(dir, "setup", "done");
    return dir;
  };
  it("the review's repro: no history, brief or search line, and undo names nothing", async () => {
    const dir = await pack("3");
    await ok(
      dir,
      "counter",
      "amulet",
      "charges",
      "-1",
      "--reason",
      "she calls the cult in secret",
    );
    for (const view of [[], ["--as", "wren"]])
      expect(await text(dir, "history", "-n", "1", ...view)).not.toContain(
        "Amulet",
      );
    expect(await text(dir, "brief", "--long")).not.toContain("Amulet");
    expect(await text(dir, "search", "amulet")).toBe("Nothing found.\n");
    expect(await text(dir, "undo")).toBe(
      "Undid event 2 (an event hidden from the party).\n",
    );
  });
  it("its charges, the change and the GM's reason make no player view differ", async () => {
    const a = await pack("3");
    const b = await pack("7");
    await ok(a, "counter", "amulet", "charges", "-1", "--reason", "cult charm");
    await ok(b, "counter", "amulet", "charges", "=0");
    await expectAlike(a, b);
  });
  it("a condition or a fact of it reaches no one but its carrier", async () => {
    const a = await pack("3");
    const b = await pack("3");
    await ok(a, "condition", "amulet", "add", "glowing");
    await ok(a, "set", "amulet", "charm=bright", "--reason", "cult charm");
    await expectAlike(a, b);
    expect(await text(a, "search", "amulet")).toBe("Nothing found.\n");
  });
  it("an NPC's counter changed by hand in front of the party shows no line; the GM's view has it", async () => {
    const dir = example();
    await ok(dir, "counter", "hollis", "hp", "-3", "--reason", "cut");
    expect(await text(dir, "history", "-n", "1")).not.toContain("Hollis");
    expect(await text(dir, "history", "-n", "1", "--as", "wren")).not.toContain(
      "Hollis",
    );
    expect(await text(dir, "history", "--gm", "-n", "1")).toContain(
      "Hollis: hp 6 to 3 (cut)",
    );
    expect(await text(dir, "undo")).toBe(
      "Undid event 1 (an event hidden from the party).\n",
    );
  });
  it("a counter that takes an NPC out of a fight in front of the party shows the defeat alone", async () => {
    const dir = example();
    await bardoIn(dir, "setup", "done");
    await ok(dir, "fight", "settings", "--defeat", "hp<=0");
    await ok(dir, "fight", "start", "wren", "hollis", "--order", "wren,hollis");
    await ok(
      dir,
      "counter",
      "hollis",
      "hp",
      "-20",
      "--reason",
      "a secret blow",
    );
    const h = await text(dir, "history", "-n", "1");
    expect(h).toMatch(/^\d+ fight: Hollis is defeated and out of the fight$/m);
    expect(h).not.toContain("secret blow");
  });
  it("a thing a party character carries shows its counter as on main", async () => {
    const dir = example();
    await ok(
      dir,
      "add",
      "thing",
      "Quiver",
      "--at",
      "wren",
      "--counter",
      "arrows=12",
    );
    await ok(dir, "counter", "quiver", "arrows", "-1", "--reason", "a shot");
    expect(await text(dir, "history", "-n", "1")).toContain(
      "Quiver: arrows 12 to 11 (a shot)",
    );
  });
  it("between two identical rolls an NPC's counter is nothing happening in the party's view, as no line shows", async () => {
    const dir = example();
    const roll = ["roll", "1d20", "--who", "wren", "--reason", "attack"];
    await ok(dir, ...roll);
    await ok(dir, "counter", "hollis", "hp", "-3", "--reason", "cut");
    const r = await ok(dir, ...roll);
    expect(r.warnings.map((w) => w.code)).toContain("REROLL");
    const gm = await ok(dir, "check", "--gm");
    expect(
      (gm.data.warnings as { code: string }[]).map((w) => w.code),
    ).not.toContain("REROLL");
  });
});

describe("The GM's reason on an event about people outside the party is no part of a witness line", () => {
  it("a check between two NPCs the party watches shows its dice, not its reason", async () => {
    const dir = example();
    await bardoIn(dir, "setup", "done");
    await ok(
      dir,
      "rules",
      "add",
      "shove",
      "--roll",
      "1d6",
      "--band",
      "4+:hit",
      "--band=-3:miss",
    );
    await ok(dir, "rules", "approve", "shove");
    await ok(
      dir,
      "roll",
      "--check",
      "shove",
      "--who",
      "hollis",
      "--target",
      "hooded-pilgrim",
      "--reason",
      "the cult's old grudge",
    );
    const h = await text(dir, "history", "-n", "1");
    expect(h).toMatch(
      /rolled shove \(1d6\) about a hooded pilgrim = \d: \w+$/m,
    );
    expect(h).not.toContain("grudge");
    expect(await text(dir, "search", "grudge")).toBe("Nothing found.\n");
    await ok(
      dir,
      "roll",
      "--check",
      "shove",
      "--who",
      "wren",
      "--reason",
      "a shove for Wren",
    );
    expect(await text(dir, "history", "-n", "1", "--as", "tamsin")).toContain(
      "a shove for Wren",
    );
  });
  it("a telling between two NPCs the party hears shows what was told, not the reason", async () => {
    const dir = example();
    await bardoIn(dir, "setup", "done");
    await ok(
      dir,
      "learn",
      "hollis",
      "The bell was taken north.",
      "--believes",
      "hooded-pilgrim:errand=north",
    );
    await ok(
      dir,
      "tell",
      "hollis",
      "hooded-pilgrim",
      "--about",
      "hooded-pilgrim",
      "--reason",
      "the cult's password",
    );
    const h = await text(dir, "history", "-n", "1");
    expect(h).toContain("told");
    expect(h).not.toContain("password");
  });
});

describe("The fight view leaves out why someone outside the party left", () => {
  it("an NPC's reason is the GM's; a party character's stays", async () => {
    const dir = example();
    await bardoIn(dir, "setup", "done");
    await ok(
      dir,
      "fight",
      "start",
      "wren",
      "tamsin",
      "hollis",
      "--order",
      "wren,tamsin,hollis",
    );
    await ok(dir, "fight", "leave", "hollis", "--reason", "the cult's signal");
    await ok(dir, "fight", "leave", "tamsin", "--reason", "runs for help");
    for (const view of [[], ["--json"]]) {
      const f = await text(dir, "fight", ...view);
      expect(f).not.toContain("signal");
      expect(f).toContain("runs for help");
    }
    expect(await text(dir, "history", "--gm", "-n", "2")).toContain(
      "Hollis left the fight (the cult's signal)",
    );
  });
});

describe("A re-roll no party member saw is no part of a player view", () => {
  it("the same check rolled twice far off is flagged in the GM's check alone", async () => {
    const dir = example();
    await ok(
      dir,
      "add",
      "npc",
      "Vask",
      "--at",
      "old-mill",
      "--counter",
      "pow=20",
    );
    await ok(
      dir,
      "add",
      "npc",
      "Mira",
      "--at",
      "old-mill",
      "--counter",
      "hp=9",
    );
    await bardoIn(dir, "setup", "done");
    await ok(
      dir,
      "rules",
      "add",
      "shove",
      "--roll",
      "1d6",
      "--band",
      "4+:hit",
      "--band=-3:miss",
    );
    await ok(dir, "rules", "approve", "shove");
    const far = [
      "roll",
      "--check",
      "shove",
      "--who",
      "vask",
      "--target",
      "mira",
      "--reason",
      "far",
    ];
    await ok(dir, ...far);
    await ok(dir, ...far);
    const codes = async (...view: string[]) =>
      (
        (await ok(dir, "check", ...view)).data.warnings as { code: string }[]
      ).map((w) => w.code);
    expect(await codes()).not.toContain("REROLL");
    expect(await text(dir, "check")).toContain("rerolls 0");
    expect(await codes("--gm")).toContain("REROLL");
  });
  it("the guide says where such a re-roll is flagged", async () => {
    expect(await text(example(), "guide", "--all")).toContain(
      "A roll the party's views do not show (one made where none of them is) is flagged only by `bardo check --gm`.",
    );
  });
});

describe("P3-2: a log written before this branch makes no re-roll main did not flag", () => {
  /** The events as main wrote them: a counter names those present only with a defeat, a move no one watching. */
  const asMainWrote = (dir: string) => {
    const file = join(dir, ".bardo/events.jsonl");
    const out = readFileSync(file, "utf8")
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => {
        const e = JSON.parse(l);
        // main stored no sights: each event is read from what it recorded (legacySights)
        delete e.sights;
        if (e.command === "counter" && e.data.defeated !== true)
          delete e.data.present;
        if (e.command === "move" || e.command === "travel") {
          delete e.data.sights;
          delete e.data.watchers;
        }
        return JSON.stringify(e);
      });
    writeFileSync(file, `${out.join("\n")}\n`);
  };
  const roll = ["roll", "1d20", "--who", "wren", "--reason", "attack"];
  for (const [name, between] of [
    ["an NPC's counter", ["counter", "hollis", "hp", "-3", "--reason", "cut"]],
    [
      "an NPC's move from the party's place",
      ["move", "hollis", "--to", "square"],
    ],
  ] as const)
    it(`${name}: no REROLL in history or check, in either view`, async () => {
      const dir = example();
      await bardoIn(dir, "setup", "done");
      await ok(dir, ...roll);
      await ok(dir, ...between);
      await ok(dir, ...roll);
      asMainWrote(dir);
      for (const view of [[], ["--gm"]]) {
        const c = await ok(dir, "check", ...view);
        expect(
          (c.data.warnings as { code: string }[]).map((w) => w.code),
          view.join(" "),
        ).not.toContain("REROLL");
        expect(
          await text(dir, "history", "-n", "5", ...view),
          view.join(" "),
        ).not.toContain("REROLL");
      }
      // the old event shows to the party as it did on main: not at all
      expect(await text(dir, "history", "-n", "5")).not.toContain("Hollis");
    });
});

describe("the guide says what a witness line holds", () => {
  it("names the line, what it leaves out, and the NPC's pack", async () => {
    const guide = await text(example(), "guide", "--all");
    expect(guide).toContain(
      "the party's views read only a `move` line, `<name> leaves.` or `<name> arrives.`, as they know that one, whether it was a move or a journey, and, when it ran the clock, the same `Time passed: <span>, to <clock>` line that `time advance` leaves in their history: never where they came from or went, the route and its legs, or your `--reason`. Only a place a party member went to counts as visited.",
    );
    expect(guide).toContain(
      "Your `--reason` on anything about people outside the party (a check between NPCs, a telling, a `fight start` of NPCs alone, a `fight join` or `fight leave` of an NPC, a `give`, a `move`) is for you alone: no player view shows it, and a forced one reads `[forced]`.",
    );
    expect(guide).toContain(
      "What an NPC carries is theirs to see: a `counter`, `condition` or `set` of it reaches no one else, and no player view shows it.",
    );
  });
});
