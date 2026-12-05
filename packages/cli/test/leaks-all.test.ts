// One generic leak test for every M2 command (review m2 F1, F3 to F6). A campaign is planted
// with secrets of every kind: a hidden NPC name, a hidden place whose id gives its name away
// (on an untimed exit, so it reaches refusal hints), secret: values as text, as numbers and as
// a counter of the same name, a secret condition, rule band labels and rule prose that repeat
// protected material, GM-only rule prose and a GM-only schedule. Every M2 command then runs,
// successful and refused, in text and in --json, and no planted secret may appear in anything
// it prints: data, text, warnings, error messages and hints. The undo that resets each text
// run is checked too.
//
// A second part breaks the party lens (a knowledge file or an unrelated NPC file that does not
// read): every party-view command must then fail closed, with nothing committed.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CAMPAIGN_MAPS,
  DEFAULT_PACK,
  defaultConfig,
  ERROR_CODES,
  FIXED_FIELDS,
  HIDDEN,
  makeLens,
  markData,
  PROTOCOL_WORDS,
  parseEntityFile,
  redactStrings,
  serializePack,
} from "@bardo/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dataRanges, lastNet } from "../src/boundary.ts";
import { bardoBin, bardoIn, cleanup, copyExample, lines } from "./helpers.ts";
import { SLOW } from "./slow.ts";

const made: string[] = [];
const fresh = () => {
  const d = copyExample();
  made.push(join(d, ".."));
  return d;
};
afterAll(() => {
  for (const d of made) cleanup(d);
});

// What must never reach a player view. Numbers are matched as whole tokens, so a hex hash or
// a timestamp that happens to hold the digits does not count.
const tok = (s: string) => new RegExp(`(?<![\\w.])${s}(?![\\w])`, "i");
const PLANTED = [
  /Sister Ide/i,
  /sister-ide/i,
  /cellar key/i,
  /GMLEAK/i,
  /silverbriar/i,
  /black-sigil/i,
  tok("731[45]\\d"), // wren's secret hp, what it becomes, and rolls that add it
  tok("-?26858"), // wren's hp after -100000
  tok("973\\d"), // the pilgrim's secret ward counter
  tok("4321"), // hollis's coins, equal to a secret: value
];
const found = (s: string) =>
  PLANTED.filter((re) => re.test(s)).map((re) => String(re));

const edit = (dir: string, file: string, from: string, to: string) => {
  const p = join(dir, file);
  const t = readFileSync(p, "utf8");
  if (!t.includes(from)) throw new Error(`${file} lacks ${from}`);
  writeFileSync(p, t.replace(from, to));
};

/** The example with every kind of secret planted, adopted as Bardo's own. */
async function planted(): Promise<string> {
  const dir = fresh();
  edit(dir, "characters/wren.md", "  hp: 8", "  hp: 73142");
  edit(
    dir,
    "characters/wren.md",
    "---\n\nA wiry",
    'conditions:\n  - black-sigil\nsecret:\n  hp: 73142\n  password: "black-sigil"\n---\n\nA wiry',
  );
  edit(dir, "npcs/hooded-pilgrim.md", "  hp: 7", "  hp: 7\n  ward: 9731");
  edit(
    dir,
    "npcs/hooded-pilgrim.md",
    '  carries: "the cellar key"',
    '  carries: "the cellar key"\n  ward: 9731',
  );
  edit(dir, "npcs/hollis.md", "  hp: 6", "  hp: 6\n  coins: 4321");
  edit(
    dir,
    "npcs/hollis.md",
    "---\n\nThe",
    "secret:\n  debt: 4321\n---\n\nThe",
  );
  edit(
    dir,
    "places/lantern-inn.md",
    "  - square: 4",
    "  - silverbriar\n  - square: 4",
  );
  writeFileSync(
    join(dir, "places/silverbriar.md"),
    '---\nbardo: place\nid: silverbriar\nname: "Silverbriar"\nshown_as: "a nameless crossing"\nexits:\n  - ford: 2\n---\n\nA river crossing.\n',
  );
  writeFileSync(
    join(dir, "rules/reveal.md"),
    "---\nbardo: rule\nid: reveal\nstatus: draft\nroll: d6\nbands:\n  - 4+: the cellar key\n  - 1-3: sister ide\n---\n\n# Reveal\n\nRoll a die.\n\n## GM only\n\nGMLEAK-REVEAL: fudge it.\n",
  );
  const notice = join(dir, "rules/notice.md");
  writeFileSync(
    notice,
    `${readFileSync(notice, "utf8")}\nSister Ide holds the cellar key.\n\n## GM only\n\nGMLEAK-RULE: the GM may lower a band.\n`,
  );
  const accepted = await bardoIn(dir, "check", "--accept", "--json");
  expect(accepted.code, accepted.stdout).toBe(0);
  const s = await bardoIn(
    dir,
    "time",
    "schedule",
    "GMLEAK-SCHED the thief slips away.",
    "--in",
    "5m",
    "--gm",
  );
  expect(s.code, s.stdout + s.stderr).toBe(0);
  return dir;
}

interface Ran {
  args: string[];
  out: string;
}

