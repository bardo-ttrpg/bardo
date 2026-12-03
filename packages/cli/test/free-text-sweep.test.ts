// Every option that takes free text, found by walking the command registry (review m10-fixes-9
// P1-1). Each is classified: public by design (the party may read it, with the reason why), no
// free text at all (an id, a number, a duration, dice, a query), or swept. A swept option is the
// GM's text in the case it names: an event about no party character, or a GM-only one. Each case
// runs as twins that differ only in that text, and every player view must read alike: text and
// --json, history (the party's and --as each character), scene, check, the brief, the draft,
// searches for the text's words, and the undo's reply with the history after it. A command that
// gains a text option later fails the first test until it is classified here.
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { command } from "../src/commands.ts";
import { bardoIn, cleanup, copyExample, tempDir } from "./helpers.ts";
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

interface Option {
  readonly name: string;
  readonly type: string;
}
interface Node {
  readonly name: string;
  readonly buildHelpDoc: (path: readonly string[]) => {
    readonly flags: readonly Option[];
    readonly args?: readonly Option[];
  };
  readonly subcommands: readonly { readonly commands: readonly Node[] }[];
}

/** Every option and argument that takes a string, as "<command path> --flag" or "<path> <arg>". */
const textOptions = (): string[] => {
  const out = new Set<string>();
  const walk = (c: Node, path: string[]) => {
    const doc = c.buildHelpDoc(path);
    const at = path.length ? `${path.join(" ")} ` : "";
    for (const f of doc.flags)
      if (f.type === "string") out.add(`${at}--${f.name}`);
    for (const a of doc.args ?? [])
      if (a.type === "string") out.add(`${at}<${a.name}>`);
    for (const g of c.subcommands)
      for (const s of g.commands) walk(s, [...path, s.name]);
  };
  walk(command as unknown as Node, []);
  return [...out].sort();
};

