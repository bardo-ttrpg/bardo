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
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { command } from "../src/commands.ts";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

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
    if (c.buildHelpDoc(path).flags.some((f) => f.name === "gm"))
      out.push(path.join(" "));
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
    }
  | { readonly kind: "view"; readonly args: readonly string[] };

/** The public thread every play has. */
const THREAD = "Who silenced the bell?";
let threadId = "";

const SWEEP: Readonly<Record<string, Case>> = {
  roll: { kind: "hidden", args: ["roll", "1d6", "--gm", "--reason", "peek"] },
  record: {
    kind: "hidden",
    args: ["record", "The cultist sharpens a sickle.", "--gm"],
  },
  set: { kind: "hidden", args: ["set", "hollis", "mood=sickly", "--gm"] },
  "thread add": {
    kind: "hidden",
    args: ["thread", "add", "The sickle cult returns.", "--gm"],
  },
  "clue add": {
    kind: "hidden",
    args: ["clue", "add", "A sickle mark.", "--gm", "--at", "lantern-inn"],
  },
  "time schedule": {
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
  "quest clue": {
    kind: "hidden",
    args: [
      "quest",
      "clue",
      "q0",
      "The bell-rope was cut with a sickle.",
      "--gm",
    ],
  },
  "table add": {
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
  "table roll": { kind: "hidden", args: ["table", "roll", "omens", "--gm"] },
  oracle: {
    kind: "hidden",
    args: ["oracle", "Is the sickle cult near?", "--odds", "even", "--gm"],
  },
  "time advance": { kind: "reply", args: ["time", "advance", "1m"] },
  move: { kind: "reply", args: ["move", "hollis", "--to", "square"] },
  travel: {
    kind: "reply",
    args: ["travel", "wren", "tamsin", "--to", "square"],
  },
  "fight turn": {
    kind: "reply",
    before: [["fight", "start", "wren", "hollis", "--order", "wren,hollis"]],
    args: ["fight", "turn"],
  },
  // replies that are the party's view unless --gm asks for the whole of them (m10b-sight-log)
  "fight start": {
    kind: "reply",
    args: ["fight", "start", "wren", "hollis", "--order", "wren,hollis"],
  },
  "fight join": {
    kind: "reply",
    before: [["fight", "start", "wren", "--order", "wren"]],
    args: ["fight", "join", "hollis"],
  },
  "fight leave": {
    kind: "reply",
    before: [["fight", "start", "wren", "hollis", "--order", "wren,hollis"]],
    args: ["fight", "leave", "hollis", "--reason", "a sickle wound"],
  },
  "fight end": {
    kind: "reply",
    before: [["fight", "start", "wren", "hollis", "--order", "wren,hollis"]],
    args: ["fight", "end"],
  },
  give: {
    kind: "reply",
    before: [["add", "thing", "Sickle", "--id", "sickle", "--at", "wren"]],
    args: ["give", "sickle", "--to", "hollis"],
  },
  counter: { kind: "reply", args: ["counter", "hollis", "hp", "=3"] },
  condition: {
    kind: "reply",
    args: ["condition", "hollis", "add", "sickly"],
  },
  learn: { kind: "reply", args: ["learn", "hollis", "A sickle hangs here."] },
  tell: {
    kind: "reply",
    args: ["tell", "hollis", "wren", "--about", "hollis"],
  },
  distrust: {
    kind: "reply",
    before: [["tell", "hollis", "wren", "--about", "hollis"]],
    args: ["distrust", "wren", "hollis"],
  },
  // the fight as the GM sees it, a far one among them (review m10-fixes-7 P1-2): a view, and so
  // the same in both twins but for the reply
  fight: {
    kind: "reply",
    before: [["fight", "start", "wren", "hollis", "--order", "wren,hollis"]],
    args: ["fight"],
  },
  brief: { kind: "view", args: ["brief", "--gm"] },
  search: { kind: "view", args: ["search", "sickle", "--gm"] },
  session: { kind: "view", args: ["session", "--gm"] },
  "session draft": { kind: "view", args: ["session", "draft", "--gm"] },
  quest: { kind: "view", args: ["quest", "--gm"] },
  "quest list": { kind: "view", args: ["quest", "list", "--gm"] },
  "quest show": { kind: "view", args: ["quest", "show", "q0", "--gm"] },
  thread: { kind: "view", args: ["thread", "--gm"] },
  "thread list": { kind: "view", args: ["thread", "list", "--gm"] },
  "thread show": { kind: "view", args: ["thread", "show", "<thread>", "--gm"] },
  clue: { kind: "view", args: ["clue", "--gm"] },
  "clue list": { kind: "view", args: ["clue", "list", "--gm"] },
  scene: { kind: "view", args: ["scene", "--gm"] },
  "rules show": { kind: "view", args: ["rules", "show", "notice", "--gm"] },
  table: { kind: "view", args: ["table", "--gm"] },
  "table list": { kind: "view", args: ["table", "list", "--gm"] },
  "table show": { kind: "view", args: ["table", "show", "omens", "--gm"] },
  check: { kind: "view", args: ["check", "--gm"] },
  history: { kind: "view", args: ["history", "--gm"] },
  world: { kind: "view", args: ["world", "--gm"] },
  name: { kind: "view", args: ["name", "--gm"] },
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
const must = async (dir: string, args: readonly string[]) => {
  const r = await bardoIn(dir, ...withThread(args));
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r;
};
const ROLL = ["roll", "1d6", "--who", "wren", "--reason", "search"];

/** One play: the twins' shared start, the rolls, what goes between them, and every player view. */
const play = async (between: readonly (readonly string[])[]) => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  dice.n = 1;
  await must(dir, ["module", "on", "oracle"]);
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

describe("every --gm command, as twins: no player view tells it was made", () => {
  it("the sweep names every command that takes --gm, and nothing else", () => {
    expect(Object.keys(SWEEP).sort()).toEqual(gmCommands());
  });
  let plain: Awaited<ReturnType<typeof play>> | null = null;
  const baseline = async () => {
    plain ??= await play([]);
    return plain;
  };
  for (const [name, c] of Object.entries(SWEEP))
    it(`${name} --gm`, async () => {
      const a =
        c.kind === "reply"
          ? await play([...(c.before ?? []), c.args])
          : await baseline();
      const b = await play(
        c.kind === "reply"
          ? [...(c.before ?? []), [...c.args, "--gm"]]
          : [c.args],
      );
      if (c.kind === "view") expect(b.wrote, "a view writes nothing").toBe(0);
      if (c.kind === "hidden") expect(b.wrote, "it made an event").toBe(1);
      // the clock moving for everyone parts the rolls in both; anything else between them is nothing
      if (c.kind !== "reply") expect(a.out[0]).toContain("REROLL");
      for (const [i, v] of a.out.entries()) expect(b.out[i]).toBe(v);
    }, 120_000);
});
