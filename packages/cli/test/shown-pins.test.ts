// Pins what every command family shows, byte for byte, in text and in --json, in the party
// view, --as and --gm, on a campaign planted with secrets. The dice are seeded (node:crypto's
// randomInt is replaced), so a transcript is the same on every run; the campaign folder and
// today's date are written as <campaign> and <date>. Each family's transcript is a file under
// __pins__/: a change in what any command shows changes the file.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bardoIn, cleanup, copyExample, tempDir } from "./helpers.ts";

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
beforeEach(() => {
  dice.n = 1;
});

const edit = (dir: string, file: string, from: string, to: string) => {
  const p = join(dir, file);
  const t = readFileSync(p, "utf8");
  if (!t.includes(from)) throw new Error(`${file} lacks ${from}`);
  writeFileSync(p, t.replace(from, to));
};

/** The example with a secret stat and counter, a hidden NPC and a hidden place, adopted. */
async function planted(): Promise<string> {
  const dir = copyExample();
  made.push(join(dir, ".."));
  edit(dir, "characters/wren.md", "  hp: 8", "  hp: 73142");
  edit(
    dir,
    "characters/wren.md",
    "---\n\nA wiry",
    'secret:\n  hp: 73142\n  password: "black-sigil"\n---\n\nA wiry',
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
    '---\nbardo: place\nid: silverbriar\nname: "Silverbriar"\nshown_as: "a nameless crossing"\nexits:\n  - ford: 2\n---\n\nA river crossing.\n\n## GM only\n\nA smugglers\' cache.\n',
  );
  const r = await bardoIn(dir, "check", "--accept");
  expect(r.code, r.stdout + r.stderr).toBe(0);
  return dir;
}

/** Runs commands in one campaign and keeps everything they print, normalised. */
const transcript = (dir: string) => {
  const out: string[] = [];
  // --json writes the folder escaped: on Windows its backslashes are doubled
  const norm = (s: string) =>
    s
      .split(JSON.stringify(dir).slice(1, -1))
      .join("<campaign>")
      .split(dir)
      .join("<campaign>")
      .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, "<ts>")
      .replace(/\d{4}-\d{2}-\d{2}/g, "<date>");
  const run = async (...args: string[]) => {
    const r = await bardoIn(dir, ...args);
    out.push(
      `$ bardo ${norm(args.join(" "))}\nexit ${r.code}\n${norm(r.stdout)}${r.stderr ? `stderr: ${norm(r.stderr)}` : ""}`,
    );
    return r;
  };
  /** Text, then --json; a change the text run made is undone in between (undo is pinned too). */
  const both = async (args: string[], mutates = false) => {
    await run(...args);
    if (mutates) await run("undo");
    await run(...args, "--json");
  };
  return { run, both, text: () => `${out.join("\n")}\n` };
};

const pin = (family: string) => `./__pins__/shown-${family}.txt`;

