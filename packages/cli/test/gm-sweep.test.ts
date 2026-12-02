// Every command that takes --gm, found by walking the command registry, run as twins (review
// m10-fixes-5 P1-1). Both runs play the same: two identical rolls, then a long wait. Between the
// rolls the second run makes the command with --gm:
// - `hidden`: a command whose --gm makes GM-only material; the first run makes nothing;
// - `reply`: a command whose --gm is only the GM's view of its reply (the clock moves for all); the
//   first run makes it without --gm;
// - `view`: a read-only command whose --gm is the GM's view; the first run makes nothing, and the
//   second must write nothing.
// After it, every player view must read the same in both runs, event and roll numbers aside: the
// second roll is a re-roll in both, the party's stall counts are alike, and nothing the GM made
// shows. A command that gains --gm later fails the first test until it is added here.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { command } from "../src/commands.ts";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";
import { SLOW } from "./slow.ts";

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

interface Node {
  readonly name: string;
  readonly buildHelpDoc: (path: readonly string[]) => {
    readonly flags: readonly { readonly name: string }[];
  };
  readonly subcommands: readonly { readonly commands: readonly Node[] }[];
}

/** The command paths that take a --gm flag, from the registry itself. */
const gmCommands = (): string[] => {
  const out: string[] = [];
  const walk = (c: Node, path: string[]) => {
    const flags = c.buildHelpDoc(path).flags.map((f) => f.name);
    for (const flag of ["gm", "gm-reply"])
      if (flags.includes(flag)) out.push(`${path.join(" ")} --${flag}`);
    for (const g of c.subcommands)
      for (const s of g.commands) walk(s, [...path, s.name]);
  };
  walk(command as unknown as Node, []);
  return out.sort();
};

type Case =
  | { readonly kind: "hidden"; readonly args: readonly string[] }
  | {
      readonly kind: "reply";
      readonly args: readonly string[];
      /** What both runs make first, the same in each. */
      readonly before?: readonly (readonly string[])[];
      /** The flag that asks for the GM's reply: --gm-reply, or --gm on the fight view. */
      readonly flag?: "--gm";
    }
  | { readonly kind: "view"; readonly args: readonly string[] };

/** The public thread every play has. */
const THREAD = "Who silenced the bell?";
let threadId = "";