/** Ids, numbers, durations, dice, choices, file paths and queries: no text of the GM's is kept from them. */
const NO_FREE_TEXT: readonly string[] = [
  "--campaign",
  "init <dir>",
  "brief --for",
  "search --for",
  "search --kind",
  "search <text>",
  "setup answer <question>",
  "module on <ids>",
  "module off <ids>",
  "guide <topic>",
  "quest --as",
  "quest add --kind",
  "quest add --giver",
  "quest add --owner",
  "quest step <id>",
  "quest clue <id>",
  "quest deadline --in",
  "quest deadline --at",
  "quest deadline <id>",
  "quest close <id>",
  "quest list --as",
  "quest show --as",
  "quest show <id>",
  "thread --as",
  "thread add --about",
  "thread add --quest",
  "thread close <id>",
  "thread reopen <id>",
  "thread list --as",
  "thread show --as",
  "thread show <id>",
  "clue --as",
  "clue add --points-to",
  "clue add --at",
  "clue found --by",
  "clue found <clue>",
  "clue list --as",
  "add --id",
  "add --at",
  "add --exit",
  "add --counter",
  "scene --as",
  "roll --who",
  "roll --check",
  "roll --vs",
  "roll --target",
  "roll --mod",
  "roll <dice>",
  "rules add --roll",
  "rules add --tie",
  "rules add --modifiers",
  "rules add <id>",
  "rules approve <id>",
  "rules show <id>",
  "table add --dice",
  "table add --from",
  "table add <id>",
  "table roll --who",
  "table roll <id>",
  "table show <id>",
  "oracle --odds",
  "encounter add --dice",
  "encounter add --from",
  "encounter add <id>",
  "encounter add --terrain",
  "encounter add --place",
  "encounter add --region",
  "encounter add --time",
  "encounter add --season",
  "encounter add --weather",
  "encounter roll --at",
  "downtime --for",
  "puzzle show <id>",
  "puzzle show --as",
  "puzzle list --as",
  "puzzle --as",
  "puzzle add <id>",
  "puzzle add --quest",
  "puzzle add --clue",
  "puzzle add --at",
  "puzzle reveal --at",
  "puzzle reveal <id>",
  "puzzle hint add <id>",
  "puzzle attempt <id>",
  "puzzle attempt --by",
  "puzzle solve <id>",
  "downtime --with",
  "downtime <who>",
  "downtime <activity>",
  "time advance <duration>",
  "time advance --until",
  "time schedule --in",
  "time schedule --every",
  "time schedule --until",
  "time schedule --at",
  "time schedule --cancel",
  "move --to",
  "move <ids>",
  "travel --to",
  "travel --by",
  "travel <ids>",
  "fight start --side",
  "fight start --order",
  "fight start --initiative",
  "fight start <ids>",
  "fight join --after",
  "fight join --side",
  "fight join <id>",
  "fight leave <id>",
  "fight settings --rule",
  "fight settings --round",
  "fight settings --defeat",
  "counter <id>",
  "counter <name>",
  "counter <change>",
  "condition --for",
  "condition <id>",
  "condition <name>",
  "set --unset",
  "set --reveal",
  "set <id>",
  "give --to",
  "give <thing>",
  "record --who",
  "record --at",
  "learn --from",
  "learn --name",
  "learn --secret",
  "learn --quest",
  "learn --condition",
  "learn --forget",
  "learn <who>",
  "tell --about",
  "tell --topic",
  "tell <teller>",
  "tell <listener>",
  "distrust <holder>",
  "distrust <claim-or-teller>",
  // the name generator reads its inputs and writes nothing
  "name --people",
  "name --at",
  "name --status",
  "name --family",
  "name --parent",
  // M17: a language id; a phrase only the GM's own bardo lang --gm prints, never logged
  "lang <language>",
  "lang <phrase>",
  "scene --in",
  "record --in",
  "tell --in",
  "history --as",
  "world seed --seed",
  "world seed --join",
  "world pack use <name>",
  "world routine --home",
  "world routine --slot",
  "world routine <npc>",
  // M17: world npc names a polity or faith and a place; its id and shown-as are add's
  "world npc <of>",
  "world npc --at",
  "world npc --id",
  // a kind of way from the world pack, checked against its routes
  "exit --kind",
  // M11: profiles, bonds and factions name ids, attitudes and fields
  "profile <id>",
  "profile --clear",
  "bond <holder>",
  "bond <toward>",
  "bond <attitude>",
  "bond --as",
  "faction --as",
  "faction show <id>",
  "faction show --as",
  "faction join <faction>",
  "faction join <member>",
  "faction leave <faction>",
  "faction leave <member>",
  "clock --as",
  "clock show <id>",
  "clock show --as",
  "clock add --id",
  "clock add --quest",
  "clock add --faction",
  "clock add --thread",
  "clock add --every",
  // M16: an NPC's personal clock names the NPC and a place; an overrule names a result
  "clock add --npc",
  "clock add --toward",
  "overrule <result>",
  "clock tick <id>",
  "clock tick <n>",
  "clock remove <id>",
  // M12: a limit's id; experience and advancement name a character and a number
  "limits remove <id>",
  "xp <character>",
  "xp <n>",
  "advance <character>",
  "create <id>",
  "create --by-rule",
  "create --assign",
  "create --at",
  // M12: the players module names players, characters and files
  "player add --plays",
  "player remove <name>",
  "handout <player>",
  "handout --file",
  // M13: containers, equipment and a thing's history name ids and slots
  "give --into",
  "give --out-of",
  "equip <character>",
  "equip <thing>",
  "equip --slot",
  "unequip <character>",
  "unequip <thing>",
  "thing <id>",
  "thing --as",
  // M13: the items module names a table and where the item goes
  "item roll <table>",
  "item roll --to",
  "item roll --at",
  // M13: the economy module names people, amounts, currencies, goods and markets
  "purse <character>",
  "purse --as",
  "pay <from>",
  "pay <to>",
  "pay <amount>",
  "pay <currency>",
  "buy <character>",
  "buy --at",
  "buy --price",
  "buy --in",
  "sell <character>",
  "sell <good>",
  "sell --at",
  "sell --price",
  "sell --in",
  "market <settlement>",
  "market --to",
  "market --as",
  // M14: exploration names places, characters, kinds of weather, spans and a picture's file
  "exit <from>",
  "exit <to>",
  "hide <place>",
  "discover <way-or-place>",
  "discover --by",
  "route <ids>",
  "route --to",
  "route --by",
  "weather --at",
  "weather set <kind>",
  "weather set --at",
  "weather set --for",
  "map --as",
  "map --svg",
];

