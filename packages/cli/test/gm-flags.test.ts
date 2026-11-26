// Review m10b-sight-log round 1, P3-3: on a command that changes something, --gm means only "the
// change is the GM's secret; nobody sees it". The flag that only shows the GM's full reply is
// --gm-reply, and it changes nothing anyone sees. Read-only views keep --gm as their GM view.
// This lists every command's GM flags, so neither meaning can drift onto the other's commands.
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { command } from "../src/commands.ts";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

interface Node {
  buildHelpDoc(path: string[]): {
    flags: { name: string; description: unknown }[];
  };
  subcommands: { commands: (Node & { name: string })[] }[];
}

/** What --gm means on a command, if it takes one; and whether it takes --gm-reply. */
type Flags = {
  readonly gm: "secret" | "view" | null;
  readonly reply: boolean;
};
const SECRET = { gm: "secret", reply: false } as const;
const SECRET_REPLY = { gm: "secret", reply: true } as const;
const VIEW = { gm: "view", reply: false } as const;
const REPLY = { gm: null, reply: true } as const;
const NONE = { gm: null, reply: false } as const;

const FLAGS: Readonly<Record<string, Flags>> = {
  // read-only views: --gm is the GM's view
  "": NONE,
  brief: VIEW,
  search: VIEW,
  session: VIEW,
  "session draft": VIEW,
  quest: VIEW,
  "quest list": VIEW,
  "quest show": VIEW,
  thread: VIEW,
  "thread list": VIEW,
  "thread show": VIEW,
  clue: VIEW,
  "clue list": VIEW,
  scene: VIEW,
  "rules list": NONE,
  "rules show": VIEW,
  table: VIEW,
  "table list": VIEW,
  "table show": VIEW,
  fight: VIEW,
  name: VIEW,
  check: VIEW,
  history: VIEW,
  world: VIEW,
  time: NONE,
  // changes whose --gm makes them the GM's secret
  "quest clue": SECRET,
  "thread add": SECRET,
  "clue add": SECRET,
  "table add": SECRET,
  oracle: SECRET,
  "time schedule": SECRET,
  roll: SECRET_REPLY,
  "table roll": SECRET_REPLY,
  set: SECRET_REPLY,
  record: SECRET_REPLY,
  // changes with no secret form: --gm is not accepted, --gm-reply is the GM's full reply
  "time advance": REPLY,
  move: REPLY,
  travel: REPLY,
  "fight start": REPLY,
  "fight turn": REPLY,
  "fight join": REPLY,
  "fight leave": REPLY,
  "fight end": REPLY,
  counter: REPLY,
  condition: REPLY,
  give: REPLY,
  learn: REPLY,
  tell: REPLY,
  distrust: REPLY,
  undo: REPLY,
  // the GM's authoring and the campaign's setup: replies echo only what the GM typed
  init: NONE,
  setup: NONE,
  "setup answer": NONE,
  "setup ask": NONE,
  "setup done": NONE,
  "session start": NONE,
  "session end": NONE,
  module: NONE,
  "module on": NONE,
  "module off": NONE,
  guide: NONE,
  "quest add": NONE,
  "quest step": NONE,
  "quest deadline": NONE,
  "quest close": NONE,
  "thread close": NONE,
  "thread reopen": NONE,
  "clue found": NONE,
  add: NONE,
  rules: NONE,
  "rules add": NONE,
  "rules approve": NONE,
  "fight settings": NONE,
  "world seed": NONE,
  "world pack": NONE,
  "world pack use": NONE,
  "world routine": NONE,
};

const described = (d: unknown) => JSON.stringify(d ?? "");

const walked = () => {
  const out = new Map<string, Map<string, string>>();
  const walk = (c: Node, path: string[]) => {
    out.set(
      path.join(" "),
      new Map(
        c
          .buildHelpDoc(path)
          .flags.map((f) => [f.name, described(f.description)] as const),
      ),
    );
    for (const g of c.subcommands)
      for (const s of g.commands) walk(s, [...path, s.name]);
  };
  walk(command as unknown as Node, []);
  return out;
};

describe("--gm and --gm-reply mean one thing each (review m10b P3-3)", () => {
  const commands = walked();
  it("the list names every command", () => {
    expect([...commands.keys()].sort()).toEqual(Object.keys(FLAGS).sort());
  });
  for (const [name, want] of Object.entries(FLAGS))
    it(`${name || "bardo"}: ${want.gm === null ? "no --gm" : `--gm (${want.gm})`}${want.reply ? ", --gm-reply" : ""}`, () => {
      const flags = commands.get(name) ?? new Map<string, string>();
      expect(flags.has("gm"), "--gm").toBe(want.gm !== null);
      expect(flags.has("gm-reply"), "--gm-reply").toBe(want.reply);
      // --gm-reply says it changes nothing anyone sees; a secret --gm never calls itself a reply
      if (want.reply)
        expect(flags.get("gm-reply")).toContain("changes nothing anyone sees");
      if (want.gm === "secret")
        expect(flags.get("gm")).not.toMatch(/view of the reply/i);
    });
});

describe("--gm on a change with no secret form is refused; --gm-reply changes nothing anyone sees", () => {
  const made: string[] = [];
  afterAll(() => {
    for (const d of made) cleanup(d);
  });
  it("condition and counter in front of the party: --gm refused, --gm-reply public", async () => {
    const dir = copyExample();
    made.push(join(dir, ".."));
    expect((await bardoIn(dir, "setup", "done")).code).toBe(0);
    const log = async () =>
      (await bardoIn(dir, "history", "-n", "100", "--json")).stdout;
    const before = await log();
    for (const args of [
      ["condition", "wren", "add", "tired", "--gm"],
      ["counter", "wren", "hp", "-1", "--gm"],
      ["give", "brass-key", "--to", "wren", "--gm"],
      ["time", "advance", "1m", "--gm"],
    ]) {
      // an unknown flag ends the parse: in process it throws, as the bin exits with a usage error
      const code = await bardoIn(dir, ...args).then(
        (r) => r.code,
        () => -1,
      );
      expect(code, args.join(" ")).not.toBe(0);
    }
    expect(await log()).toBe(before);
    const r = await bardoIn(
      dir,
      "condition",
      "wren",
      "add",
      "tired",
      "--gm-reply",
    );
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/^GM VIEW \(spoilers\)/);
    expect((await bardoIn(dir, "history")).stdout).toMatch(
      /condition: Wren is now tired/,
    );
  }, 60_000);
});