const SWEEP: Readonly<Record<string, Case>> = {
  "roll --gm": {
    kind: "hidden",
    args: ["roll", "1d6", "--gm", "--reason", "peek"],
  },
  "record --gm": {
    kind: "hidden",
    args: ["record", "The cultist sharpens a sickle.", "--gm"],
  },
  "set --gm": {
    kind: "hidden",
    args: ["set", "hollis", "mood=sickly", "--gm"],
  },
  "thread add --gm": {
    kind: "hidden",
    args: ["thread", "add", "The sickle cult returns.", "--gm"],
  },
  "clue add --gm": {
    kind: "hidden",
    args: ["clue", "add", "A sickle mark.", "--gm", "--at", "lantern-inn"],
  },
  "time schedule --gm": {
    kind: "hidden",
    args: [
      "time",
      "schedule",
      "The sickle cult strikes.",
      "--in",
      "30d",
      "--gm",
    ],
  },
  "quest clue --gm": {
    kind: "hidden",
    args: [
      "quest",
      "clue",
      "q0",
      "The bell-rope was cut with a sickle.",
      "--gm",
    ],
  },
  "table add --gm": {
    kind: "hidden",
    args: [
      "table",
      "add",
      "sickles",
      "--name",
      "Sickles",
      "--entry",
      "A sickle moon.",
      "--entry",
      "A reaper.",
      "--gm",
    ],
  },
  "table roll --gm": {
    kind: "hidden",
    args: ["table", "roll", "omens", "--gm"],
  },
  "oracle --gm": {
    kind: "hidden",
    args: ["oracle", "Is the sickle cult near?", "--odds", "even", "--gm"],
  },
  // M14: a GM-only encounter table, and a GM-only roll on one
  "encounter add --gm": {
    kind: "hidden",
    args: [
      "encounter",
      "add",
      "reapers",
      "--name",
      "Reapers",
      "--entry",
      "A sickle cult patrol.",
      "--entry",
      "A reaper at the crossroads.",
      "--chance",
      "50",
      "--gm",
    ],
  },
  "encounter roll --gm": {
    kind: "hidden",
    args: ["encounter", "roll", "--gm"],
  },
  "encounter --gm": { kind: "view", args: ["encounter", "--gm"] },
  // M14: a GM-only puzzle, and the GM's views of the puzzles with their solutions
  "puzzle add --gm": {
    kind: "hidden",
    args: [
      "puzzle",
      "add",
      "sickle",
      "The sickle's riddle.",
      "--solution",
      "harvest",
      "--gm",
    ],
  },
  "puzzle --gm": { kind: "view", args: ["puzzle", "--gm"] },
  // M16: the world's preview and log are --gm views; an overrule is seen by nobody
  "tick --gm": {
    kind: "view",
    args: ["tick", "--days", "3", "--dry-run", "--gm"],
  },
  "world log --gm": { kind: "view", args: ["world", "log", "--gm"] },
  "overrule --gm-reply": {
    kind: "reply",
    before: [
      ["add", "faction", "The Ashen Hand", "--id", "ashen"],
      ["clock", "add", "Seize the ford", "2", "--faction", "ashen", "--gm"],
      ["time", "advance", "60d"],
    ],
    args: ["overrule", "<result>", "--reason", "it does not fit"],
  },
  // review m14 P3-8, P3-9: a change to a GM-only puzzle takes --gm; every puzzle change, --gm-reply
  "puzzle hint add --gm": {
    kind: "hidden",
    args: ["puzzle", "hint", "add", "scythe", "It cuts.", "--gm"],
  },
  "puzzle attempt --gm": {
    kind: "hidden",
    args: ["puzzle", "attempt", "scythe", "a sickle", "--gm"],
  },
  "puzzle solve --gm": {
    kind: "hidden",
    args: ["puzzle", "solve", "scythe", "--gm"],
  },
  "puzzle hint add --gm-reply": {
    kind: "reply",
    args: ["puzzle", "hint", "add", "bellpuzzle", "Listen."],
  },
  "puzzle attempt --gm-reply": {
    kind: "reply",
    args: ["puzzle", "attempt", "bellpuzzle", "a ghost"],
  },
  "puzzle solve --gm-reply": {
    kind: "reply",
    args: ["puzzle", "solve", "bellpuzzle"],
  },
  "puzzle reveal --gm-reply": {
    kind: "reply",
    before: [
      [
        "puzzle",
        "add",
        "veiled",
        "A veiled lock.",
        "--solution",
        "key",
        "--gm",
      ],
    ],
    args: ["puzzle", "reveal", "veiled"],
  },
  "encounter roll --gm-reply": { kind: "reply", args: ["encounter", "roll"] },
  "puzzle list --gm": { kind: "view", args: ["puzzle", "list", "--gm"] },
  "puzzle show --gm": {
    kind: "view",
    args: ["puzzle", "show", "bellpuzzle", "--gm"],
  },
  // M14: a party character's downtime, the GM's whole reply
  "downtime --gm-reply": {
    kind: "reply",
    args: ["downtime", "wren", "drill", "--for", "1d"],
  },
  "time advance --gm-reply": { kind: "reply", args: ["time", "advance", "1m"] },
  "move --gm-reply": {
    kind: "reply",
    args: ["move", "hollis", "--to", "square"],
  },
  "travel --gm-reply": {
    kind: "reply",
    args: ["travel", "wren", "tamsin", "--to", "square"],
  },
  "fight turn --gm-reply": {
    kind: "reply",
    before: [["fight", "start", "wren", "hollis", "--order", "wren,hollis"]],
    args: ["fight", "turn"],
  },
  // replies that are the party's view unless --gm-reply asks for the whole of them (m10b-sight-log;
  // review m10b P3-3: on a command that changes something, --gm means only that nobody sees it)
  "fight start --gm-reply": {
    kind: "reply",
    args: ["fight", "start", "wren", "hollis", "--order", "wren,hollis"],
  },
  "fight join --gm-reply": {
    kind: "reply",
    before: [["fight", "start", "wren", "--order", "wren"]],
    args: ["fight", "join", "hollis"],
  },
  "fight leave --gm-reply": {
    kind: "reply",
    before: [["fight", "start", "wren", "hollis", "--order", "wren,hollis"]],
    args: ["fight", "leave", "hollis", "--reason", "a sickle wound"],
  },
  "fight end --gm-reply": {
    kind: "reply",
    before: [["fight", "start", "wren", "hollis", "--order", "wren,hollis"]],
    args: ["fight", "end"],
  },
  "give --gm-reply": {
    kind: "reply",
    before: [["add", "thing", "Sickle", "--id", "sickle", "--at", "wren"]],
    args: ["give", "sickle", "--to", "hollis"],
  },
  "equip --gm-reply": {
    kind: "reply",
    before: [["add", "thing", "Club", "--id", "club", "--at", "hollis"]],
    args: ["equip", "hollis", "club", "--slot", "hand"],
  },
  "unequip --gm-reply": {
    kind: "reply",
    before: [
      ["add", "thing", "Club", "--id", "club", "--at", "hollis"],
      ["equip", "hollis", "club"],
    ],
    args: ["unequip", "hollis", "club"],
  },
  "item roll --gm": {
    kind: "hidden",
    args: [
      "item",
      "roll",
      "loot",
      "--at",
      "old-mill",
      "--gm",
      "--reason",
      "peek",
    ],
  },
  "item roll --gm-reply": {
    kind: "reply",
    args: ["item", "roll", "loot", "--to", "hollis", "--reason", "loot"],
  },
  "pay --gm-reply": {
    kind: "reply",
    args: ["pay", "hollis", "wren", "5", "mark"],
  },
  "buy --gm-reply": {
    kind: "reply",
    args: ["buy", "hollis", "ale", "--price", "3"],
  },
  "sell --gm-reply": {
    kind: "reply",
    before: [["buy", "hollis", "ale", "--price", "3"]],
    args: ["sell", "hollis", "ale", "--price", "2"],
  },
  "purse --gm": { kind: "view", args: ["purse", "hollis", "--gm"] },
  "market --gm": { kind: "view", args: ["market", "--gm"] },
  "counter --gm-reply": {
    kind: "reply",
    args: ["counter", "hollis", "hp", "=3"],
  },
  // M12: experience is a counter change; an advance changes counters and facts
  "xp --gm-reply": {
    kind: "reply",
    args: ["xp", "hollis", "3"],
  },
  "advance --gm-reply": {
    kind: "reply",
    before: [["xp", "hollis", "3"]],
    args: ["advance", "hollis"],
  },
  "condition --gm-reply": {
    kind: "reply",
    args: ["condition", "hollis", "add", "sickly"],
  },
  "learn --gm-reply": {
    kind: "reply",
    args: ["learn", "hollis", "A sickle hangs here."],
  },
  "tell --gm-reply": {
    kind: "reply",
    args: ["tell", "hollis", "wren", "--about", "hollis"],
  },
  "distrust --gm-reply": {
    kind: "reply",
    before: [["tell", "hollis", "wren", "--about", "hollis"]],
    args: ["distrust", "wren", "hollis"],
  },
  // the fight as the GM sees it, a far one among them (review m10-fixes-7 P1-2): a view, and so
  // the same in both twins but for the reply
  "fight --gm": {
    kind: "reply",
    flag: "--gm",
    before: [["fight", "start", "wren", "hollis", "--order", "wren,hollis"]],
    args: ["fight"],
  },
  "brief --gm": { kind: "view", args: ["brief", "--gm"] },
  "thing --gm": { kind: "view", args: ["thing", "brass-key", "--gm"] },
  "search --gm": { kind: "view", args: ["search", "sickle", "--gm"] },
  "session --gm": { kind: "view", args: ["session", "--gm"] },
  "session draft --gm": { kind: "view", args: ["session", "draft", "--gm"] },
  "quest --gm": { kind: "view", args: ["quest", "--gm"] },
  "quest list --gm": { kind: "view", args: ["quest", "list", "--gm"] },
  "quest show --gm": { kind: "view", args: ["quest", "show", "q0", "--gm"] },
  "thread --gm": { kind: "view", args: ["thread", "--gm"] },
  "thread list --gm": { kind: "view", args: ["thread", "list", "--gm"] },
  "thread show --gm": {
    kind: "view",
    args: ["thread", "show", "<thread>", "--gm"],
  },
  "clue --gm": { kind: "view", args: ["clue", "--gm"] },
  "clue list --gm": { kind: "view", args: ["clue", "list", "--gm"] },
  "scene --gm": { kind: "view", args: ["scene", "--gm"] },
  "rules show --gm": {
    kind: "view",
    args: ["rules", "show", "notice", "--gm"],
  },
  "table --gm": { kind: "view", args: ["table", "--gm"] },
  "table list --gm": { kind: "view", args: ["table", "list", "--gm"] },
  "table show --gm": { kind: "view", args: ["table", "show", "omens", "--gm"] },
  "check --gm": { kind: "view", args: ["check", "--gm"] },
  "history --gm": { kind: "view", args: ["history", "--gm"] },
  "world --gm": { kind: "view", args: ["world", "--gm"] },
  "name --gm": { kind: "view", args: ["name", "--gm"] },
  "lang --gm": { kind: "view", args: ["lang", "hill", "--words", "--gm"] },
  "set --gm-reply": { kind: "reply", args: ["set", "hollis", "mood=sickly"] },
  "record --gm-reply": {
    kind: "reply",
    args: ["record", "The cultist sharpens a sickle."],
  },
  "roll --gm-reply": {
    kind: "reply",
    args: ["roll", "1d6", "--who", "hollis", "--reason", "a sickle"],
  },
  "table roll --gm-reply": {
    kind: "reply",
    before: [
      [
        "table",
        "add",
        "bells",
        "--name",
        "Bells",
        "--entry",
        "A toll.",
        "--entry",
        "Silence.",
      ],
    ],
    args: ["table", "roll", "bells", "--who", "hollis", "--reason", "a sickle"],
  },
  // M11: profiles, bonds and factions
  "add --gm": {
    kind: "hidden",
    args: ["add", "faction", "The Reapers", "--id", "reapers", "--gm"],
  },
  "bond --gm": {
    kind: "hidden",
    args: [
      "bond",
      "hollis",
      "wren",
      "hostile",
      "--gm",
      "--note",
      "a sickle grudge",
    ],
  },
  "bond --gm-reply": {
    kind: "reply",
    args: ["bond", "hollis", "wren", "wary", "--reason", "a sickle"],
  },
  "faction --gm": { kind: "view", args: ["faction", "--gm"] },
  // M14: a hidden way, and a public way's reply; a discovery's and the weather's replies; and
  // the GM's views of the route, the weather and the map
  "exit --gm": {
    kind: "hidden",
    args: ["exit", "lantern-inn", "barrow", "--minutes", "9", "--gm"],
  },
  "exit --gm-reply": {
    kind: "reply",
    args: ["exit", "barrow", "ford", "--minutes", "9"],
  },
  "discover --gm-reply": {
    kind: "reply",
    before: [["exit", "lantern-inn", "barrow", "--minutes", "9", "--gm"]],
    args: ["discover", "barrow", "--by", "wren"],
  },
  "weather set --gm-reply": {
    kind: "reply",
    args: ["weather", "set", "fog", "--at", "barrow"],
  },
  "route --gm": {
    kind: "view",
    args: ["route", "wren", "--to", "old-mill", "--gm"],
  },
  "weather --gm": { kind: "view", args: ["weather", "--gm", "--days", "3"] },
  "map --gm": { kind: "view", args: ["map", "--gm"] },
  "faction show --gm": {
    kind: "view",
    args: ["faction", "show", "the-sickle", "--gm"],
  },
  "faction join --gm": {
    kind: "hidden",
    args: [
      "faction",
      "join",
      "the-sickle",
      "hollis",
      "--gm",
      "--rank",
      "reaper",
    ],
  },
  "faction join --gm-reply": {
    kind: "reply",
    args: ["faction", "join", "the-sickle", "hollis"],
  },
  "faction leave --gm": {
    kind: "hidden",
    args: ["faction", "leave", "the-sickle", "tamsin", "--gm"],
  },
  "faction leave --gm-reply": {
    kind: "reply",
    args: ["faction", "leave", "the-sickle", "tamsin"],
  },
  "profile --gm": { kind: "view", args: ["profile", "hollis", "--gm"] },
  // a profile has no secret form: a change takes --gm-reply alone (review m11 P2-3)
  "profile --gm-reply": {
    kind: "reply",
    args: ["profile", "hollis", "--fear", "a sickle"],
  },
  "clock --gm": { kind: "view", args: ["clock", "--gm"] },
  "clock show --gm": {
    kind: "view",
    args: ["clock", "show", "harvest", "--gm"],
  },
  "clock add --gm": {
    kind: "hidden",
    args: ["clock", "add", "The sickle moon", "4", "--gm", "--every", "1d"],
  },
  "clock tick --gm": {
    kind: "hidden",
    args: ["clock", "tick", "harvest", "--gm"],
  },
  "clock tick --gm-reply": {
    kind: "reply",
    args: ["clock", "tick", "harvest", "--reason", "a sickle"],
  },
  "undo --gm-reply": {
    kind: "reply",
    before: [["record", "The cultist sharpens a sickle."]],
    args: ["undo"],
  },
};