/** Text the party may read by design, each with why. Some are also swept, in their GM-only form. */
const PUBLIC: Readonly<Record<string, string>> = {
  "buy <good>":
    "what a character buys: those who see the purchase see the good, as they see a thing given",
  "discover --reason":
    "a party character's own discovery shows the reason, as their own move does; an NPC's is swept",
  "init --name": "the campaign's name, chosen with the player",
  "setup answer <answer>": "the player's own answer in session zero",
  "setup ask <question>": "a session-zero question put to the player",
  "session start --title": "the session's title, which every player view shows",
  "session end --recap":
    "the recap is player-facing, and leak-checked (RECAP_LEAK)",
  "session end --recap-file":
    "the recap, read from a file: player-facing, and leak-checked",
  "quest add <title>":
    "a quest the party sees is theirs; a secret quest's is swept",
  "quest add --goal":
    "a quest the party sees is theirs; a secret quest's is swept",
  "quest add --stakes":
    "a quest the party sees is theirs; a secret quest's is swept",
  "quest add --step":
    "a quest the party sees is theirs; a secret quest's is swept",
  "quest step <text>":
    "a quest the party sees is theirs; a secret quest's is swept",
  "quest deadline <text>":
    "a quest the party sees is theirs; a secret quest's is swept",
  "quest close <outcome>":
    "a quest the party sees is theirs; a secret quest's is swept",
  "quest clue <clue>": "evidence the party holds; a --gm clue is gm-sweep's",
  "thread add <text>":
    "a thread without --gm is the party's; --gm is gm-sweep's",
  "thread close --outcome":
    "a thread the party sees is theirs; a --gm thread's is swept",
  "clue add <text>":
    "what its finder learns; before anyone finds it, it is swept",
  "add <name>":
    "what characters may call it (--shown-as until they learn the name)",
  "add --shown-as": "what characters see until they learn the name",
  "world npc --shown-as":
    "what characters see until they learn the name, as add's",
  "add --text": "the description players may see",
  "add --fact": "an open fact, which those who meet its holder see",
  "set <key=value>":
    "an open fact, seen by those there; a --secret one is swept",
  "roll --label":
    "a public label the party sees with the roll, leak-checked (RECAP_LEAK)",
  "rules add --text":
    "the rule in the GM's words, for the player, who approves it",
  "rules add --band": "the rule's bands, which the player approves",
  "rules add --effect": "the rule's effects, which the player approves",
  "table add --name": "a table without --gm is the table's; --gm is gm-sweep's",
  "table add --entry":
    "a table without --gm is the table's; --gm is gm-sweep's",
  "table add --text": "a table without --gm is the table's; --gm is gm-sweep's",
  "oracle <question>": "the question is the table's, unless --gm (gm-sweep)",
  "puzzle add <text>":
    "the riddle as the party meets it; a --gm puzzle's is gm-sweep's",
  "puzzle hint add <text>": "a hint, the party's once given",
  "puzzle attempt <answer>": "what the players said aloud",
  "encounter add --name":
    "a table without --gm is the table's; --gm is gm-sweep's",
  "encounter add --entry":
    "a table without --gm is the table's; --gm is gm-sweep's",
  "encounter add --text":
    "a table without --gm is the table's; --gm is gm-sweep's",
  "time schedule <text>":
    "a public consequence is what those there see happen; --gm is gm-sweep's",
  "fight turn --note":
    "what those who see the fight saw happen; a far fight's is swept",
  "fight end --note":
    "what those who see the fight saw happen; a far fight's is swept",
  "record <text>":
    "what its witnesses saw; one no party member witnessed is swept",
  "learn <fact>":
    "what the learner comes to know, in their own view; an NPC's is swept",
  "learn --believes":
    "what the learner comes to believe, in their own view; an NPC's is swept",
  "bond --note":
    "a bond's note, seen with the bond by those who see it change; a --gm one is swept",
  "faction join --rank":
    "a member's rank, seen by those who see them join; a spy's is swept",
  "clock add <name>":
    "a public clock's name is the party's; a GM clock's is swept",
  "player add <name>":
    "a player's name is table information: the table's views show it, never the story's",
  "handout <text>":
    "what that player's characters now know, in their own views; every other view reads only that a handout was given",
  "create <name>": "a party character's name, which the party knows",
  "create --text": "the description players may see, as add --text",
  "limits add <text>":
    "a limit is the table's: every view shows it first, by design",
};

interface Case {
  readonly name: string;
  /** What both twins run first, the same in each. */
  readonly before?: readonly (readonly string[])[];
  /** The command, with `<T>` for the text the twins differ in. */
  readonly args: readonly string[];
  /** The party sees the event (its line shows, without the text): the case is not vacuous. */
  readonly seen?: true;
}