describe("every M2 command keeps every planted secret out of player views", () => {
  let dir = "";
  const outputs: Ran[] = [];
  const run = async (...args: string[]) => {
    const r = await bardoIn(dir, ...args);
    outputs.push({ args, out: r.stdout + r.stderr });
    return r;
  };
  /**
   * Text, then --json, from the same world: a change made by a run is undone (through the
   * printed undo, which is checked too) unless `keep`, which keeps the JSON run's change.
   * `fails` is the refusal code expected in both formats.
   */
  const both = async (
    args: string[],
    opts: { fails?: string; mutates?: boolean; keep?: boolean } = {},
  ) => {
    for (const json of [false, true]) {
      const a = json ? [...args, "--json"] : args;
      const r = await run(...a);
      if (opts.fails) {
        expect(r.code, `${a.join(" ")}: ${r.stdout}${r.stderr}`).not.toBe(0);
        if (json)
          expect(r.json?.error, a.join(" ")).toMatchObject({
            code: opts.fails,
          });
        else expect(r.stderr, a.join(" ")).toContain(opts.fails);
        continue;
      }
      expect(r.code, `${a.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
      if (opts.mutates && (!json || !opts.keep))
        expect((await run("undo")).code).toBe(0);
    }
  };
  beforeAll(async () => {
    dir = await planted();
  });

  it("rules and checks", async () => {
    await both(["rules"]);
    await both(["rules", "list"]);
    await both(["rules", "show", "notice"]);
    await both(["rules", "show", "reveal"]);
    await both(["rules", "show", "nope"], { fails: "UNKNOWN_CHECK" });
    await both(["roll", "--check", "reveal", "--who", "wren"], {
      fails: "CHECK_NOT_APPROVED",
    });
    await both(
      ["rules", "add", "climb", "--roll", "2d6", "--band", "7+:up,-6:down"],
      {
        mutates: true,
      },
    );
    await both(["rules", "add", "notice", "--roll", "2d6"], {
      fails: "RULE_EXISTS",
    });
    await both(["rules", "approve", "reveal"], { mutates: true, keep: true });
    await both(["rules", "approve", "reveal"]); // already approved: a no-op
    await both(["rules", "approve", "notice"], { mutates: true, keep: true });
    await run("rules", "approve", "struggle");
    await both(["rules", "list"]);
    await both(
      ["roll", "--check", "reveal", "--who", "wren", "--reason", "Look"],
      {
        mutates: true,
      },
    );
    await both(["roll", "--check", "notice", "--who", "wren"], {
      mutates: true,
    });
    await both(
      [
        "roll",
        "--check",
        "struggle",
        "--who",
        "tamsin",
        "--vs",
        "hooded-pilgrim",
      ],
      { mutates: true },
    );
    await both(["roll", "--check", "nope", "--who", "wren"], {
      fails: "UNKNOWN_CHECK",
    });
    await both(["roll", "2d6+HP", "--who", "tamsin"], { mutates: true });
  });

  it("time and schedules", async () => {
    await both(["time"]);
    await both(["time", "schedule", "--list"]);
    await both(
      [
        "time",
        "schedule",
        "The bell rings.",
        "--in",
        "3m",
        "--at",
        "silverbriar",
      ],
      {
        mutates: true,
        keep: true,
      },
    );
    await both(["time", "schedule", "--list"]);
    await both(["time", "schedule", "--cancel", "c99"], {
      fails: "UNKNOWN_CONSEQUENCE",
    });
    await both(
      ["time", "schedule", "Nothing.", "--in", "3m", "--at", "nowhere-at-all"],
      {
        fails: "UNKNOWN_ENTITY",
      },
    );
    await both(["time", "advance", "10m"], { mutates: true }); // fires both schedules
    await both(["time", "advance", "3651d"], { fails: "BAD_DURATION" });
    await both(
      ["time", "schedule", "The cult moves the relic.", "--in", "3d", "--gm"],
      { mutates: true, keep: true },
    );
    // a GM-only id is an unknown id to the party's reply (review m15 P2-1)
    await both(["time", "advance", "--until", "g1"], {
      fails: "UNKNOWN_CONSEQUENCE",
    });
    await both(["time", "advance", "--until", "someday"], {
      fails: "BAD_DATE",
    });
    await both(
      [
        "time",
        "schedule",
        "The bell rings again.",
        "--in",
        "3m",
        "--every",
        "1d",
        "--count",
        "3",
        "--at",
        "silverbriar",
      ],
      { mutates: true, keep: true },
    );
    await both(["time", "schedule", "--list"]);
    await both(["time", "advance", "400d"], { mutates: true }); // a long jump: fires it each time
  });

  it("move and travel", async () => {
    await both(["move", "hooded-pilgrim", "--to", "square"], { mutates: true });
    await both(["move", "wren", "--to", "ford"], { fails: "NO_EXIT" });
    await both(["move", "wren", "--to", "silverbriar"], { mutates: true });
    await both(["move", "hooded-pilgrim", "--to", "lantern-inn"], {
      fails: "ALREADY_THERE",
    });
    await both(["move", "wren", "--to", "ford", "--force"], {
      fails: "REASON_REQUIRED",
    });
    await both(["travel", "wren", "--to", "silverbriar"], {
      fails: "LEG_TIME_UNKNOWN",
    });
    await both(["travel", "wren", "tamsin", "hooded-pilgrim", "--to", "ford"], {
      mutates: true,
    });
    await both(["travel", "wren", "--to", "ford", "--by", "boat"], {
      fails: "BAD_INPUT",
    });
  });

  it("fights", async () => {
    await both(["fight"], { fails: "NO_FIGHT" });
    await both(
      [
        "fight",
        "start",
        "wren",
        "hooded-pilgrim",
        "hollis",
        "--initiative",
        "2d6+HP",
      ],
      {
        mutates: true,
        keep: true,
      },
    );
    await both(["fight", "start", "wren"], { fails: "FIGHT_ACTIVE" });
    await both(["fight", "join", "hooded-pilgrim"], {
      fails: "ALREADY_IN_FIGHT",
    });
    await both(["fight"]);
    await run(
      "roll",
      "--check",
      "reveal",
      "--who",
      "wren",
      "--reason",
      "Strike",
    );
    await run("roll", "--check", "reveal", "--who", "hooded-pilgrim");
    await both(["fight", "turn", "--note", "Steel rings"], {
      mutates: true,
      keep: true,
    });
    await both(["fight", "leave", "hooded-pilgrim", "--reason", "yields"], {
      mutates: true,
      keep: true,
    });
    await both(["fight", "leave", "hooded-pilgrim"], { fails: "NOT_IN_FIGHT" });
    await both(["fight", "join", "hooded-pilgrim", "--after", "wren"], {
      mutates: true,
      keep: true,
    });
    await both(["fight", "end", "--note", "A truce"], {
      mutates: true,
      keep: true,
    });
    await both(["fight", "end"], { fails: "NO_FIGHT" });
  });

  it("counters and conditions", async () => {
    await both(["counter", "wren", "hp", "-1"], { mutates: true });
    await both(["counter", "wren", "hp", "-100000"], { mutates: true });
    await both(["counter", "wren", "hp", "=73142"], { mutates: true });
    await both(["counter", "hooded-pilgrim", "ward", "-1"], { mutates: true });
    await both(["counter", "hollis", "coins", "+0"], { mutates: true });
    await both(["counter", "wren", "nosuch", "-1"], {
      fails: "UNKNOWN_COUNTER",
    });
    await both(["condition", "wren", "add", "prone"], {
      mutates: true,
      keep: true,
    });
    await both(["condition", "wren", "add", "prone"]); // a no-op
    await both(["condition", "wren", "remove", "prone"], { mutates: true });
    await both(["condition", "wren", "remove", "dazed"]); // a no-op
    await both(["condition", "hooded-pilgrim", "add", "prone"], {
      mutates: true,
    });
    await both(["condition", "nobody-here", "add", "prone"], {
      fails: "UNKNOWN_ENTITY",
    });
  });

  it("set and give", async () => {
    await both(["set", "hooded-pilgrim", "mood=wary"], { mutates: true });
    await both(["set", "hooded-pilgrim", "carries=the iron key", "--secret"], {
      mutates: true,
    });
    // A reveal nobody sees keeps the value hidden (one the party sees, they learn).
    await both(["set", "hooded-pilgrim", "--reveal", "ward", "--gm"], {
      mutates: true,
    });
    await both(["set", "wren", "password=x", "--secret"], {
      fails: "BAD_INPUT",
    });
    await both(["set", "silverbriar", "lit=true", "--gm"], { mutates: true });
    await both(["set", "nobody-at-all", "x=1"], { fails: "UNKNOWN_ENTITY" });
    await both(["give", "brass-key", "--to", "hooded-pilgrim"], {
      fails: "NOT_TOGETHER",
    });
    await both(
      ["give", "brass-key", "--to", "silverbriar", "--force", "--reason", "x"],
      { mutates: true },
    );
  });

  it("tables and GM rolls (M8)", async () => {
    // A player table whose entries repeat protected material, and a GM-only one.
    await both(
      [
        "table",
        "add",
        "gossip",
        "--name",
        "Gossip",
        "--entry",
        "Sister Ide holds the cellar key",
        "--entry",
        "2: the silverbriar crossing floods",
      ],
      { mutates: true, keep: true },
    );
    // A GM-only table's own output is the GM view (review m8 P3-3), so it is no player view.
    const plot = await bardoIn(
      dir,
      "table",
      "add",
      "plot",
      "--name",
      "GMLEAK plot",
      "--gm",
      "--entry",
      "GMLEAK-TABLE one",
      "--entry",
      "GMLEAK-TABLE two {1d4}",
    );
    expect(plot.code, plot.stdout).toBe(0);
    expect(plot.stdout).toMatch(/^GM VIEW \(spoilers\)/);
    await both(["table", "add", "trait", "--from", "starter:npc-trait"], {
      mutates: true,
    });
    await both(["table"]);
    await both(["table", "list"]);
    await both(["table", "show", "gossip"]);
    await both(["table", "show", "plot"], { fails: "TABLE_GM_ONLY" });
    await both(["table", "show", "nope"], { fails: "UNKNOWN_TABLE" });
    await both(
      ["table", "roll", "gossip", "--who", "wren", "--reason", "ear"],
      {
        mutates: true,
      },
    );
    await both(["table", "roll", "gossip", "--count", "3", "--reason", "ear"], {
      mutates: true,
    });
    await both(["table", "roll", "plot", "--reason", "x"], {
      fails: "TABLE_GM_ONLY",
    });
    await both(["table", "roll", "nope"], { fails: "UNKNOWN_TABLE" });
    await both(["roll", "3d6!", "--who", "wren", "--reason", "boom"], {
      mutates: true,
    });
    await both(["roll", "4dF", "--reason", "fate"], { mutates: true });
    await both(["roll", "4d6!kh3"], { fails: "BAD_DICE" });
    await both(["oracle", "Is it raining?", "--odds", "even"], {
      fails: "MODULE_OFF",
    });
    await both(["module", "on", "oracle"], { mutates: true, keep: true });
    await both(
      ["oracle", "Does Sister Ide hold the cellar key?", "--odds", "likely"],
      { mutates: true },
    );
    await both(["oracle", "Is it raining?", "--odds", "maybe"], {
      fails: "USAGE",
    });
  });

  it(
    "rule effects, targets and modifiers (M9)",
    async () => {
      await both(
        [
          "rules",
          "add",
          "smite",
          "--roll",
          "d6",
          "--band",
          "4+:hit",
          "--band=-3:miss",
          "--modifiers=-1..+1",
          "--effect",
          "cost: self hp -1",
          "--effect",
          "hit: target ward -1d4",
          "--effect",
          "hit: target hp -1",
          "--effect",
          "hit: target gains marked for 10m",
          "--effect",
          "miss: self gains winded",
        ],
        { mutates: true, keep: true },
      );
      await both(["rules", "show", "smite"]);
      await both(["rules", "approve", "smite"], { mutates: true, keep: true });
      await both(["counter", "wren", "ward", "=20"], {
        mutates: true,
        keep: true,
      });
      for (const [who, target] of [
        ["wren", "hooded-pilgrim"],
        ["hooded-pilgrim", "wren"],
        ["hollis", "hooded-pilgrim"],
      ] as const) {
        await both(
          [
            "roll",
            "--check",
            "smite",
            "--who",
            who,
            "--target",
            target,
            "--reason",
            "Smite",
          ],
          { mutates: true },
        );
        await both(
          [
            "roll",
            "--check",
            "smite",
            "--who",
            who,
            "--target",
            target,
            "--mod=+1",
            "--mod-reason",
            "high ground",
          ],
          { mutates: true },
        );
      }
      // A GM-only check: its own output is the GM view; the party views after it are checked below.
      const gm = await bardoIn(
        dir,
        "roll",
        "--check",
        "smite",
        "--who",
        "wren",
        "--target",
        "hooded-pilgrim",
        "--gm",
        "--reason",
        "GMLEAK-SMITE",
      );
      expect(gm.code, gm.stdout).toBe(0);
      expect(gm.stdout).toMatch(/^GM VIEW \(spoilers\)/);
      await both(
        ["roll", "--check", "smite", "--who", "wren", "--vs", "hooded-pilgrim"],
        {
          fails: "NO_TIE_RULE",
        },
      );
      await both(["roll", "--check", "smite", "--who", "wren"], {
        fails: "TARGET_REQUIRED",
      });
      await both(
        ["roll", "--check", "smite", "--who", "wren", "--target", "brass-key"],
        {
          fails: "NOT_TOGETHER",
        },
      );
      await both(
        [
          "roll",
          "--check",
          "smite",
          "--who",
          "wren",
          "--target",
          "hooded-pilgrim",
          "--mod=+2",
          "--mod-reason",
          "x",
        ],
        { fails: "BAD_MODIFIER" },
      );
      await both(["history"]);
      await both(["history", "--rolls"]);
      // Parts 2 and 3: timed conditions, a fight with sides, rounds and the damage tally.
      await both(
        ["condition", "hooded-pilgrim", "add", "marked", "--for", "10m"],
        {
          mutates: true,
          keep: true,
        },
      );
      await both(["scene"]);
      await both(["scene", "--as", "wren"]);
      await both(["time", "advance", "10m"], { mutates: true });
      await both(
        [
          "fight",
          "start",
          "--side",
          "lantern:wren,hollis",
          "--side",
          "hooded:hooded-pilgrim",
          "--order",
          "wren,hooded-pilgrim,hollis",
        ],
        { mutates: true, keep: true },
      );
      await both(
        ["condition", "hooded-pilgrim", "add", "stunned", "--for", "1r"],
        {
          mutates: true,
          keep: true,
        },
      );
      await both(
        [
          "roll",
          "--check",
          "smite",
          "--who",
          "wren",
          "--target",
          "hooded-pilgrim",
        ],
        { mutates: true, keep: true },
      );
      for (let i = 0; i < 3; i++)
        await both(["fight", "turn"], { mutates: true, keep: true });
      await both(["fight"]);
      await both(["fight", "leave", "hooded-pilgrim", "--reason", "yields"], {
        mutates: true,
        keep: true,
      });
      await both(["fight", "end"], { mutates: true, keep: true });
      // the slowest case here: about 3 s alone, past the 5 s default beside the other test files
    },
    30_000 * SLOW,
  );

  it("modules", async () => {
    await both(["module"]);
    await both(["module", "off", "world"], { mutates: true });
    await both(["module", "on", "world"]); // already on: a no-op
    await both(["module", "on", "nope"], { fails: "UNKNOWN_MODULE" });
    await both(["module", "off", "combat"], { mutates: true, keep: true });
    await both(["fight"], { fails: "MODULE_OFF" });
    await both(["fight", "start", "wren"], { fails: "MODULE_OFF" });
    await both(["module", "on", "combat"], { mutates: true, keep: true });
    await both(["setup"]);
    await both(["check", "--fix"]);
    await both(["guide"]);
    await both(["guide", "--write"]);
  });

  it("history, scene and check afterwards", async () => {
    for (const args of [
      ["history", "-n", "500"],
      ["history", "-n", "500", "--rolls"],
      ["history", "-n", "500", "--as", "wren"],
      ["history", "-n", "500", "--as", "tamsin"],
      ["scene"],
      ["scene", "--as", "wren"],
    ])
      await both(args);
  });

  it("every JSON key Bardo prints is a protocol word (review r2 R6)", () => {
    // Keys under these hold the campaign's own keys (fact keys, band labels), redacted apart.
    const CAMPAIGN = new Set([
      "facts",
      "counters",
      "bands",
      "secret",
      "dealt",
      "taken",
    ]);
    const keys = new Set<string>();
    const walk = (v: unknown, parent: string | null) => {
      if (Array.isArray(v)) for (const x of v) walk(x, parent);
      else if (typeof v === "object" && v !== null)
        for (const [k, x] of Object.entries(v)) {
          if (parent === null || !CAMPAIGN.has(parent)) keys.add(k);
          walk(x, k);
        }
    };
    for (const o of outputs)
      if (o.args.includes("--json")) walk(JSON.parse(o.out.trim()), null);
    expect(keys.size).toBeGreaterThan(40);
    expect(
      [...keys].filter((k) => !PROTOCOL_WORDS.has(k.toLowerCase())),
    ).toEqual([]);
  });

  it("nothing leaked, and the planted secrets were really exercised", async () => {
    const leaks = outputs.flatMap((o) =>
      found(o.out).map((re) => `${o.args.join(" ")} -> ${re}`),
    );
    expect(leaks).toEqual([]);
    const all = outputs.map((o) => o.out).join("\n");
    expect(all).toMatch(/a hooded pilgrim/);
    expect(all).toMatch(/a nameless crossing/);
    expect(all).toMatch(/\[hidden\]/);
    // The GM sees it all, marked.
    // GM-only material made by the GM's own commands, which no player view may hold.
    for (const args of [
      [
        "table",
        "roll",
        "plot",
        "--gm",
        "--who",
        "wren",
        "--reason",
        "GMLEAK-WHY",
      ],
      ["roll", "2d6", "--gm", "--who", "wren", "--reason", "GMLEAK-ROLL"],
      ["oracle", "GMLEAK-ASK is she lying?", "--odds", "even", "--gm"],
      [
        "roll",
        "--check",
        "smite",
        "--who",
        "hollis",
        "--target",
        "wren",
        "--gm",
        "--reason",
        "GMLEAK-SMITE",
      ],
    ])
      expect((await bardoIn(dir, ...args)).code, args.join(" ")).toBe(0);
    for (const args of [
      ["history", "-n", "500"],
      ["history", "-n", "500", "--rolls"],
      ["history", "-n", "500", "--as", "wren"],
      ["history", "-n", "500", "--rolls", "--as", "wren"],
      ["table"],
      ["check"],
    ])
      for (const json of [false, true]) {
        const r = await bardoIn(dir, ...args, ...(json ? ["--json"] : []));
        expect(found(r.stdout + r.stderr), args.join(" ")).toEqual([]);
      }
    const gm = await bardoIn(dir, "history", "-n", "500", "--gm");
    expect(gm.stdout).toMatch(/^GM VIEW \(spoilers\)/);
    for (const re of [/GMLEAK-SCHED/, /Sister Ide/, /Silverbriar/])
      expect(gm.stdout).toMatch(re);
    const gmRolls = await bardoIn(
      dir,
      "history",
      "-n",
      "500",
      "--rolls",
      "--gm",
    );
    expect(gmRolls.stdout).toMatch(/= 731[45]\d/);
    const show = await bardoIn(dir, "rules", "show", "reveal", "--gm");
    expect(show.stdout).toMatch(/GMLEAK-REVEAL/);
    expect(show.stdout).toMatch(/cellar key/);
  });
});

describe("a party view that cannot be built fails closed", () => {
  // Two ways the lens breaks: a party member's knowledge file and an unrelated NPC file that
  // do not read. The notice rule's ordinary prose repeats protected material.
  const broken = async (how: "knowledge" | "npc") => {
    const dir = fresh();
    const notice = join(dir, "rules/notice.md");
    writeFileSync(
      notice,
      `${readFileSync(notice, "utf8")}\nSister Ide holds the cellar key.\n`,
    );
    expect((await bardoIn(dir, "check", "--accept")).code).toBe(0);
    if (how === "knowledge") {
      mkdirSync(join(dir, "knowledge"), { recursive: true });
      writeFileSync(
        join(dir, "knowledge/wren.md"),
        "---\nbardo: nonsense\n---\n",
      );
    } else edit(dir, "npcs/hollis.md", "counters:", "counters: broken");
    return dir;
  };
  for (const how of ["knowledge", "npc"] as const)
    it(`when ${how === "knowledge" ? "a knowledge file" : "an NPC file"} does not read`, async () => {
      const dir = await broken(how);
      const before = lines(join(dir, ".bardo/events.jsonl")).length;
      const leaks: string[] = [];
      for (const args of [
        ["rules", "list"],
        ["rules", "show", "notice"],
        ["rules", "approve", "notice"],
        ["rules", "add", "climb", "--roll", "2d6"],
        ["roll", "--check", "notice", "--who", "wren"],
        ["roll", "2d6", "--who", "wren"],
        ["time"],
        ["time", "advance", "10m"],
        ["time", "schedule", "--list"],
        ["time", "schedule", "Rain.", "--in", "5m"],
        ["move", "hooded-pilgrim", "--to", "square"],
        ["move", "wren", "--to", "ford"],
        ["travel", "wren", "--to", "ford"],
        ["fight", "start", "wren", "hooded-pilgrim"],
        ["fight"],
        ["counter", "hooded-pilgrim", "hp", "-1"],
        ["condition", "hooded-pilgrim", "add", "prone"],
      ])
        for (const json of [false, true]) {
          const a = json ? [...args, "--json"] : args;
          const r = await bardoIn(dir, ...a);
          leaks.push(
            ...found(r.stdout + r.stderr).map(
              (re) => `${a.join(" ")} -> ${re}`,
            ),
          );
          // Fails closed: an error, never a success without the party view.
          expect(r.code, `${a.join(" ")}: ${r.stdout}${r.stderr}`).not.toBe(0);
        }
      expect(leaks).toEqual([]);
      expect(lines(join(dir, ".bardo/events.jsonl")).length).toBe(before);
    });
});

// ---- review r2 -------------------------------------------------------------------------------
// The second review showed the gaps a search for secret values leaves. Each block below is one
// of them: output that never went through the redaction, replacements that hold another hidden
// name, values that changed since the secret was written, history that lost where a value came
// from, and secret values that are protocol words or booleans.

/** Runs each command in text and in --json, collecting everything printed. */
const collect = async (
  dir: string,
  runs: readonly (readonly string[])[],
  before: () => void = () => {},
) => {
  const out: Ran[] = [];
  for (const args of runs)
    for (const json of [false, true]) {
      before();
      const a = json ? [...args, "--json"] : [...args];
      const r = await bardoIn(dir, ...a);
      out.push({ args: a, out: r.stdout + r.stderr });
    }
  return out;
};
const dataOf = <T>(r: { json: unknown }) => (r.json as { data: T }).data;
const leaked = (outs: readonly Ran[], forbidden: readonly RegExp[]) =>
  outs.flatMap((o) =>
    forbidden
      .filter((re) => re.test(o.out))
      .map((re) => `${o.args.join(" ")} -> ${re}`),
  );

/** The hooded pilgrim under an id that gives her name away, as the review's fixtures have it. */
const sisterIde = (dir: string) => {
  const from = join(dir, "npcs/hooded-pilgrim.md");
  writeFileSync(
    join(dir, "npcs/sister-ide.md"),
    readFileSync(from, "utf8").replace("id: hooded-pilgrim", "id: sister-ide"),
  );
  rmSync(from);
};
const SISTER = [/sister[- ]ide/i];

describe("review r2 R1: nothing reaches the terminal without passing the one boundary", () => {
  /** A campaign whose next command meets RECOVERY_CONFLICT on npcs/sister-ide.md. */
  const conflicted = () => {
    const dir = fresh();
    sisterIde(dir);
    const crashed = bardoBin(
      dir,
      ["counter", "sister-ide", "hp", "-1", "--json"],
      { BARDO_TESTING: "1", BARDO_TEST_FAULT: "journal" },
    );
    expect(crashed.code, crashed.stdout + crashed.stderr).toBe(86);
    // Neither the content before the crash nor the content the journal would write.
    edit(dir, "npcs/sister-ide.md", "  hp: 7", "  hp: 5");
    return dir;
  };
  const READS = [
    ["time"],
    ["rules", "list"],
    ["scene"],
    ["history"],
    ["roll", "d6", "--reason", "Test"],
    ["fight"],
    ["counter", "wren", "hp", "-1"],
    ["check"],
    ["check", "--accept"],
  ] as const;

  it("recovery errors name no hidden entity, in any command", async () => {
    const dir = conflicted();
    const outs = await collect(dir, READS);
    expect(leaked(outs, SISTER)).toEqual([]);
    const r = await bardoIn(dir, "time", "--json");
    expect(r.json?.error).toMatchObject({ code: "RECOVERY_CONFLICT" });
    // The conflicting file is still named, as the party may see it.
    expect(JSON.stringify(r.json)).toMatch(/npcs\//);
  });

  it("a recovery error without a safe party view keeps only its code and a generic message", async () => {
    const dir = conflicted();
    mkdirSync(join(dir, "knowledge"), { recursive: true });
    writeFileSync(
      join(dir, "knowledge/wren.md"),
      "---\nbardo: nonsense\n---\n",
    );
    const outs = await collect(dir, READS.slice(0, 7));
    expect(leaked(outs, [...SISTER, /npcs\//])).toEqual([]);
    const r = await bardoIn(dir, "time", "--json");
    expect(r.json?.error).toMatchObject({
      code: "RECOVERY_CONFLICT",
      message: ERROR_CODES.RECOVERY_CONFLICT[1],
    });
  });

  it("store notices (a lock taken over) name no hidden entity", async () => {
    const dir = fresh();
    sisterIde(dir);
    const lock = () => {
      mkdirSync(join(dir, ".bardo"), { recursive: true });
      writeFileSync(
        join(dir, ".bardo/lock"),
        JSON.stringify({ pid: 123, host: "Sister Ide", ts: 0, token: "r2" }),
      );
    };
    const outs = await collect(
      dir,
      [
        ["roll", "d6", "--reason", "Test"],
        ["time", "advance", "1m"],
        ["record", "Rain falls."],
        ["counter", "wren", "hp", "-1"],
      ],
      lock,
    );
    expect(leaked(outs, SISTER)).toEqual([]);
    expect(outs.every((o) => o.out.includes("LOCK_TAKEN_OVER"))).toBe(true);
  });
});

describe("review r2 R6, R7: protocol words and booleans as secret values", () => {
  /** The example, with wren keeping one secret value, adopted. */
  const withSecret = async (value: string) => {
    const dir = fresh();
    edit(
      dir,
      "characters/wren.md",
      "---\n\nA wiry",
      `secret:\n  password: ${value}\n---\n\nA wiry`,
    );
    return dir;
  };
  const ok = async (dir: string, ...args: string[]) => {
    const r = await bardoIn(dir, ...args);
    expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
    return r;
  };

  for (const word of ["order", "scenes", "round", "name"])
    it(`a secret value "${word}" leaves the output's schema whole`, async () => {
      const dir = await withSecret(`"${word}"`);
      const start = await ok(dir, "fight", "start", "wren", "hollis", "--json");
      expect(start.json).toMatchObject({
        ok: true,
        data: { round: 1, order: [{ id: "wren" }, { id: "hollis" }] },
      });
      const status = await ok(dir, "fight", "--json");
      expect(Array.isArray(dataOf<{ order: unknown }>(status).order)).toBe(
        true,
      );
      const turn = await ok(dir, "fight", "turn");
      expect(turn.stdout).toMatch(/Round 1: Hollis's turn/);
      expect(turn.stdout).toMatch(/Order: Wren, Hollis/);
      for (const view of [[], ["--as", "wren"]]) {
        const scene = await ok(dir, "scene", ...view, "--json");
        const d = scene.json?.data as { scenes: unknown[]; party: unknown[] };
        expect(Array.isArray(d.scenes) && d.scenes.length).toBe(1);
        expect(Array.isArray(d.party)).toBe(true);
        await ok(dir, "scene", ...view);
      }
      const h = await ok(dir, "history", "--json");
      expect(Array.isArray(dataOf<{ events: unknown[] }>(h).events)).toBe(true);
      await ok(dir, "fight", "end");
      // Bardo cannot search output for a protocol word: check says so, as a warning.
      const c = await bardoIn(dir, "check", "--json");
      expect(c.code).toBe(0);
      expect(
        dataOf<{ warnings: { code: string; path?: string }[] }>(c).warnings,
      ).toContainEqual(
        expect.objectContaining({
          code: "SECRET_NOT_HIDEABLE",
          path: "characters/wren.md",
        }),
      );
    });

  for (const value of ["false", "true", '"false"', '"…!"'])
    it(`a secret value ${value} never turns into [hidden] or a yes`, async () => {
      const dir = await withSecret(value);
      const s = await ok(
        dir,
        "time",
        "schedule",
        "The bell rings.",
        "--in",
        "1m",
      );
      expect(s.stdout).not.toMatch(/GM only/);
      expect(s.stdout).not.toMatch(/\[hidden\]/);
      const j = await ok(
        dir,
        "time",
        "schedule",
        "The bell rings false.",
        "--in",
        "2m",
        "--json",
      );
      expect(j.json?.data).toMatchObject({ gm: false });
      const list = await ok(dir, "time", "schedule", "--list", "--json");
      expect(JSON.stringify(list.json)).not.toMatch(/\[hidden\]/);
      expect(JSON.stringify(list.json)).toMatch(/The bell rings false\./);
      const r = await ok(dir, "record", "The rumour is false.", "--json");
      expect(r.json?.data).toMatchObject({ gm: false });
      const c = await bardoIn(dir, "check", "--json");
      expect(
        dataOf<{ warnings: { code: string }[] }>(c).warnings.map((w) => w.code),
      ).toContain("SECRET_NOT_HIDEABLE");
    });
});

describe("review r2 R2: a disguise name never holds another hidden name", () => {
  const npc = (dir: string, id: string, name: string, shownAs: string) =>
    writeFileSync(
      join(dir, `npcs/${id}.md`),
      `---\nbardo: npc\nid: ${id}\nname: "${name}"\nshown_as: "${shownAs}"\nat: lantern-inn\n---\n`,
    );
  /** The review's chain fixture: the pilgrim is shown as a name another NPC hides. */
  const chain = (links: 2 | 3) => {
    const dir = fresh();
    edit(
      dir,
      "npcs/hooded-pilgrim.md",
      "a hooded pilgrim",
      "a clerk called Obsidian",
    );
    npc(
      dir,
      "masked-guest",
      "Obsidian",
      links === 2 ? "a veiled stranger" : "a friend of Quillon",
    );
    if (links === 3) npc(dir, "tall-figure", "Quillon", "a tall figure");
    edit(dir, "rules/notice.md", "# Notice", "# Notice\n\nSister Ide is here.");
    writeFileSync(
      join(dir, "rules/reveal.md"),
      "---\nbardo: rule\nid: reveal\nstatus: draft\nroll: d2\nbands:\n  - 2+: sister ide\n  - -1: obsidian\n---\n",
    );
    return dir;
  };
  const RUNS = [
    ["rules", "show", "notice"],
    ["rules", "show", "reveal"],
    ["rules", "list"],
    ["scene"],
    ["scene", "--as", "wren"],
  ] as const;
  const NAMES = [/sister ide/i, /obsidian/i, /quillon/i];

  for (const links of [2, 3] as const)
    it(`a chain of ${links} disguise names hides every name, in text and JSON alike`, async () => {
      const dir = chain(links);
      const outs = await collect(dir, RUNS);
      for (const json of [false, true]) {
        const a = (...args: string[]) => (json ? [...args, "--json"] : args);
        const run = async (...args: string[]) => {
          const r = await bardoIn(dir, ...a(...args));
          outs.push({ args: a(...args), out: r.stdout + r.stderr });
          return r;
        };
        expect((await run("rules", "approve", "reveal")).code).toBe(0);
        await run(
          "roll",
          "--check",
          "reveal",
          "--who",
          "wren",
          "--reason",
          "Look",
        );
        expect(
          (await run("fight", "start", "wren", "hooded-pilgrim")).code,
        ).toBe(0);
        expect((await run("fight", "join", "hooded-pilgrim")).code).not.toBe(0);
        await run("fight");
        await run("fight", "end");
        await run("history", "-n", "100");
        await run("history", "-n", "100", "--rolls");
        await run("check");
        for (let i = 0; i < 4; i++) await run("undo");
      }
      expect(leaked(outs, NAMES)).toEqual([]);
      const all = outs.map((o) => o.out).join("\n");
      expect(all).toMatch(
        /a clerk called a veiled stranger|a clerk called a friend of a tall figure/,
      );
    });

  it("a cycle of disguise names falls back to someone", async () => {
    const dir = fresh();
    edit(dir, "npcs/hooded-pilgrim.md", "a hooded pilgrim", "kin of Obsidian");
    npc(dir, "masked-guest", "Obsidian", "kin of Sister Ide");
    const outs = await collect(dir, [
      ["scene"],
      ["rules", "show", "notice"],
      ["fight", "start", "wren", "masked-guest"],
    ]);
    expect(leaked(outs, NAMES)).toEqual([]);
    expect(outs.map((o) => o.out).join("\n")).toMatch(/someone/);
  });

  it("add refuses such a disguise, in either order, and check reports it as an error", async () => {
    const dir = fresh();
    const refused = async (...args: string[]) => {
      const r = await bardoIn(
        dir,
        "add",
        "npc",
        ...args,
        "--at",
        "lantern-inn",
        "--json",
      );
      expect(r.json?.error, args.join(" ")).toMatchObject({
        code: "SHOWN_AS_REVEALS_NAME",
      });
      expect(JSON.stringify(r.json)).not.toMatch(/sister ide/i);
    };
    // Its shown_as holds the pilgrim's hidden name.
    await refused("Marrow", "--shown-as", "a friend of Sister Ide");
    // Its hidden name is already in another shown_as.
    expect(
      (
        await bardoIn(
          dir,
          "add",
          "npc",
          "Quillon",
          "--shown-as",
          "a tall figure",
          "--at",
          "lantern-inn",
        )
      ).code,
    ).toBe(0);
    await refused("Pilgrim", "--shown-as", "a hooded stranger");
    await refused("Hooded", "--shown-as", "a quiet monk");
    // Without --shown-as nothing is hidden: no refusal.
    expect(
      (await bardoIn(dir, "add", "npc", "Marrow", "--at", "lantern-inn")).code,
    ).toBe(0);
    const c = await bardoIn(chain(2), "check", "--json");
    expect(c.code).toBe(2);
    expect(
      dataOf<{ errors: { code: string; path?: string }[] }>(c).errors,
    ).toContainEqual(
      expect.objectContaining({
        code: "SHOWN_AS_REVEALS_NAME",
        path: "npcs/hooded-pilgrim.md",
      }),
    );
  });
});

describe("review r2 R3, R4, R5: secrecy by classification, not by value", () => {
  it("a secret counter changed after the secret was written stays hidden in refusals (R3)", async () => {
    const dir = fresh();
    edit(dir, "characters/wren.md", "  hp: 8", "  hp: 73142");
    edit(
      dir,
      "characters/wren.md",
      "---\n\nA wiry",
      "secret:\n  hp: 73142\n---\n\nA wiry",
    );
    expect((await bardoIn(dir, "counter", "wren", "hp", "+1000000")).code).toBe(
      0,
    );
    const outs = await collect(dir, [
      ["roll", "d6+HP", "--who", "wren"],
      ["roll", "d6+HP", "--who", "wren", "--reason", "Test"],
      ["fight", "start", "wren", "hollis", "--initiative", "d6+HP"],
    ]);
    expect(leaked(outs, [tok("1?073142"), tok("73142")])).toEqual([]);
    expect(outs.every((o) => o.out.includes("BAD_DICE"))).toBe(true);
  });

  // a number is never hidden by value (issue #67): a roll total equal to a secret shows, as the
  // roll does; only a total a secret stat fed into is hidden (shownRoll, R5)
  it("history shows a roll total equal to a secret number, as the roll did (R4, issue #67)", async () => {
    const dir = fresh();
    edit(
      dir,
      "characters/wren.md",
      "---\n\nA wiry",
      "secret:\n  debt: 12\n---\n\nA wiry",
    );
    const roll = await bardoIn(
      dir,
      "roll",
      "d2>=1+11",
      "--who",
      "wren",
      "--reason",
      "Test",
      "--json",
    );
    expect(dataOf<{ total: unknown }>(roll).total).toBe(12);
    const h = await bardoIn(dir, "history", "--rolls", "--json");
    expect(dataOf<{ rolls: { total: unknown }[] }>(h).rolls[0]?.total).toBe(12);
    const gm = await bardoIn(dir, "history", "--rolls", "--gm", "--json");
    expect(dataOf<{ rolls: { total: unknown }[] }>(gm).rolls[0]?.total).toBe(
      12,
    );
  });

  it("history after the secret was removed keeps a secret-derived total hidden (R5)", async () => {
    const dir = fresh();
    edit(dir, "characters/wren.md", "  wits: 2", "  wits: 9731");
    edit(
      dir,
      "characters/wren.md",
      "---\n\nA wiry",
      "secret:\n  wits: 9731\n---\n\nA wiry",
    );
    expect(
      (
        await bardoIn(
          dir,
          "roll",
          "d2+WITS",
          "--who",
          "wren",
          "--reason",
          "Test",
        )
      ).code,
    ).toBe(0);
    // The GM makes wits public, and much lower.
    edit(dir, "characters/wren.md", "secret:\n  wits: 9731\n", "");
    edit(dir, "characters/wren.md", "  wits: 9731", "  wits: 2");
    expect((await bardoIn(dir, "check", "--accept")).code).toBe(0);
    const outs = await collect(dir, [
      ["history", "--rolls"],
      ["history", "--rolls", "--as", "wren"],
      ["history"],
    ]);
    expect(leaked(outs, [tok("973\\d")])).toEqual([]);
    const h = await bardoIn(dir, "history", "--rolls", "--json");
    expect(dataOf<{ rolls: { total: unknown }[] }>(h).rolls[0]?.total).toBe(
      HIDDEN,
    );
    const gm = await bardoIn(dir, "history", "--rolls", "--gm");
    expect(gm.stdout).toMatch(/= 973[23]/);
  });
});

// ---- review r3 -------------------------------------------------------------------------------
// The third review found close variants of the round-2 fixes. Each block is one of them.

describe("review r3 F1: a fight remembers which initiative used a secret stat", () => {
  it("fight status keeps a secret-derived initiative hidden after the secret is removed", async () => {
    const dir = fresh();
    edit(dir, "characters/wren.md", "  wits: 2", "  wits: 9731");
    edit(
      dir,
      "characters/wren.md",
      "---\n\nA wiry",
      "secret:\n  wits: 9731\n---\n\nA wiry",
    );
    const start = await bardoIn(
      dir,
      "fight",
      "start",
      "wren",
      "tamsin",
      "--initiative",
      "d2+WITS",
      "--json",
    );
    expect(start.code, start.stdout).toBe(0);
    // The GM makes wits public, and much lower, in the middle of the fight.
    edit(dir, "characters/wren.md", "secret:\n  wits: 9731\n", "");
    edit(dir, "characters/wren.md", "  wits: 9731", "  wits: 2");
    expect((await bardoIn(dir, "check", "--accept")).code).toBe(0);
    const outs = await collect(dir, [
      ["fight"],
      ["fight", "turn"],
      ["fight", "join", "hollis"],
      ["fight", "leave", "tamsin"],
      ["fight", "end"],
    ]);
    expect(leaked(outs, [tok("973\\d")])).toEqual([]);
    expect(outs.some((o) => o.out.includes(HIDDEN))).toBe(true);
    // The GM still sees it.
    const gm = await bardoIn(dir, "history", "--rolls", "--gm");
    expect(gm.stdout).toMatch(/= 973[23]/);
  });

  it("the initiative of a combatant without a secret stat stays visible", async () => {
    const dir = fresh();
    const start = await bardoIn(
      dir,
      "fight",
      "start",
      "wren",
      "tamsin",
      "--initiative",
      "d2+100",
      "--json",
    );
    expect(start.code).toBe(0);
    const status = await bardoIn(dir, "fight", "--json");
    const order = dataOf<{ order: { init: unknown }[] }>(status).order;
    expect(order.every((c) => typeof c.init === "number")).toBe(true);
  });
});

describe("review r3 F2: check protects the names of every header that parses", () => {
  it("a duplicate-id file's hidden name stays out of check's paths and messages", async () => {
    const dir = fresh();
    writeFileSync(
      join(dir, "npcs/vesper.md"),
      '---\nbardo: npc\nid: hollis\nname: "Vesper"\nshown_as: "a veiled visitor"\nat: lantern-inn\nsecret:\n  sigil: "ravenmark"\n---\n',
    );
    const outs = await collect(dir, [["check"]]);
    expect(leaked(outs, [/vesper/i, /ravenmark/i])).toEqual([]);
    const all = outs.map((o) => o.out).join("\n");
    expect(all).toMatch(/DUPLICATE_ID/);
    // a file name holds the name in lower case: [hidden], not the disguise (issue #66)
    expect(all).toMatch(/npcs\/\[hidden\]\.md/);
  });
});

describe("review r3 F6: check reports a broken bardo.json, and check --gm repairs", () => {
  it("a broken bardo.json is reported with its real path and error, names still hidden", async () => {
    const dir = fresh();
    sisterIde(dir);
    expect((await bardoIn(dir, "check", "--accept")).code).toBe(0);
    writeFileSync(join(dir, "bardo.json"), "{");
    const outs = await collect(dir, [["check"]]);
    expect(leaked(outs, SISTER)).toEqual([]);
    const r = await bardoIn(dir, "check", "--json");
    expect(r.code).toBe(2);
    const errors = dataOf<{ errors: { code: string; path?: string }[] }>(
      r,
    ).errors;
    expect(errors).toContainEqual(
      expect.objectContaining({ code: "BAD_CAMPAIGN", path: "bardo.json" }),
    );
    const text = await bardoIn(dir, "check");
    expect(text.stdout).toMatch(/error BAD_CAMPAIGN: .*\(bardo\.json\)/);
    expect(text.stdout).not.toMatch(/The party view could not be built/);
  });

  it("check --gm shows real paths and names, marked as GM output", async () => {
    const dir = fresh();
    sisterIde(dir);
    const party = await bardoIn(dir, "check");
    expect(party.stdout).toMatch(/npcs\/a hooded pilgrim\.md/);
    expect(party.stdout).toMatch(/run bardo check --gm to see real file paths/);
    const pj = await bardoIn(dir, "check", "--json");
    expect(JSON.stringify(pj.json)).toMatch(
      /run bardo check --gm to see real file paths/,
    );
    const gm = await bardoIn(dir, "check", "--gm");
    expect(gm.stdout).toMatch(/^GM VIEW \(spoilers\)/);
    expect(gm.stdout).toMatch(/npcs\/sister-ide\.md/);
    expect(gm.stdout).not.toMatch(/check --gm to see real file paths/);
    const gj = await bardoIn(dir, "check", "--gm", "--json");
    expect(gj.json).toMatchObject({ ok: true, data: { view: "gm" } });
    expect(JSON.stringify(gj.json)).toMatch(/npcs\/sister-ide\.md/);
    // A check with nothing hidden gets no such hint.
    const plain = await bardoIn(fresh(), "check");
    expect(plain.stdout).not.toMatch(/check --gm/);
  });

  it("RECOVERY_CONFLICT names check --gm, and check --gm shows the journal's real paths", async () => {
    const dir = fresh();
    sisterIde(dir);
    const crashed = bardoBin(
      dir,
      ["counter", "sister-ide", "hp", "-1", "--json"],
      { BARDO_TESTING: "1", BARDO_TEST_FAULT: "journal" },
    );
    expect(crashed.code, crashed.stdout + crashed.stderr).toBe(86);
    edit(dir, "npcs/sister-ide.md", "  hp: 7", "  hp: 5");
    const r = await bardoIn(dir, "time", "--json");
    expect(r.json?.error).toMatchObject({ code: "RECOVERY_CONFLICT" });
    expect(
      String((r.json?.error as { hint?: string } | undefined)?.hint),
    ).toMatch(/run bardo check --gm to see real file paths/);
    expect(JSON.stringify(r.json)).not.toMatch(/sister/i);
    const gm = await bardoIn(dir, "check", "--gm");
    expect(gm.stdout).toMatch(/^GM VIEW \(spoilers\)/);
    expect(gm.stdout + gm.stderr).toMatch(/npcs\/sister-ide\.md/);
  });
});

describe("review r3 F3: control characters are stripped before the last redaction", () => {
  const ESC = "\u001b";
  // The name split by a control character, as the lens would see it before cleaning.
  const SPLIT = [/sister[- ]ide/i, new RegExp(`sis(\\\\u001b|${ESC})ter`, "i")];
  // An escape, a C1 control, a zero-width space and a bidi override.
  for (const c of [ESC, "\u0085", "\u200b", "\u202e"])
    it(`in prose, in text and JSON alike (U+${c.charCodeAt(0).toString(16).padStart(4, "0")})`, async () => {
      const dir = fresh();
      edit(
        dir,
        "npcs/hooded-pilgrim.md",
        "A pilgrim in a grey hood",
        `Sis${c}ter Ide is waiting. A pilgrim in a grey hood`,
      );
      const outs = await collect(dir, [["scene"], ["scene", "--as", "wren"]]);
      expect(leaked(outs, [...SPLIT, new RegExp(`sis${c}ter`, "iu")])).toEqual(
        [],
      );
      expect(outs[0]?.out).toMatch(/a hooded pilgrim is waiting/i);
      expect(outs.map((o) => o.out).join("")).not.toMatch(
        /\\u(001b|0085|200b|202e)/,
      );
    });
  it("in error messages and hints", async () => {
    const dir = fresh();
    const outs = await collect(dir, [
      ["counter", "wren", `Sis${ESC}ter Ide`, "-1"],
      ["rules", "show", `Sis${ESC}ter Ide`],
    ]);
    expect(leaked(outs, SPLIT)).toEqual([]);
  });
  it("in warnings (a lock taken over)", async () => {
    const dir = fresh();
    const outs = await collect(
      dir,
      [["roll", "d6", "--reason", "Test"]],
      () => {
        mkdirSync(join(dir, ".bardo"), { recursive: true });
        writeFileSync(
          join(dir, ".bardo/lock"),
          JSON.stringify({
            pid: 123,
            host: `Sis${ESC}ter Ide`,
            ts: 0,
            token: "r3",
          }),
        );
      },
    );
    expect(outs.every((o) => o.out.includes("LOCK_TAKEN_OVER"))).toBe(true);
    expect(leaked(outs, SPLIT)).toEqual([]);
  });
});

describe("review r3 F4: hidden names never rewrite Bardo's fixed values", () => {
  /** Hidden NPCs named End, Party and Turn, who talk about each other in their prose. */
  const protocolNames = async () => {
    const dir = fresh();
    edit(dir, "npcs/hooded-pilgrim.md", 'name: "Sister Ide"', 'name: "End"');
    edit(
      dir,
      "npcs/hooded-pilgrim.md",
      "A pilgrim in a grey hood",
      "End waits for Party. A pilgrim in a grey hood",
    );
    for (const [id, name, shown] of [
      ["tall-stranger", "Party", "a tall stranger"],
      ["short-stranger", "Turn", "a short stranger"],
    ] as const)
      writeFileSync(
        join(dir, `npcs/${id}.md`),
        `---\nbardo: npc\nid: ${id}\nname: "${name}"\nshown_as: "${shown}"\nat: lantern-inn\n---\n\n${name} sits with Turn by the hearth.\n`,
      );
    const c = await bardoIn(dir, "check", "--accept", "--json");
    expect(c.code, c.stdout).toBe(0);
    return dir;
  };
  const NAMES = [/\bEnd waits/, /\bParty sits/, /\bTurn sits/, /with Turn\b/];
  /** Every string value under a fixed field, across one JSON output. */
  const fixedValues = (v: unknown, k: string | null, out: string[]) => {
    if (Array.isArray(v)) for (const x of v) fixedValues(x, k, out);
    else if (typeof v === "object" && v !== null)
      for (const [k2, x] of Object.entries(v)) fixedValues(x, k2, out);
    else if (typeof v === "string" && k !== null && FIXED_FIELDS.has(k))
      out.push(v);
    return out;
  };

  it("in JSON: action, view, kind, command, code and status stay whole", async () => {
    const dir = await protocolNames();
    const json = async (...args: string[]) => {
      const r = await bardoIn(dir, ...args, "--json");
      expect(r.code, `${args.join(" ")}: ${r.stdout}`).not.toBe(5);
      return r.json as Record<string, unknown>;
    };
    const scene = await json("scene");
    expect(scene).toMatchObject({ command: "scene", data: { view: "party" } });
    const kinds = (
      scene.data as { scenes: { present: { kind: string }[] }[] }
    ).scenes[0]?.present.map((p) => p.kind);
    expect(new Set(kinds)).toEqual(new Set(["npc", "character"]));
    expect(await json("scene", "--as", "wren")).toMatchObject({
      data: { view: "character" },
    });
    expect(await json("fight", "start", "wren", "hollis")).toMatchObject({
      data: { action: "start" },
    });
    expect(await json("fight")).toMatchObject({ data: { action: "status" } });
    expect(await json("fight", "turn")).toMatchObject({
      data: { action: "turn" },
    });
    expect(await json("fight", "end")).toMatchObject({
      data: { action: "end" },
    });
    expect(await json("fight")).toMatchObject({
      ok: false,
      error: { code: "NO_FIGHT" },
    });
    expect(await json("rules", "show", "struggle")).toMatchObject({
      data: { view: "party", status: "draft" },
    });
    const outs: unknown[] = [scene];
    for (const args of [
      ["rules", "approve", "struggle"],
      ["roll", "--check", "struggle", "--who", "tamsin", "--vs", "hollis"],
      ["history", "-n", "50"],
      ["history", "--rolls"],
      ["time", "schedule", "Rain.", "--in", "5m"],
      ["time", "schedule", "--list"],
      ["counter", "wren", "hp", "-1"],
      ["check"],
      ["undo"],
    ])
      outs.push(await json(...args));
    const fixed = outs.flatMap((o) => fixedValues(o, null, []));
    expect(fixed.length).toBeGreaterThan(20);
    // Fixed values are Bardo's own words and codes, never a shown_as.
    expect(
      fixed.filter((v) => !/^[a-z_]+$|^[A-Z_]+$|^[0-9a-f]+$/.test(v)),
    ).toEqual([]);
    const all = JSON.stringify(outs);
    expect(NAMES.filter((re) => re.test(all)).map(String)).toEqual([]);
    expect(all).toMatch(/a hooded pilgrim waits for a tall stranger/);
  });

  it("in text: Bardo's own words stay, the names in campaign text are hidden", async () => {
    const dir = await protocolNames();
    const text = async (...args: string[]) => {
      const r = await bardoIn(dir, ...args);
      return r.stdout + r.stderr;
    };
    const scene = await text("scene");
    expect(scene).toMatch(/^Party view \(player-safe\)\. Party: Wren \[wren\]/);
    expect(scene).toMatch(/a hooded pilgrim waits for a tall stranger/);
    expect(scene).toMatch(/a tall stranger sits with a short stranger/);
    expect(await text("fight", "start", "wren", "hollis")).toMatch(
      /Round 1: Wren's turn\./,
    );
    expect(await text("fight", "turn")).toMatch(/Round 1: Hollis's turn\./);
    expect(await text("fight", "end")).toMatch(/^The fight ends after/);
    const all = [scene, await text("scene", "--as", "wren")].join("\n");
    expect(NAMES.filter((re) => re.test(all)).map(String)).toEqual([]);
  });
});

describe("review r3 F5, issue #67: a secret number in campaign prose shows, and check says so", () => {
  const vault = async () => {
    const dir = fresh();
    edit(
      dir,
      "npcs/hooded-pilgrim.md",
      "---\n\nA pilgrim in a grey hood",
      "secret:\n  minute: 12\n---\n\nThe vault opens at 00:12, room r-12. A pilgrim in a grey hood",
    );
    return dir;
  };
  it("scene shows it, and check warns SECRET_NOT_HIDEABLE rather than claim it is hidden", async () => {
    const dir = await vault();
    const c = await bardoIn(dir, "check", "--json");
    const codes = dataOf<{ warnings: { code: string }[] }>(c).warnings.map(
      (x) => x.code,
    );
    expect(codes).toContain("SECRET_NOT_HIDEABLE");
    expect(codes).not.toContain("SECRET_IN_PROSE");
    const outs = await collect(dir, [["scene"], ["scene", "--as", "wren"]]);
    for (const o of outs) expect(o.out).toMatch(/00:12/);
  });
  it("Bardo's own clock text, roll ids and counts keep the number", async () => {
    const dir = await vault();
    expect((await bardoIn(dir, "time", "advance", "12m")).code).toBe(0);
    const t = await bardoIn(dir, "time");
    expect(t.stdout).toMatch(/00:12/);
    const tj = await bardoIn(dir, "time", "--json");
    expect(tj.json).toMatchObject({
      data: { clock: { minute: 12, text: expect.stringMatching(/00:12/) } },
    });
    // Roll ids r-<seq>: get to event 12 with rolls.
    for (let i = 0; i < 14; i++)
      await bardoIn(
        dir,
        "roll",
        "d6",
        "--who",
        "wren",
        "--reason",
        `Roll ${i}`,
      );
    const h = await bardoIn(dir, "history", "--rolls", "--json");
    expect(JSON.stringify(h.json)).toMatch(/"r-12"/);
    const ht = await bardoIn(dir, "history", "--rolls");
    expect(ht.stdout).toMatch(/^r-12 /m);
  });
});

describe("review r4 F1: entries of campaign maps are campaign content, whatever their keys", () => {
  /** Wren's role fact under `key`, with `value`; the pilgrim renamed to `name` if given. */
  const fact = (key: string, value: string, name?: string) => {
    const dir = fresh();
    edit(
      dir,
      "characters/wren.md",
      '  role: "scout"',
      `  ${key}: ${JSON.stringify(value)}`,
    );
    if (name)
      edit(
        dir,
        "npcs/hooded-pilgrim.md",
        'name: "Sister Ide"',
        `name: "${name}"`,
      );
    return dir;
  };
  const views = [["scene"], ["scene", "--as", "wren"]] as const;
  it("the review's reproduction: a fact named action holding a split protocol-word name", async () => {
    const dir = fact("action", "Tu\u200brn", "Turn");
    const outs = await collect(dir, views);
    expect(leaked(outs, [/\bTurn\b/, /Tu\\u200brn/])).toEqual([]);
    const j = await bardoIn(dir, "scene", "--as", "wren", "--json");
    expect(
      dataOf<{ sheet: { facts: Record<string, unknown> } }>(j).sheet.facts,
    ).toMatchObject({ action: "a hooded pilgrim" });
    const t = await bardoIn(dir, "scene", "--as", "wren");
    expect(t.stdout).toMatch(/action="a hooded pilgrim"/);
  });
  it("the close variant: a fact named action holding a split ordinary name", async () => {
    const dir = fact("action", "Sis\u200bter Ide");
    const outs = await collect(dir, views);
    expect(leaked(outs, SISTER)).toEqual([]);
    const j = await bardoIn(dir, "scene", "--as", "wren", "--json");
    expect(
      dataOf<{ sheet: { facts: Record<string, unknown> } }>(j).sheet.facts,
    ).toMatchObject({ action: "a hooded pilgrim" });
  });
  for (const key of ["kind", "type", "view", "code", "command", "mode"])
    it(`a fact named ${key}, plain or split, with the name whole or split`, async () => {
      for (const [value, name] of [
        ["Turn", "Turn"],
        ["Tu\u00adrn", "Turn"],
        ["Sister Ide", undefined],
        ["Sis\u202ester Ide", undefined],
      ] as const) {
        const dir = fact(key, value, name);
        const outs = await collect(dir, views);
        expect(leaked(outs, [...SISTER, /\bTurn\b/])).toEqual([]);
      }
    });
  // the party's own number stays theirs, whatever an NPC keeps secret (issue #67)
  it("a counter named like one of Bardo's counts shows the party's number, equal to a secret or not", async () => {
    const dir = fresh();
    edit(
      dir,
      "characters/wren.md",
      "  stress: 0",
      "  stress: 0\n  round: 4321",
    );
    edit(
      dir,
      "npcs/hollis.md",
      "---\n\nThe",
      "secret:\n  debt: 4321\n---\n\nThe",
    );
    const outs = await collect(dir, [["scene", "--as", "wren"]]);
    for (const o of outs) expect(o.out).toMatch(/4321/);
  });
  it("Bardo's own words stay in the same outputs", async () => {
    const dir = fact("action", "Tu\u200brn", "Turn");
    const t = await bardoIn(dir, "scene");
    expect(t.stdout).toMatch(/^Party view \(player-safe\)\. Party: /);
    expect(
      (await bardoIn(dir, "fight", "start", "wren", "hollis")).stdout,
    ).toMatch(/Round 1: Wren's turn\./);
  });
});

describe("review r4 F1: the last net over rendered text never exempts campaign-derived text", () => {
  const lens = makeLens(
    { kind: "party" },
    {
      config: { ...defaultConfig("T"), party: ["wren"] },
      entities: new Map(
        [
          '---\nbardo: character\nid: wren\nname: "Wren"\n---\n',
          '---\nbardo: npc\nid: stranger\nname: "Turn"\nshown_as: "a short stranger"\n---\n',
          '---\nbardo: npc\nid: tall\nname: "Round"\nshown_as: "a tall stranger"\n---\n',
        ].map((t) => {
          const { header, body } = parseEntityFile(t);
          if (!header) throw new Error("no header");
          return [header.id, { path: `npcs/${header.id}.md`, header, body }];
        }),
      ),
      claims: [],
    },
  );
  const net = (render: (d: never) => string, data: unknown) => {
    const d = redactStrings(lens, data);
    return lastNet(
      lens,
      render(d as never),
      render(markData(d, "\u0002", "\u0003") as never),
    );
  };
  type AB = { a: string; b: string };
  it("a protocol-word name that campaign text spells is hidden; Bardo's word stays", () => {
    expect(
      net((d: AB) => `Round 1: ${d.a}${d.b} waits.`, { a: "Tu", b: "rn" }),
    ).toBe("a tall stranger 1: a short stranger waits.");
    expect(
      net((d: AB) => `Round 1: ${d.a}'s turn.`, { a: "Wren", b: "" }),
    ).toBe("Round 1: Wren's turn.");
    // Campaign text next to Bardo's text.
    expect(
      net((d: AB) => `${d.a}rn waits. Round 1.`, { a: "Tu", b: "" }),
    ).toMatch(/^a short stranger waits/);
  });
  it("a renderer that treats marked data differently gets no exemption", () => {
    const r = (d: AB) => `Round ${d.a.length}: ${d.a}.`;
    expect(net(r, { a: "Wren", b: "" })).toBe("a tall stranger 4: Wren.");
    expect(lastNet(lens, "Round 1.", null)).toBe("a tall stranger 1.");
  });
  it("marks pair up or the source is unknown", () => {
    expect(dataRanges("a\u0002bc\u0003d", "abcd")).toEqual([[1, 3]]);
    expect(dataRanges("a\u0002bc", "abc")).toBeNull();
    expect(dataRanges("a\u0003bc", "abc")).toBeNull();
    expect(dataRanges("a\u0002b\u0003", "ax")).toBeNull();
  });
});

describe("review r4 F2: invisible characters in protected metadata are refused at the source", () => {
  /** The review's reproduction: the name and the secret each split, and prose that spells them. */
  const metadata = (name: string, secret: string) => {
    const dir = fresh();
    edit(
      dir,
      "npcs/hooded-pilgrim.md",
      'name: "Sister Ide"',
      `name: "${name}"`,
    );
    edit(
      dir,
      "npcs/hooded-pilgrim.md",
      'carries: "the cellar key"',
      `carries: "${secret}"`,
    );
    const notice = join(dir, "rules/notice.md");
    writeFileSync(
      notice,
      `${readFileSync(notice, "utf8")}\n${name} carries ${secret}.\nSister Ide carries the cellar key.\n`,
    );
    return dir;
  };
  const SECRET = [...SISTER, /cellar key/i, /cellar\u200b key/i];
  for (const [name, secret, field] of [
    [
      "Sis\u200bter Ide",
      "the cellar\u200b key",
      /name holds a control or invisible character/,
    ],
    ["Sis\u200bter Ide", "the cellar key", /name holds/],
    ["Sister Ide", "the cellar\u200b key", /A secret: value holds/],
    ["Sis\u00adter Ide", "the cellar key", /name holds/],
    ["Sister Ide", "the cellar\u202e key", /A secret: value holds/],
  ] as const)
    it(`check names the field, and no view prints it (${JSON.stringify(name)}, ${JSON.stringify(secret)})`, async () => {
      const dir = metadata(name, secret);
      const c = await bardoIn(dir, "check", "--json");
      expect(c.code).toBe(2);
      const errors = (
        c.json as {
          error?: unknown;
          data?: { errors: { code: string; message: string; path?: string }[] };
        }
      ).data?.errors;
      const bad = errors?.find((e) => e.code === "BAD_FILE");
      expect(bad?.message).toMatch(field);
      expect(bad?.message).toMatch(/\[INVISIBLE_CHARACTER\]/);
      expect(bad?.path).toBe("npcs/hooded-pilgrim.md");
      const outs = await collect(dir, [
        ["check"],
        ["rules", "show", "notice"],
        ["scene"],
      ]);
      expect(leaked(outs, SECRET)).toEqual([]);
      // Commands that read entities fail closed with BAD_FILE.
      const r = await bardoIn(dir, "rules", "show", "notice", "--json");
      expect(r.code).not.toBe(0);
      expect(r.json).toMatchObject({ ok: false, error: { code: "BAD_FILE" } });
    });
  it("add refuses one in the name, --shown-as or a --secret value with BAD_INPUT", async () => {
    const dir = fresh();
    for (const c of ["\u200b", "\u00ad", "\u202e", "\u0085", "\u001b"])
      for (const args of [
        ["add", "npc", `Sis${c}ter Vey`, "--shown-as", "a grey nun"],
        ["add", "npc", "Sister Vey", "--shown-as", `a grey${c} nun`],
        ["add", "npc", "Sister Vey", "--secret", `carries=the vault${c} key`],
      ]) {
        const r = await bardoIn(dir, ...args, "--json");
        expect(r.json, JSON.stringify(args)).toMatchObject({
          ok: false,
          error: { code: "BAD_INPUT" },
        });
        expect(JSON.stringify(r.json)).not.toMatch(/vey|grey nun|vault/i);
      }
    expect((await bardoIn(dir, "check", "--json")).code).toBe(0);
  });
});

// ---- M3: the world -----------------------------------------------------------------------
describe("M3: the world keeps every planted secret out of player views", () => {
  let dir = "";
  let hidden = ""; // the generated settlement given a shown_as
  const outputs: Ran[] = [];
  const run = async (...args: string[]) => {
    const r = await bardoIn(dir, ...args);
    outputs.push({ args, out: r.stdout + r.stderr });
    return r;
  };
  const both = async (
    args: string[],
    opts: { fails?: string; mutates?: boolean; keep?: boolean } = {},
  ) => {
    for (const json of [false, true]) {
      const a = json ? [...args, "--json"] : args;
      const r = await run(...a);
      if (opts.fails) {
        expect(r.code, `${a.join(" ")}: ${r.stdout}${r.stderr}`).not.toBe(0);
        if (json)
          expect(r.json?.error, a.join(" ")).toMatchObject({
            code: opts.fails,
          });
        continue;
      }
      expect(r.code, `${a.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
      if (opts.mutates && (!json || !opts.keep))
        expect((await run("undo")).code).toBe(0);
    }
  };
  const planted3 = () => [
    ...PLANTED,
    new RegExp(`\\b${hidden}\\b`, "i"),
    /GMLEAK-ERA/i,
  ];

  beforeAll(async () => {
    dir = await planted();
    // A pack whose words collide with the hidden names and the secrets.
    const pack = JSON.parse(serializePack(DEFAULT_PACK));
    pack.festivals = [
      "Festival of Sister Ide",
      "Feast of the cellar key",
      "Silverbriar Night",
    ];
    for (const k of Object.keys(pack.weather.kinds))
      pack.weather.kinds[k].text = `Sister Ide feels the ${k} near Silverbriar`;
    // the good is named exactly like the pilgrim's secret
    const swap = (g: string) => (g === "grain" ? "the cellar key" : g);
    pack.goods = pack.goods.map((g: { name: string }) => ({
      ...g,
      name: swap(g.name),
    }));
    for (const t of Object.values(pack.terrains) as { goods: string[] }[])
      t.goods = t.goods.map(swap);
    pack.signs.shortage = "{good} is scarce, says Sister Ide";
    pack.signs.glut = "{good} is plentiful at Silverbriar";
    pack.signs.caravan = "a caravan brought {good} for Sister Ide";
    pack.eras[0].name = "GMLEAK-ERA";
    writeFileSync(join(dir, "rules/world/pack.json"), serializePack(pack));
    const s = await bardoIn(
      dir,
      "world",
      "seed",
      "--regions",
      "2",
      "--seed",
      "a1b2c3d4",
      "--join",
      "square",
      "--routines",
      "--json",
    );
    expect(s.code, s.stdout).toBe(0);
    // The settlement the square was joined to gets a shown_as: its generated name is hidden.
    const square = readFileSync(join(dir, "places/square.md"), "utf8");
    const anchor = /- ([a-z]+-[0-9a-f]{6}): \d+/.exec(square)?.[1] as string;
    const file = join(dir, `places/${anchor}.md`);
    const text = readFileSync(file, "utf8");
    hidden = /name: "([^"]+)"/.exec(text)?.[1] as string;
    writeFileSync(
      file,
      text.replace(/name: "[^"]+"\n/, `$&shown_as: "a misty hamlet"\n`),
    );
    const c = await bardoIn(dir, "check", "--accept", "--json");
    expect(c.code, c.stdout).toBe(0);
    // The party walks there: past the square, then by the road.
    expect(
      (await bardoIn(dir, "move", "wren", "tamsin", "--to", "square")).code,
    ).toBe(0);
    const t = await bardoIn(dir, "travel", "wren", "tamsin", "--to", anchor);
    expect(t.code, t.stdout).toBe(0);
    // Let the months pass until news reaches the party from a place it has been.
    for (let i = 0; i < 12; i++) {
      const w = await bardoIn(dir, "world", "--json");
      if ((w.json?.data as { events: unknown[] } | undefined)?.events.length)
        break;
      await bardoIn(dir, "time", "advance", "30d");
    }
  });

  it("world, world line, scene and time", async () => {
    await both(["world"]);
    await both(["scene"]);
    await both(["scene", "--as", "wren"]);
    await both(["time"]);
    const w = await bardoIn(dir, "world", "--json");
    const data = w.json?.data as {
      places: { weather: unknown; prices: unknown[] }[];
      events: unknown[];
      date: { nextFestival: unknown };
    };
    expect(data.places[0]?.prices.length).toBeGreaterThan(0);
    expect(data.events.length).toBeGreaterThan(0);
    expect(data.date.nextFestival).not.toBeNull();
  });

  it(
    "world seed, world pack use and world routine, done and refused",
    async () => {
      await both(["world", "seed"]); // nothing to fill
      await both(["world", "seed", "--regions", "3"], { mutates: true });
      await both(["world", "seed", "--seed", "00000000"], {
        fails: "WORLD_CONFLICT",
      });
      await both(["world", "seed", "--join", "nowhere-at-all"], {
        fails: "UNKNOWN_ENTITY",
      });
      await both(["world", "pack", "use", "neutral"], { mutates: true });
      await both(["world", "pack", "use", "elvish"], { fails: "USAGE" });
      await both(
        [
          "world",
          "routine",
          "hooded-pilgrim",
          "--home",
          "lantern-inn",
          "--slot",
          "08:00-18:00 silverbriar",
        ],
        { mutates: true, keep: true },
      );
      await both(
        [
          "world",
          "routine",
          "hooded-pilgrim",
          "--home",
          "lantern-inn",
          "--slot",
          "08:00-30:00 silverbriar",
        ],
        { fails: "BAD_ROUTINE" },
      );
      await both(["world", "routine", "wren", "--resume"], {
        fails: "NOT_A_CHARACTER",
      });
      await both(
        [
          "move",
          "hooded-pilgrim",
          "--to",
          "ford",
          "--force",
          "--reason",
          "Slips away",
        ],
        {
          mutates: true,
          keep: true,
        },
      );
      await both(["scene"]);
      await both(["fight", "start", "wren", "tamsin", "hooded-pilgrim"], {
        fails: "NOT_HERE",
      });
      await both(["world", "routine", "hooded-pilgrim", "--resume"], {
        mutates: true,
        keep: true,
      });
      await both(["world", "routine", "hooded-pilgrim", "--resume"], {
        mutates: true,
      });
      await both(["history", "-n", "500"]);
      await both(["check"]);
      // some 40 commands, world seeds among them: half a second alone, past the 5 s default
      // on a loaded runner (CI run 46947375594)
    },
    30_000 * SLOW,
  );

  it("every JSON key is a protocol word, and every fixed value is Bardo's own", () => {
    const keys = new Set<string>();
    const fixed: string[] = [];
    const walk = (v: unknown, parent: string | null) => {
      if (Array.isArray(v)) for (const x of v) walk(x, parent);
      else if (typeof v === "object" && v !== null)
        for (const [k, x] of Object.entries(v)) {
          // the entries of campaign maps, and check's counts, are not schema keys
          if (
            parent === null ||
            !(CAMPAIGN_MAPS.has(parent) || parent === "counts")
          )
            keys.add(k);
          if (typeof x === "string" && FIXED_FIELDS.has(k)) fixed.push(x);
          walk(x, k);
        }
    };
    for (const o of outputs)
      if (o.args.includes("--json")) walk(JSON.parse(o.out.trim()), null);
    for (const k of ["world", "weather", "prices", "festival", "events"])
      expect(keys.has(k), k).toBe(true);
    expect(
      [...keys].filter((k) => !PROTOCOL_WORDS.has(k.toLowerCase())),
    ).toEqual([]);
    expect(fixed.filter((v) => !/^[a-z_]+$|^[A-Z_]+$/.test(v))).toEqual([]);
  });

  it("nothing leaked, the collisions were really exercised, and --gm shows it all", async () => {
    const leaks = outputs.flatMap((o) =>
      planted3()
        .filter((re) => re.test(o.out))
        .map((re) => `${o.args.join(" ")} -> ${re}`),
    );
    expect(leaks).toEqual([]);
    const all = outputs.map((o) => o.out).join("\n");
    expect(all).toMatch(/a misty hamlet/);
    expect(all).toMatch(/a hooded pilgrim feels the/);
    expect(all).toMatch(/\[hidden\] \d+/); // the good named like a secret, with its price
    expect(all).toMatch(/World at a misty hamlet/);
    const gm = await bardoIn(dir, "world", "--gm");
    expect(gm.stdout).toMatch(/^GM VIEW \(spoilers\)/);
    for (const re of [
      /GMLEAK-ERA/,
      /Sister Ide/,
      new RegExp(hidden),
      /cellar key/,
    ])
      expect(gm.stdout).toMatch(re);
    const gmJson = await bardoIn(dir, "world", "--gm", "--json");
    expect(gmJson.json?.data).toMatchObject({ view: "gm" });
  });
});