/** Every player and character view, each in text and --json. */
const VIEWS: readonly (readonly string[])[] = [
  ["history", "-n", "300"],
  ["history", "-n", "300", "--as", "wren"],
  ["history", "-n", "300", "--as", "tamsin"],
  ["history", "--rolls", "-n", "300"],
  ["scene"],
  ["scene", "--as", "wren"],
  ["scene", "--as", "tamsin"],
  ["check"],
  ["quest", "list"],
  ["quest", "show", "q0"],
  ["thread", "--all"],
  ["thread", "show", "<thread>"],
  ["clue"],
  ["clue", "--as", "wren"],
  ["brief"],
  ["brief", "--long"],
  ["brief", "--for", "tamsin", "--long"],
  ["session"],
  ["session", "draft"],
  ["time"],
  ["time", "schedule", "--list"],
  ["fight"],
  ["table", "list"],
  ["world"],
  ["search", "sickle"],
  ["search", "bell"],
  ["faction"],
  ["faction", "show", "the-sickle"],
  ["bond", "hollis"],
  ["bond", "tamsin"],
  ["clock"],
  ["clock", "show", "harvest"],
];

const norm = (s: string) =>
  s
    .replace(/"revision":\d+/g, '"revision":#')
    .replace(/"ts":"[^"]*"/g, '"ts":"#"')
    .replace(/"(undid|seq|undoes|sinceEvent|event)":\d+/g, '"$1":#')
    .replace(/\b(ev|r)-\d+/g, "$1-#")
    .replace(/\bev:\d+/g, "ev:#")
    .replace(/\bevent \d+/g, "event #")
    .replace(/^(- )?\d+ /gm, "$1# ")
    .replace(/\bk_[0-9a-f]+/g, "k_#")
    .replace(/"events":\d+,"rolls":\d+,"voided":\d+/g, '"events":#')
    .replace(/\bevents \d+, rolls \d+, voided \d+/g, "events #");

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
const withThread = (args: readonly string[]) =>
  args.map((a) => (a === "<thread>" ? threadId : a));