/** The GM's text, in the cases where no player view may show it. */
const SWEEP: Readonly<Record<string, readonly Case[]>> = {
  "roll --reason": [
    {
      name: "an NPC's plain roll in front of the party",
      seen: true,
      args: ["roll", "1d6", "--who", "hollis", "--reason", "<T>"],
    },
    {
      name: "a check between NPCs in front of the party",
      seen: true,
      args: [
        "roll",
        "--check",
        "struggle",
        "--who",
        "hollis",
        "--vs",
        "hooded-pilgrim",
        "--reason",
        "<T>",
      ],
    },
    {
      name: "an NPC's roll about another NPC",
      seen: true,
      args: [
        "roll",
        "1d6",
        "--who",
        "hollis",
        "--target",
        "hooded-pilgrim",
        "--reason",
        "<T>",
      ],
    },
    {
      name: "an NPC's forced roll in front of the party about a far party character",
      seen: true,
      before: [
        ["move", "wren", "--to", "square", "--force", "--reason", "cut"],
      ],
      args: [
        "roll",
        "1d6",
        "--who",
        "hollis",
        "--target",
        "wren",
        "--force",
        "--reason",
        "<T>",
      ],
    },
    {
      name: "an NPC's forced check whose effects reach a far party character",
      seen: true,
      before: [
        ["move", "wren", "--to", "square", "--force", "--reason", "cut"],
      ],
      args: [
        "roll",
        "--check",
        "curse",
        "--who",
        "hollis",
        "--target",
        "wren",
        "--force",
        "--reason",
        "<T>",
      ],
    },
  ],
  "roll --mod-reason": [
    {
      name: "an NPC's check with a modifier",
      seen: true,
      args: [
        "roll",
        "--check",
        "bluff",
        "--who",
        "hollis",
        "--mod=+1",
        "--mod-reason",
        "<T>",
      ],
    },
  ],
  // M14: a roll by no one is the GM's open dice, its reason the table's (as table roll without
  // --who); a GM-only one's reason is the GM's
  // an NPC's downtime is the GM's; a party character's reason is the party's (about them)
  // M14: a puzzle's solution, the GM's always, and the reason a puzzle counts as solved
  "puzzle add --solution": [
    {
      name: "a public puzzle's solution",
      args: ["puzzle", "add", "door", "What has a face?", "--solution", "<T>"],
    },
  ],
  "puzzle solve --reason": [
    {
      name: "a public puzzle marked solved",
      before: [["puzzle", "add", "gate", "A lock.", "--solution", "key"]],
      args: ["puzzle", "solve", "gate", "--reason", "<T>"],
    },
  ],
  // M16: the agent's reason for overruling what the world did is the GM's; nobody sees an overrule
  "overrule --reason": [
    {
      name: "an overrule of a filled faction clock",
      before: [
        ["module", "on", "simulation", "factions"],
        ["add", "faction", "The Ashen Hand", "--id", "ashen"],
        ["clock", "add", "Seize the ford", "2", "--faction", "ashen", "--gm"],
        ["time", "advance", "60d"],
      ],
      args: ["overrule", "<result>", "--reason", "<T>"],
    },
  ],
  "downtime --reason": [
    {
      name: "an NPC's downtime",
      args: ["downtime", "hollis", "drill", "--for", "1d", "--reason", "<T>"],
    },
  ],
  "encounter roll --reason": [
    {
      name: "a GM-only encounter roll",
      args: ["encounter", "roll", "--gm", "--reason", "<T>"],
    },
  ],
  "table roll --reason": [
    {
      name: "an NPC's table roll in front of the party",
      seen: true,
      args: ["table", "roll", "omens", "--who", "hollis", "--reason", "<T>"],
    },
  ],
  "move --reason": [
    {
      name: "an NPC seen leaving",
      seen: true,
      args: ["move", "hollis", "--to", "square", "--reason", "<T>"],
    },
    {
      name: "an NPC moved by story fiat in front of the party",
      seen: true,
      args: [
        "move",
        "hollis",
        "--to",
        "old-mill",
        "--force",
        "--reason",
        "<T>",
      ],
    },
    {
      name: "an NPC moved far off",
      args: ["move", "orla", "--to", "ford", "--force", "--reason", "<T>"],
    },
  ],
  "fight start --reason": [
    {
      name: "a forced start of NPCs alone, in front of the party",
      seen: true,
      args: ["fight", "start", "hollis", "orla", "--force", "--reason", "<T>"],
    },
    {
      name: "a start of NPCs alone, in front of the party",
      seen: true,
      args: ["fight", "start", "hollis", "hooded-pilgrim", "--reason", "<T>"],
    },
  ],
  "fight join --reason": [
    {
      name: "an NPC brought in by story fiat",
      seen: true,
      before: [["fight", "start", "wren", "hollis", "--order", "wren,hollis"]],
      args: ["fight", "join", "vask", "--force", "--reason", "<T>"],
    },
    {
      name: "an NPC joining in front of the party",
      seen: true,
      before: [["fight", "start", "wren", "hollis", "--order", "wren,hollis"]],
      args: ["fight", "join", "hooded-pilgrim", "--reason", "<T>"],
    },
  ],
  "fight leave --reason": [
    {
      name: "an NPC leaving in front of the party",
      seen: true,
      before: [["fight", "start", "wren", "hollis", "--order", "wren,hollis"]],
      args: ["fight", "leave", "hollis", "--reason", "<T>"],
    },
  ],
  "fight turn --note": [
    {
      name: "a turn of a far fight",
      before: [["fight", "start", "orla", "vask", "--order", "orla,vask"]],
      args: ["fight", "turn", "--note", "<T>"],
    },
  ],
  "fight end --note": [
    {
      name: "the end of a far fight",
      before: [["fight", "start", "orla", "vask", "--order", "orla,vask"]],
      args: ["fight", "end", "--note", "<T>"],
    },
  ],
  "pay --reason": [
    {
      name: "an NPC paid by force from afar: the party sees the payee, not the reason",
      seen: true,
      before: [
        ["module", "on", "economy"],
        ["counter", "hollis", "purse.mark", "=50"],
        ["add", "npc", "Far Merchant", "--id", "merchant", "--at", "old-mill"],
      ],
      args: [
        "pay",
        "hollis",
        "merchant",
        "5",
        "mark",
        "--force",
        "--reason",
        "<T>",
      ],
    },
  ],
  "item roll --reason": [
    {
      name: "an NPC's item roll in front of the party: the item shows, the reason does not",
      seen: true,
      before: [
        ["module", "on", "items"],
        ["table", "add", "loot", "--from", "starter:items-gear"],
      ],
      args: ["item", "roll", "loot", "--to", "hollis", "--reason", "<T>"],
    },
  ],
  "xp --reason": [
    {
      name: "an NPC's experience, which is the GM's",
      args: ["xp", "hollis", "1", "--reason", "<T>"],
    },
  ],
  "advance --reason": [
    {
      name: "an NPC's advance in front of the party: its facts show, its reason does not",
      seen: true,
      before: [["xp", "hollis", "2"]],
      args: ["advance", "hollis", "--reason", "<T>"],
    },
  ],
  "exit --reason": [
    {
      name: "a way added where the party stands: its line shows, its reason does not",
      seen: true,
      args: [
        "exit",
        "lantern-inn",
        "old-mill",
        "--minutes",
        "30",
        "--reason",
        "<T>",
      ],
    },
    {
      name: "a hidden way, which nobody sees",
      before: [["module", "on", "exploration"]],
      args: [
        "exit",
        "lantern-inn",
        "ford",
        "--minutes",
        "9",
        "--gm",
        "--reason",
        "<T>",
      ],
    },
  ],
  "hide --reason": [
    {
      name: "a place made secret, which nobody sees",
      before: [
        ["module", "on", "exploration"],
        ["add", "place", "The Moor", "--id", "moor"],
      ],
      args: ["hide", "moor", "--reason", "<T>"],
    },
  ],
  "discover --reason": [
    {
      name: "an NPC's discovery in front of the party: its line shows, its reason does not",
      seen: true,
      before: [
        ["module", "on", "exploration"],
        ["exit", "lantern-inn", "ford", "--minutes", "9", "--gm"],
      ],
      args: ["discover", "ford", "--by", "hollis", "--reason", "<T>"],
    },
  ],
  "pause --reason": [
    {
      name: "a safety stop's reason, which is the GM's alone",
      seen: true,
      args: ["pause", "--reason", "<T>"],
    },
  ],
  "counter --reason": [
    {
      name: "an NPC's counter in front of the party",
      args: ["counter", "hollis", "hp", "-1", "--reason", "<T>"],
    },
  ],
  "profile --personality": [
    {
      name: "an NPC's profile, which is the GM's",
      args: ["profile", "hollis", "--personality", "<T>"],
    },
  ],
  "profile --motive": [
    {
      name: "an NPC's profile, which is the GM's",
      args: ["profile", "hollis", "--motive", "<T>"],
    },
  ],
  "profile --goal": [
    {
      name: "an NPC's profile, which is the GM's",
      args: ["profile", "hollis", "--goal", "<T>"],
    },
  ],
  "profile --fear": [
    {
      name: "an NPC's profile, which is the GM's",
      args: ["profile", "hollis", "--fear", "<T>"],
    },
  ],
  "profile --voice": [
    {
      name: "an NPC's profile, which is the GM's",
      args: ["profile", "hollis", "--voice", "<T>"],
    },
  ],
  "profile --resources": [
    {
      name: "an NPC's profile, which is the GM's",
      args: ["profile", "hollis", "--resources", "<T>"],
    },
  ],
  "profile --methods": [
    {
      name: "an NPC's profile, which is the GM's",
      args: ["profile", "hollis", "--methods", "<T>"],
    },
  ],
  "bond --reason": [
    {
      name: "an NPC's bond in front of the party",
      seen: true,
      args: ["bond", "hollis", "hooded-pilgrim", "wary", "--reason", "<T>"],
    },
  ],
  "bond --note": [
    {
      name: "a --gm bond's note beside the party",
      args: ["bond", "hollis", "wren", "wary", "--gm", "--note", "<T>"],
    },
  ],
  "faction join --rank": [
    {
      name: "a spy's rank",
      before: [
        ["module", "on", "factions"],
        ["add", "faction", "The Red Hand", "--id", "red-hand"],
      ],
      args: ["faction", "join", "red-hand", "hollis", "--gm", "--rank", "<T>"],
    },
  ],
  "clock add <name>": [
    {
      name: "a GM clock",
      args: ["clock", "add", "<T>", "4", "--gm", "--id", "gmclock"],
    },
  ],
  "clock tick --reason": [
    {
      name: "a public clock's tick",
      seen: true,
      before: [["clock", "add", "The harvest", "4", "--id", "harvest"]],
      args: ["clock", "tick", "harvest", "--reason", "<T>"],
    },
  ],
  "set --reason": [
    {
      name: "an NPC's open fact in front of the party",
      seen: true,
      args: ["set", "hollis", "mood=grim", "--reason", "<T>"],
    },
  ],
  "set <key=value>": [
    {
      name: "a secret fact",
      args: ["set", "hollis", "plot=<T>", "--secret"],
    },
  ],
  "give --reason": [
    {
      name: "a thing handed to an NPC in front of the party",
      seen: true,
      args: ["give", "pewter-cup", "--to", "hollis", "--reason", "<T>"],
    },
    {
      name: "a thing given to an NPC by story fiat",
      seen: true,
      args: [
        "give",
        "brass-key",
        "--to",
        "hollis",
        "--force",
        "--reason",
        "<T>",
      ],
    },
  ],
  "tell --reason": [
    {
      name: "an NPC telling an NPC in front of the party",
      seen: true,
      args: [
        "tell",
        "hollis",
        "hooded-pilgrim",
        "--about",
        "orla",
        "--reason",
        "<T>",
      ],
    },
  ],
  "clue found --reason": [
    {
      name: "an NPC finding a clue in front of the party",
      args: ["clue", "found", "<clue>", "--by", "hollis", "--reason", "<T>"],
    },
  ],
  "clue add <text>": [
    {
      name: "a clue no one found",
      args: ["clue", "add", "<T>", "--at", "old-mill"],
    },
  ],
  "record <text>": [
    {
      name: "what an NPC alone witnessed",
      args: ["record", "<T>", "--who", "hollis"],
    },
  ],
  "learn <fact>": [
    { name: "what an NPC learns", args: ["learn", "hollis", "<T>"] },
  ],
  "learn --believes": [
    {
      name: "what an NPC comes to believe",
      args: ["learn", "hollis", "A rumour.", "--believes", "orla:plot=<T>"],
    },
  ],
  "time advance --reason": [
    {
      name: "the time the party lives through",
      seen: true,
      args: ["time", "advance", "10m", "--reason", "<T>"],
    },
  ],
  "session end --gm-recap": [
    {
      name: "the GM's recap",
      seen: true,
      args: [
        "session",
        "end",
        "--recap",
        "The party rested at the inn.",
        "--gm-recap",
        "<T>",
      ],
    },
  ],
  "add --gm-text": [
    {
      name: "an NPC's GM-only prose",
      args: [
        "add",
        "npc",
        "Grell",
        "--id",
        "grell",
        "--at",
        "lantern-inn",
        "--gm-text",
        "<T>",
      ],
    },
  ],
  "add --secret": [
    {
      name: "an NPC's secret fact",
      args: [
        "add",
        "npc",
        "Grell",
        "--id",
        "grell",
        "--at",
        "lantern-inn",
        "--secret",
        "plot=<T>",
      ],
    },
  ],
  "quest add <title>": [
    {
      name: "a secret quest",
      args: [
        "quest",
        "add",
        "<T>",
        "--kind",
        "secret",
        "--goal",
        "To untie it.",
      ],
    },
  ],
  "quest add --goal": [
    {
      name: "a secret quest's goal",
      args: ["quest", "add", "The Knot", "--kind", "secret", "--goal", "<T>"],
    },
  ],
  "quest add --stakes": [
    {
      name: "a secret quest's stakes",
      args: [
        "quest",
        "add",
        "The Knot",
        "--kind",
        "secret",
        "--goal",
        "To untie it.",
        "--stakes",
        "<T>",
      ],
    },
  ],
  "quest add --step": [
    {
      name: "a secret quest's step",
      args: [
        "quest",
        "add",
        "The Knot",
        "--kind",
        "secret",
        "--goal",
        "To untie it.",
        "--step",
        "<T>",
      ],
    },
  ],
  "quest step <text>": [
    {
      name: "a secret quest's new step",
      args: ["quest", "step", "<quest>", "<T>"],
    },
  ],
  "quest deadline <text>": [
    {
      name: "a secret quest's deadline",
      args: ["quest", "deadline", "<quest>", "<T>", "--in", "3d"],
    },
  ],
  "quest close <outcome>": [
    {
      name: "a secret quest's end",
      args: ["quest", "close", "<quest>", "<T>", "--failed"],
    },
  ],
  "thread close --outcome": [
    {
      name: "a GM-only thread's close",
      args: ["thread", "close", "<thread>", "--outcome", "<T>"],
    },
  ],
};

