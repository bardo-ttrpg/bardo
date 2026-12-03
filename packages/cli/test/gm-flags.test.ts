// Review m10b-sight-log round 1, P3-3: on a command that changes something, --gm means only "the
// change is the GM's secret; nobody sees it". The flag that only shows the GM's full reply is
// --gm-reply, and it changes nothing anyone sees. Read-only views keep --gm as their GM view.
// This lists every command's GM flags, so neither meaning can drift onto the other's commands.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { EXIT_CODES, MODULE_IDS } from "@bardo/core";
import { afterAll, describe, expect, it } from "vitest";
import { command } from "../src/commands.ts";
import { guideAll } from "../src/templates/guide.ts";
import { GM_REPLY_HINT, takesGmReply, usageMessage } from "../src/usage.ts";
import { bardoBin, bardoIn, cleanup, copyExample } from "./helpers.ts";
import { SLOW } from "./slow.ts";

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
  lang: VIEW,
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
  // M14: an encounter roll by no one is the GM's open dice; --gm-reply is its GM view (review m14 P3-9)
  encounter: VIEW,
  "encounter add": SECRET,
  "encounter roll": SECRET_REPLY,
  // an NPC's downtime is the GM's by itself; a party character's has no secret form
  downtime: REPLY,
  // a puzzle's solution is always the GM's; --gm keeps a whole puzzle back until reveal
  puzzle: VIEW,
  "puzzle list": VIEW,
  "puzzle show": VIEW,
  "puzzle add": SECRET,
  "puzzle reveal": REPLY,
  "puzzle hint": NONE,
  "puzzle hint add": SECRET_REPLY,
  "puzzle attempt": SECRET_REPLY,
  "puzzle solve": SECRET_REPLY,
  "time schedule": SECRET,
  roll: SECRET_REPLY,
  "table roll": SECRET_REPLY,
  set: SECRET_REPLY,
  // M11: a profile is the GM's: --gm shows an NPC's. A profile has no secret form, so on a change
  // --gm is refused with the M10b hint, and --gm-reply is the GM's reply (review m11 P2-3)
  profile: { gm: "view", reply: true },
  // M11: a bond's --gm is a secret change; without an attitude, bond shows bonds and --gm is the
  // GM's view of them
  bond: SECRET_REPLY,
  faction: VIEW,
  "faction show": VIEW,
  "faction join": SECRET_REPLY,
  "faction leave": SECRET_REPLY,
  // M11: progress clocks: --gm makes a GM clock, or a tick nobody sees
  clock: VIEW,
  "clock show": VIEW,
  "clock add": SECRET,
  "clock tick": SECRET_REPLY,
  "clock remove": NONE,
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
  // M11: add faction --gm, a faction the party has not heard of
  add: SECRET,
  rules: NONE,
  "rules add": NONE,
  "rules approve": NONE,
  "fight settings": NONE,
  "world seed": NONE,
  "world pack": NONE,
  "world pack use": NONE,
  "world routine": NONE,
  "world npc": NONE,
  // M12: the limits and the safety stop are the table's: public, with no secret form
  limits: NONE,
  "limits add": NONE,
  "limits remove": NONE,
  pause: NONE,
  resume: NONE,
  // M12: experience is a counter change, and an advance changes counters and facts: no secret
  // form, and --gm-reply is the GM's whole reply
  xp: REPLY,
  advance: REPLY,
  // M13: equipment has no secret form; a thing's history is a view
  equip: REPLY,
  unequip: REPLY,
  thing: VIEW,
  // M13: the items module: an item rolled with --gm is the GM's secret
  item: NONE,
  "item roll": SECRET_REPLY,
  // M13: the economy module: purses are counters, with no secret form; the views take --gm
  purse: VIEW,
  pay: REPLY,
  buy: REPLY,
  sell: REPLY,
  market: VIEW,
  // M14: an exit's --gm makes a hidden way; a discovery and a change of the weather have no secret
  // form (whoever stands there sees them); hide is the GM's secret by itself; route, weather and
  // map are read-only views
  exit: SECRET_REPLY,
  discover: REPLY,
  hide: NONE,
  route: VIEW,
  weather: VIEW,
  "weather set": REPLY,
  map: VIEW,
  // M12: a party character made by rule: the party's, with no secret form
  create: NONE,
  // M12: the players module is the table's: nothing in it is secret
  player: NONE,
  "player add": NONE,
  "player remove": NONE,
  spotlight: NONE,
  handout: NONE,
  // M16: the world's ticks are the GM's. tick previews and world log lists them, both --gm views
  // only; an overrule is seen by nobody, so --gm-reply is its GM reply and it has no --gm
  tick: VIEW,
  "world log": VIEW,
  overrule: REPLY,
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

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});