/** M16: `<result>` is the first thing the world did in the latest event that did any. */
const withResult = (dir: string, args: readonly string[]) =>
  args.includes("<result>")
    ? args.map((a) =>
        a === "<result>"
          ? (readFileSync(join(dir, ".bardo/events.jsonl"), "utf8")
              .trim()
              .split("\n")
              .map((l) => JSON.parse(l))
              .findLast((e) => e.data?.sim?.results?.length)?.data.sim
              .results[0].id ?? a)
          : a,
      )
    : args;
const must = async (dir: string, args: readonly string[]) => {
  const r = await bardoIn(dir, ...withThread(withResult(dir, args)));
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r;
};
const ROLL = ["roll", "1d6", "--who", "wren", "--reason", "search"];

/** One play: the twins' shared start, the rolls, what goes between them, and every player view. */
const play = async (between: readonly (readonly string[])[]) => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  dice.n = 1;
  // M12: an advancement rule, there before Bardo's first change
  writeFileSync(
    join(dir, "rules/growth.md"),
    "---\nbardo: advancement\nid: growth\nlevels:\n  - 2 at 3: counter hp +1; stat grit +1\n---\n",
  );
  await must(dir, ["module", "on", "oracle"]);
  await must(dir, ["module", "on", "factions"]);
  // M13: the items module, with Bardo's gear table
  await must(dir, ["module", "on", "items"]);
  await must(dir, ["module", "on", "economy"]);
  await must(dir, ["counter", "hollis", "purse.mark", "=50"]);
  await must(dir, ["counter", "wren", "purse.mark", "=50"]);
  await must(dir, ["table", "add", "loot", "--from", "starter:items-gear"]);
  await must(dir, ["module", "on", "languages"]);
  // M14: a public puzzle
  await must(dir, ["module", "on", "puzzles"]);
  await must(dir, [
    "puzzle",
    "add",
    "scythe",
    "The scythe's riddle.",
    "--solution",
    "a sickle",
    "--gm",
  ]);
  await must(dir, [
    "puzzle",
    "add",
    "bellpuzzle",
    "What rings without a bell?",
    "--solution",
    "an echo",
  ]);
  // M14: a downtime activity on a rule of the campaign's
  await must(dir, ["module", "on", "downtime"]);
  writeFileSync(
    join(dir, "rules/drill.md"),
    "---\nbardo: activity\nid: drill\ncheck: notice\nevery: day\nresults:\n  - success: self knack =1\n  - clue: self knack =1\n---\n",
  );
  await must(dir, ["check", "--accept"]);
  await must(dir, ["rules", "approve", "notice"]);
  // M14: a GM-only encounter table that fits anywhere, so a GM-only encounter roll has one
  await must(dir, ["module", "on", "encounters"]);
  await must(dir, [
    "encounter",
    "add",
    "sickle-road",
    "--name",
    "The sickle road",
    "--entry",
    "A sickle on a post.",
    "--entry",
    "A cultist's lantern.",
    "--gm",
  ]);
  await must(dir, [
    "encounter",
    "add",
    "lane",
    "--from",
    "starter:encounter-road",
  ]);
  // M14: a place the party has never seen, for the hidden ways and secret places
  await must(dir, ["module", "on", "exploration"]);
  // M16: the world moves on its own as days pass
  await must(dir, ["module", "on", "simulation"]);
  await must(dir, ["add", "place", "The Sickle Barrow", "--id", "barrow"]);
  await must(dir, ["add", "faction", "The Sickle", "--id", "the-sickle"]);
  await must(dir, ["faction", "join", "the-sickle", "tamsin"]);
  // no --every: a public clock's next tick the party sees shows what a --gm tick did, as a
  // counter's does
  await must(dir, ["clock", "add", "The harvest", "6", "--id", "harvest"]);
  await must(dir, [
    "table",
    "add",
    "omens",
    "--name",
    "Omens",
    "--entry",
    "A crow on the bell.",
    "--entry",
    "A sickle in the straw.",
    "--gm",
  ]);
  const t = await bardoIn(dir, "thread", "add", THREAD, "--json");
  threadId = String(
    (t.json?.data as { threadId?: unknown } | undefined)?.threadId,
  );
  await bardoIn(dir, "setup", "done");
  await must(dir, ["session", "start"]);
  await must(dir, ["time", "advance", "10d"]);
  dice.n = 2;
  await must(dir, ROLL);
  const events = () =>
    readFileSync(join(dir, ".bardo/events.jsonl"), "utf8").trim().split("\n")
      .length;
  const count = events();
  for (const [i, args] of between.entries()) {
    dice.n = 9_000 + i;
    await must(dir, args);
  }
  const wrote = events() - count;
  dice.n = 3;
  const second = await must(dir, [...ROLL, "--json"]);
  dice.n = 4;
  const wait = await must(dir, ["time", "advance", "5d"]);
  const out = [
    `$ second roll\n${norm(second.stdout)}`,
    `$ wait\n${norm(wait.stdout + wait.stderr)}`,
  ];
  for (const v of VIEWS)
    for (const j of [[], ["--json"]]) {
      const r = await bardoIn(dir, ...withThread(v), ...j);
      out.push(`$ ${[...v, ...j].join(" ")}\n${norm(r.stdout + r.stderr)}`);
    }
  return { out, wrote, dir };
};

describe("every --gm and --gm-reply command, as twins: no player view tells it was made", () => {
  it("the sweep names every command that takes --gm or --gm-reply, and nothing else", () => {
    expect(Object.keys(SWEEP).sort()).toEqual(gmCommands());
  });
  let plain: Awaited<ReturnType<typeof play>> | null = null;
  const baseline = async () => {
    plain ??= await play([]);
    return plain;
  };
  for (const [name, c] of Object.entries(SWEEP))
    it(
      name,
      async () => {
        const a =
          c.kind === "reply"
            ? await play([...(c.before ?? []), c.args])
            : await baseline();
        const b = await play(
          c.kind === "reply"
            ? [...(c.before ?? []), [...c.args, c.flag ?? "--gm-reply"]]
            : [c.args],
        );
        if (c.kind === "view") expect(b.wrote, "a view writes nothing").toBe(0);
        if (c.kind === "hidden") expect(b.wrote, "it made an event").toBe(1);
        // the clock moving for everyone parts the rolls in both; anything else between them is nothing
        if (c.kind !== "reply") expect(a.out[0]).toContain("REROLL");
        for (const [i, v] of a.out.entries()) expect(b.out[i]).toBe(v);
      },
      120_000 * SLOW,
    );
});