/** The two texts the twins differ in, and the words searched for. */
const TEXTS = ["the bramble quillon", "the zephyr marrow"] as const;
const WORDS = ["bramble", "quillon", "zephyr", "marrow"];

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
  ["thread", "--all"],
  ["clue"],
  ["brief"],
  ["brief", "--long"],
  ["brief", "--for", "tamsin", "--long"],
  ["session"],
  ["session", "draft"],
  ["fight"],
  ...WORDS.map((w) => ["search", w]),
];

const norm = (s: string) =>
  s
    .replace(/"revision":\d+/g, '"revision":#')
    .replace(/"ts":"[^"]*"/g, '"ts":"#"')
    .replace(/"(undid|seq|undoes|sinceEvent|event|started)":\d+/g, '"$1":#')
    .replace(/\b(ev|r)-\d+/g, "$1-#")
    .replace(/\bev:\d+/g, "ev:#")
    .replace(/\b(event|Undid event) \d+/g, "$1 #")
    .replace(/^(- )?\d+ /gm, "$1# ")
    .replace(/\bk_[0-9a-f]+/g, "k_#")
    .replace(/"events":\d+,"rolls":\d+,"voided":\d+/g, '"events":#')
    .replace(/\bevents \d+, rolls \d+, voided \d+/g, "events #");

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
const must = async (dir: string, args: readonly string[]) => {
  const r = await bardoIn(dir, ...args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r;
};
const idOf = async (dir: string, args: readonly string[], key: string) => {
  const r = await bardoIn(dir, ...args, "--json");
  expect(r.json?.ok, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(true);
  return String((r.json?.data as Record<string, unknown> | undefined)?.[key]);
};

/** The campaign every case starts from: built once, copied for each twin. */
let base = "";
const ids: Record<string, string> = {};
beforeAll(async () => {
  dice.n = 1;
  base = copyExample();
  made.push(join(base, ".."));
  // M12: the campaign's advancement rule, there before Bardo's first change
  writeFileSync(
    join(base, "rules/advancement.md"),
    "---\nbardo: advancement\nid: advancement\nlevels:\n  - 2 at 1: stat grit +1; ability knack\n---\n",
  );
  await must(base, ["add", "npc", "Orla", "--id", "orla", "--at", "old-mill"]);
  await must(base, ["add", "npc", "Vask", "--id", "vask", "--at", "old-mill"]);
  await must(base, [
    "add",
    "thing",
    "Pewter Cup",
    "--id",
    "pewter-cup",
    "--at",
    "lantern-inn",
  ]);
  await must(base, ["rules", "approve", "struggle"]);
  await must(base, [
    "rules",
    "add",
    "bluff",
    "--roll",
    "2d6+GRIT",
    "--band",
    "10+:win",
    "--band=-9:lose",
    "--modifiers=-2..+2",
    "--text",
    "Bluff someone.",
  ]);
  await must(base, ["rules", "approve", "bluff"]);
  await must(base, [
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
  ]);
  await must(base, ["rules", "approve", "curse"]);
  await must(base, [
    "table",
    "add",
    "omens",
    "--name",
    "Omens",
    "--entry",
    "A crow.",
    "--entry",
    "A cold wind.",
  ]);
  await must(base, ["module", "on", "encounters"]);
  await must(base, ["module", "on", "downtime"]);
  await must(base, ["module", "on", "puzzles"]);
  writeFileSync(
    join(base, "rules/drill.md"),
    "---\nbardo: activity\nid: drill\ncheck: bluff\nevery: day\nresults:\n  - win: self knack =1\n---\n",
  );
  await must(base, ["check", "--accept"]);
  await must(base, [
    "encounter",
    "add",
    "road",
    "--from",
    "starter:encounter-road",
  ]);
  ids["<clue>"] = await idOf(
    base,
    ["clue", "add", "A torn glove.", "--at", "lantern-inn"],
    "clueId",
  );
  ids["<thread>"] = await idOf(
    base,
    ["thread", "add", "The bell's silence.", "--gm"],
    "threadId",
  );
  ids["<quest>"] = await idOf(
    base,
    [
      "quest",
      "add",
      "The Hidden Hand",
      "--kind",
      "secret",
      "--goal",
      "Unmask the hand.",
    ],
    "questId",
  );
  await bardoIn(base, "setup", "done");
  await must(base, ["session", "start"]);
  // something for Hollis to pass on about Orla
  await must(base, [
    "learn",
    "hollis",
    "Orla keeps late hours.",
    "--believes",
    "orla:hours=late",
  ]);
}, 120_000 * SLOW);

const fill = (args: readonly string[], t: string) =>
  args.map((a) => ids[a] ?? a.replace("<T>", t));

/** One twin: the case's command with text `t`, then every player view, the undo and the views after it. */
const twin = async (c: Case, t: string) => {
  const dir = join(tempDir(), "campaign");
  made.push(join(dir, ".."));
  cpSync(base, dir, { recursive: true });
  dice.n = 2;
  for (const args of c.before ?? []) await must(dir, fill(args, t));
  const events = () =>
    readFileSync(join(dir, ".bardo/events.jsonl"), "utf8").trim().split("\n")
      .length;
  const count = events();
  const lines = async () =>
    (await must(dir, ["history", "-n", "300"])).stdout.trim().split("\n")
      .length;
  const shown = await lines();
  dice.n = 3;
  // M16: `<result>` is the first thing the world did in the latest event that did any
  const result =
    readFileSync(join(dir, ".bardo/events.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
      .findLast((e) => e.data?.sim?.results?.length)?.data.sim.results[0].id ??
    "<result>";
  const args = fill(c.args, t).map((a) => (a === "<result>" ? result : a));
  await must(dir, args);
  expect(events() - count, "the case made one event").toBe(1);
  if (c.seen) expect(await lines(), "the party saw it").toBe(shown + 1);
  const out: string[] = [];
  // what each viewer perceived of the event, as stored with it (ADR 0007): the twins' must be equal
  const last = JSON.parse(
    readFileSync(join(dir, ".bardo/events.jsonl"), "utf8")
      .trim()
      .split("\n")
      .at(-1) ?? "{}",
  );
  expect(last.sights, "the event stores its sights").toBeDefined();
  if (c.seen)
    expect(
      last.sights.by[":party"],
      "the party has a sight of it",
    ).toBeDefined();
  out.push(`$ sights\n${norm(JSON.stringify(last.sights))}`);
  const all = async () => {
    for (const v of VIEWS)
      for (const j of [[], ["--json"]]) {
        const r = await bardoIn(dir, ...v, ...j);
        out.push(`$ ${[...v, ...j].join(" ")}\n${norm(r.stdout + r.stderr)}`);
      }
  };
  await all();
  for (const j of [[], ["--json"]]) {
    const r = await bardoIn(dir, "undo", ...j);
    out.push(`$ undo ${j.join(" ")}\n${norm(r.stdout + r.stderr)}`);
    if (j.length === 0) await must(dir, args);
  }
  for (const v of [
    ["history", "-n", "300"],
    ["history", "-n", "300", "--as", "wren"],
  ])
    for (const j of [[], ["--json"]]) {
      const r = await bardoIn(dir, ...v, ...j);
      out.push(
        `$ after undo: ${[...v, ...j].join(" ")}\n${norm(r.stdout + r.stderr)}`,
      );
    }
  return out;
};

describe("every option that takes free text: the GM's text reaches no player view", () => {
  it("each text option is classified, and only those", () => {
    const all = textOptions();
    const classified = new Set([
      ...NO_FREE_TEXT,
      ...Object.keys(PUBLIC),
      ...Object.keys(SWEEP),
    ]);
    expect(
      all.filter((o) => !classified.has(o)),
      "unclassified",
    ).toEqual([]);
    expect(
      [...classified].filter((o) => !all.includes(o)),
      "not an option",
    ).toEqual([]);
    const free = new Set([...Object.keys(PUBLIC), ...Object.keys(SWEEP)]);
    expect(
      NO_FREE_TEXT.filter((o) => free.has(o)),
      "both free and not",
    ).toEqual([]);
    // the GM's notes: every --reason is swept, the time advance's too
    const reasons = all.filter(
      (o) => o.endsWith("--reason") || o.endsWith("-reason"),
    );
    expect(reasons.filter((o) => !(o in SWEEP)).sort()).toEqual([]);
  });
  for (const [option, cases] of Object.entries(SWEEP))
    for (const c of cases)
      it(
        `${option}: ${c.name}`,
        async () => {
          const a = await twin(c, TEXTS[0]);
          const b = await twin(c, TEXTS[1]);
          for (const [i, v] of a.entries()) expect(b[i]).toBe(v);
          // and none shows it, but a search's echo of its own query
          const shown = a
            .filter((v) => !v.startsWith("$ search"))
            .map((v) => v.slice(v.indexOf("\n")))
            .join("\n");
          for (const w of WORDS) expect(shown).not.toMatch(new RegExp(w, "i"));
        },
        120_000 * SLOW,
      );
});