describe("what every command family shows (pinned transcripts)", () => {
  it("init and add", async () => {
    const root = tempDir();
    made.push(root);
    const dir = join(root, "camp");
    const t = transcript(dir);
    await t.run("init", dir, "--name", "Pin Camp");
    await t.run("init", dir, "--json");
    await t.both(["add", "place", "The Yard", "--exit", "gate:3"], true);
    await t.both(["add", "place", "The Gate", "--id", "gate"], true);
    await t.both(
      [
        "add",
        "character",
        "Ash",
        "--at",
        "the-yard",
        "--fact",
        "wits=2",
        "--counter",
        "hp=5",
      ],
      true,
    );
    await t.both(
      [
        "add",
        "npc",
        "Mara Vell",
        "--at",
        "the-yard",
        "--shown-as",
        "a masked guard",
        "--secret",
        "oath=crown",
        "--gm-text",
        "She is the heir.",
        "--text",
        "A guard in a mask.",
      ],
      true,
    );
    await t.both(["add", "thing", "Rope", "--at", "ash"], true);
    await t.both(["add", "npc", "Mara Vell"]);
    await expect(t.text()).toMatchFileSnapshot(pin("init-add"));
  });

  it("scene", async () => {
    const dir = await planted();
    const t = transcript(dir);
    await t.both(["scene"]);
    await t.both(["scene", "--as", "wren"]);
    await t.both(["scene", "--gm"]);
    await t.both(["scene", "--gm", "--as", "hooded-pilgrim"]);
    await t.both(["scene", "--as", "hooded-pilgrim"]);
    await t.run(
      "learn",
      "wren",
      "She is Sister Ide.",
      "--name",
      "hooded-pilgrim",
    );
    await t.run("learn", "wren", "The pilgrim hides a key.");
    await t.both(["scene", "--as", "wren"]);
    await t.both(["scene"]);
    await expect(t.text()).toMatchFileSnapshot(pin("scene"));
  });

  it("roll and rules", async () => {
    const dir = await planted();
    const t = transcript(dir);
    await t.both(["rules"]);
    await t.both(["rules", "show", "notice"]);
    await t.both(["rules", "show", "notice", "--gm"]);
    await t.both(
      [
        "rules",
        "add",
        "climb",
        "--roll",
        "2d6+WITS",
        "--band",
        "10+:up,-9:down",
        "--tie",
        "attacker",
        "--text",
        "Climb it.",
      ],
      true,
    );
    await t.both(["rules", "add", "climb", "--roll", "2d6"]);
    await t.both(["rules", "approve", "notice"], true);
    await t.run("rules", "approve", "struggle");
    await t.both(["rules", "approve", "struggle"]);
    await t.both(["rules", "list"]);
    await t.both(["roll", "2d6+1", "--reason", "Luck"], true);
    await t.both(["roll", "2d6+WITS", "--who", "wren"], true);
    await t.both(["roll", "d6+HP", "--who", "wren", "--reason", "Grit"], true);
    await t.both(["roll", "4d6kh3"], true);
    await t.both(["roll", "6d10>=8", "--who", "tamsin"], true);
    await t.both(["roll", "--check", "notice", "--who", "wren"], true);
    await t.both(
      [
        "roll",
        "--check",
        "struggle",
        "--who",
        "tamsin",
        "--vs",
        "hooded-pilgrim",
        "--reason",
        "Shove",
      ],
      true,
    );
    await t.both(
      ["roll", "--check", "struggle", "--who", "wren", "--vs", "hollis"],
      true,
    );
    await t.run("roll", "2d6", "--reason", "Same");
    await t.run("roll", "2d6", "--reason", "Same");
    await t.both(["roll", "--check", "climb", "--who", "wren"]);
    await t.both(["roll"]);
    await expect(t.text()).toMatchFileSnapshot(pin("roll-rules"));
  });

  it("record and learn", async () => {
    const dir = await planted();
    const t = transcript(dir);
    await t.both(["record", "The bell rings."], true);
    await t.both(["record", "The thief hides.", "--gm"], true);
    await t.both(
      ["record", "A whisper.", "--who", "hooded-pilgrim,wren"],
      true,
    );
    await t.both(["record", "Water rises.", "--at", "silverbriar"], true);
    await t.both(["record", "A cart passes.", "--at", "square"], true);
    await t.both(["learn", "wren", "The bell is cracked."], true);
    await t.both(
      ["learn", "tamsin", "Hollis owes money.", "--from", "hooded-pilgrim"],
      true,
    );
    await t.both(
      ["learn", "wren", "She is Sister Ide.", "--name", "hooded-pilgrim"],
      true,
    );
    await t.run("learn", "wren", "The bell is cracked.");
    await t.both(["learn", "wren", "The bell is cracked."]);
    await t.both(
      ["learn", "wren", "--forget", "k_f74df10c5b350d81e325d5e8"],
      true,
    );
    await t.both(["learn", "nobody", "x"]);
    await expect(t.text()).toMatchFileSnapshot(pin("record-learn"));
  });

  it("time", async () => {
    const dir = await planted();
    const t = transcript(dir);
    await t.both(["time"]);
    await t.both(["time", "schedule", "The bell rings.", "--in", "5m"], true);
    await t.run("time", "schedule", "The bell rings.", "--in", "5m");
    await t.run(
      "time",
      "schedule",
      "Water rises.",
      "--in",
      "7m",
      "--at",
      "silverbriar",
    );
    await t.run("time", "schedule", "The thief flees.", "--in", "6m", "--gm");
    await t.run("time", "schedule", "Far off.", "--in", "2h", "--at", "ford");
    await t.both(["time", "schedule", "--list"]);
    await t.both(["time", "schedule", "--list", "--gm"]);
    await t.both(["time", "schedule", "--cancel", "g1", "--gm"], true);
    await t.both(["time", "advance", "10m", "--reason", "Waiting"], true);
    await t.both(["time", "advance", "3h"], true);
    await t.both(["time"]);
    await t.both(["time", "schedule", "--list", "--in", "5m"]);
    await expect(t.text()).toMatchFileSnapshot(pin("time"));
  });

  it("move and travel", async () => {
    const dir = await planted();
    const t = transcript(dir);
    await t.run("time", "schedule", "The bell rings.", "--in", "2m");
    await t.run("time", "schedule", "The thief flees.", "--in", "3m", "--gm");
    await t.both(["move", "wren", "tamsin", "--to", "square"], true);
    await t.both(["move", "hooded-pilgrim", "--to", "square"], true);
    await t.both(["move", "wren", "--to", "silverbriar"], true);
    await t.both(
      ["move", "hollis", "--to", "ford", "--force", "--reason", "A dream"],
      true,
    );
    await t.both(["travel", "wren", "tamsin", "--to", "ford"], true);
    await t.both(["travel", "wren", "--to", "old-mill", "--by", "horse"], true);
    await t.both(["travel", "hooded-pilgrim", "--to", "old-mill"], true);
    await t.both(["move", "wren", "--to", "ford"]);
    await expect(t.text()).toMatchFileSnapshot(pin("move-travel"));
  });

  it("opposed rolls with a secret stat on either side", async () => {
    const dir = await planted();
    // The pilgrim's grit is also under secret:, so its total gives it away.
    edit(dir, "npcs/hooded-pilgrim.md", "  grit: 1", "  grit: 6161");
    edit(
      dir,
      "npcs/hooded-pilgrim.md",
      '  carries: "the cellar key"',
      '  carries: "the cellar key"\n  grit: 6161',
    );
    const t = transcript(dir);
    await t.run("check", "--accept");
    await t.run("rules", "approve", "struggle");
    const vs = (who: string, other: string) => [
      "roll",
      "--check",
      "struggle",
      "--who",
      who,
      "--vs",
      other,
    ];
    await t.both(vs("tamsin", "hooded-pilgrim"), true);
    await t.both(vs("hooded-pilgrim", "tamsin"), true);
    await t.both(vs("wren", "hooded-pilgrim"), true);
    await t.both(["roll", "2d6+GRIT", "--who", "hooded-pilgrim"], true);
    await expect(t.text()).toMatchFileSnapshot(pin("opposed-secret"));
  });

  it("fight", async () => {
    const dir = await planted();
    const t = transcript(dir);
    await t.run("rules", "approve", "struggle");
    await t.both(["fight"]);
    await t.both(
      [
        "fight",
        "start",
        "wren",
        "hooded-pilgrim",
        "hollis",
        "--initiative",
        "2d6+HP",
      ],
      true,
    );
    await t.both(["fight"]);
    await t.run(
      "roll",
      "--check",
      "struggle",
      "--who",
      "wren",
      "--reason",
      "Hit",
    );
    await t.run("roll", "--check", "struggle", "--who", "hooded-pilgrim");
    await t.run("roll", "2d6", "--reason", "Plain");
    await t.both(["fight", "turn", "--note", "Steel rings"], true);
    await t.both(["fight", "join", "tamsin", "--after", "wren"], true);
    await t.both(["fight", "leave", "hollis", "--reason", "fled"], true);
    await t.both(["fight", "leave", "hooded-pilgrim"], true);
    await t.both(["fight"]);
    await t.both(["fight", "end", "--note", "A truce"], true);
    await t.both(
      ["fight", "start", "tamsin", "hollis", "--order", "hollis,tamsin"],
      true,
    );
    await t.both(["fight", "turn"]);
    await expect(t.text()).toMatchFileSnapshot(pin("fight"));
  });

  it("counter and condition", async () => {
    const dir = await planted();
    const t = transcript(dir);
    await t.both(["counter", "wren", "hp", "-1", "--reason", "Cut"], true);
    await t.both(["counter", "tamsin", "hp", "-10"], true);
    await t.both(["counter", "tamsin", "stress", "+2"], true);
    await t.both(["counter", "tamsin", "luck", "=3"], true);
    await t.both(["counter", "hooded-pilgrim", "ward", "-1"], true);
    await t.both(["counter", "hooded-pilgrim", "hp", "-1"], true);
    await t.both(["counter", "hollis", "coins", "+0"], true);
    await t.both(["counter", "wren", "nosuch", "-1"]);
    await t.both(["condition", "wren", "add", "prone"], true);
    await t.run("condition", "wren", "add", "prone");
    await t.both(["condition", "wren", "add", "prone"]);
    await t.both(["condition", "wren", "remove", "prone"], true);
    await t.both(["condition", "wren", "remove", "dazed"]);
    await t.both(["condition", "hooded-pilgrim", "add", "frightened"], true);
    await t.both(["condition", "nobody-here", "add", "prone"]);
    await expect(t.text()).toMatchFileSnapshot(pin("counter-condition"));
  });

  it("check, history and undo", async () => {
    const dir = await planted();
    const t = transcript(dir);
    await t.both(["check"]);
    await t.both(["check", "--gm"]);
    await t.both(["check", "--fix"]);
    await t.run("record", "The bell rings.");
    await t.run("counter", "hooded-pilgrim", "ward", "-1");
    await t.run("roll", "d6+HP", "--who", "wren", "--reason", "Grit");
    await t.run("learn", "wren", "A secret.");
    await t.run("record", "GM aside.", "--gm");
    await t.both(["history"]);
    await t.both(["history", "--rolls"]);
    await t.both(["history", "--as", "wren"]);
    await t.both(["history", "--gm"]);
    await t.both(["history", "--gm", "--as", "hooded-pilgrim", "-n", "2"]);
    await t.run("undo");
    await t.run("undo", "--json");
    await t.run("undo");
    await t.run("undo", "--json");
    edit(dir, "npcs/hollis.md", "  hp: 6", "  hp: 5");
    await t.both(["check"]);
    await t.both(["check", "--accept"], true);
    const ghost = [
      "add",
      "npc",
      "Ghost",
      "--id",
      "spirit",
      "--at",
      "lantern-inn",
      "--shown-as",
      "a pale shape",
    ];
    await t.run(...ghost);
    await t.run("undo");
    await t.run(...ghost);
    await t.run("undo", "--json");
    await t.both(["history", "-n", "3"]);
    await expect(t.text()).toMatchFileSnapshot(pin("check-history-undo"));
  });

  it("world", async () => {
    const dir = await planted();
    const t = transcript(dir);
    await t.both(["world"]);
    await t.both(["world", "--gm"]);
    await t.both(
      [
        "world",
        "seed",
        "--seed",
        "c0ffee00",
        "--regions",
        "2",
        "--join",
        "lantern-inn",
        "--routines",
      ],
      true,
    );
    await t.both(["world", "seed", "--seed", "c0ffee00", "--regions", "2"]);
    await t.both(["world"]);
    await t.both(["world", "--gm"]);
    await t.both(["time"]);
    await t.both(["scene"]);
    await t.both(["scene", "--as", "wren"]);
    await t.both(
      [
        "world",
        "routine",
        "hollis",
        "--home",
        "lantern-inn",
        "--slot",
        "08:00-18:00 square",
      ],
      true,
    );
    await t.both(
      ["world", "routine", "hooded-pilgrim", "--home", "silverbriar"],
      true,
    );
    await t.run("move", "hollis", "--to", "square");
    await t.both(["world", "routine", "hollis", "--resume"], true);
    await t.both(["world", "pack", "use", "neutral"], true);
    await t.both(["world", "pack", "use", "default"]);
    await t.both(["world", "pack"]);
    await t.run("time", "advance", "2d");
    await t.both(["world"]);
    await expect(t.text()).toMatchFileSnapshot(pin("world"));
  });
});