describe("--gm on a change with no secret form is refused; --gm-reply changes nothing anyone sees", () => {
  it(
    "condition and counter in front of the party: --gm refused, --gm-reply public",
    async () => {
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
    },
    60_000 * SLOW,
  );
});

describe("profile has no secret form (review m11 P2-3)", () => {
  it(
    "--gm on a change is refused with the hint and changes nothing; --gm-reply is the GM's reply",
    async () => {
      const dir = copyExample();
      made.push(join(dir, ".."));
      const files = () =>
        ["characters/wren.md", "npcs/hollis.md"].map((f) =>
          readFileSync(join(dir, f), "utf8"),
        );
      const log = () => bardoBin(dir, ["history", "-n", "100", "--gm"]).stdout;
      const [before, history] = [files(), log()];
      for (const args of [
        ["profile", "wren", "--motive", "Secretly serves the cult", "--gm"],
        ["profile", "hollis", "--fear", "The cult", "--gm"],
        ["profile", "wren", "--clear", "motive", "--gm"],
      ]) {
        const r = bardoBin(dir, [...args, "--json"]);
        expect(r.code, args.join(" ")).toBe(EXIT_CODES.usage);
        const error = (r.json?.error ?? {}) as {
          code?: string;
          message?: string;
        };
        expect(error.code).toBe("USAGE");
        expect(error.message, args.join(" ")).toContain(GM_REPLY_HINT);
        expect(bardoBin(dir, args).stderr).toContain("use --gm-reply");
      }
      expect(files()).toEqual(before);
      expect(log()).toBe(history);
      const r = bardoBin(dir, [
        "profile",
        "hollis",
        "--fear",
        "The cult",
        "--gm-reply",
      ]);
      expect(r.code).toBe(0);
      expect(r.stdout).toMatch(/^GM VIEW \(spoilers\)/);
      expect(r.stdout).toContain("fear: The cult");
      expect(bardoBin(dir, ["profile", "hollis"]).code).not.toBe(0);
      expect(bardoBin(dir, ["profile", "hollis", "--gm"]).stdout).toContain(
        "fear: The cult",
      );
      expect(takesGmReply(command, ["bardo", "profile"])).toBe(true);
    },
    60_000 * SLOW,
  );
});

describe("known issues C and D (M10b leftovers)", () => {
  it(
    "C: an old --gm on a change with no secret form points to --gm-reply",
    () => {
      const dir = copyExample();
      made.push(join(dir, ".."));
      for (const args of [
        ["time", "advance", "1m", "--gm"],
        ["move", "wren", "--to", "square", "--gm"],
        ["counter", "wren", "hp", "-1", "--gm"],
        ["fight", "turn", "--gm"],
      ]) {
        const r = bardoBin(dir, [...args, "--json"]);
        expect(r.code, args.join(" ")).toBe(EXIT_CODES.usage);
        const error = (r.json?.error ?? {}) as {
          code?: string;
          message?: string;
        };
        expect(error.code).toBe("USAGE");
        expect(error.message, args.join(" ")).toContain(GM_REPLY_HINT);
        expect(bardoBin(dir, args).stderr).toContain("use --gm-reply");
      }
      // a command without --gm-reply gets no such hint, and one with a secret --gm takes it
      const add = bardoBin(dir, ["add", "npc", "Ula", "--gm", "--json"]);
      expect(add.stdout).not.toContain("--gm-reply");
      expect(usageMessage([], true)).not.toContain("--gm-reply");
      expect(takesGmReply(command, ["bardo", "time", "advance"])).toBe(true);
      expect(takesGmReply(command, ["bardo", "add"])).toBe(false);
    },
    60_000 * SLOW,
  );
  it("D: the guide's command rows of every change with a secret --gm list [--gm-reply]", () => {
    const guide = guideAll("X", MODULE_IDS);
    for (const [name, want] of Object.entries(FLAGS)) {
      if (want.gm !== "secret" || !want.reply) continue;
      const rows = guide
        .split("\n")
        .filter((l) => l.startsWith(`| \`bardo ${name} `));
      expect(rows.length, name).toBeGreaterThan(0);
      for (const row of rows) expect(row, name).toContain("[--gm-reply]");
    }
  });
});
