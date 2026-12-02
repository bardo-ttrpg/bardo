// Review m9-fixes-2: a player view's output depends only on what the view believes, never on the
// truth. Differential secrecy (noninterference): random play runs twice from the same campaign,
// once as it is and once with random --gm condition changes put in between its steps (--gm checks
// whose effects add and remove conditions, timed or not, on anyone). After every step, every
// player and character view must read the same in both runs, the step's own output included:
// - the step's text or --json;
// - scene and history, for the party and for each character, and fight and check, each in text
//   and --json.
// Only what must differ is normalized: revision and event numbers (seq, ev-, r-, ev: and the
// numbers history and undo print), the knowledge ids made from them, the time stamps, and the
// counts of events and rolls that check prints. The dice are a fixed sequence that the inserted
// --gm checks do not use up, so the two runs roll alike.
//
// Undo takes back the latest event: before a step's undo, the second run first undoes the --gm
// changes put in after the event it takes back, so both runs undo the same step.
//
// M10 adds --gm story material to the second run (GM threads and clues, a --gm clue on the
// public quest, a --gm record, a secret quest, GM schedules, far off and due within a minute or
// twenty, so that they fire during time,
// travel, moves and fight rounds, beside public ones the play schedules, and enough of both due
// at once to pass each schedule's cap of fires, a place and an NPC the party never meets, a secret
// fact and a public clue no one has found, and the truth behind
// what Mira believes and tells, and the truth of Hollis's debt, about which the party learns a
// belief) and a GM recap to its session ends, and compares the threads,
// clues, quests, sessions, the brief and searches whose words match all of it. One output depends
// on GM content by design: the recap leak check refuses a recap that gives the GM's words away,
// so a recap that copied them would be kept in one run and refused in the other. The test's recap
// copies none of them, and that refusal is tested on its own (m10-session, m10-fixes).
//
// learn --condition tells a character the truth, as a reveal must, so it teaches only a
// condition (prone) that no --gm change touches. Counters are left out: the next change the party
// sees of a counter shows what a hidden change did to it (the guide says so). The mixed runs'
// --gm checks change a counter only the GM sees (mark) beside their conditions.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_PACK,
  type Entity,
  type EventLine,
  makeLens,
  PACK_PATH,
  parseConfig,
  parseEntityFile,
  parseKnowledge,
  readSight,
  retiredOf,
  type Sight,
  serializePack,
  starterTableText,
  structureOf,
  TRAVEL_DEFAULTS,
} from "@bardo/core";
import fc from "fast-check";
import { beforeEach, describe, expect, it } from "vitest";
import { bardoInAfter, cleanup, copyExample, lines } from "../helpers.ts";
import { SLOW } from "../slow.ts";
import { dice } from "./dice.ts";
import { recordTally, type TallyName, tallyFolder } from "./tallies.ts";

const PEOPLE = ["wren", "tamsin", "hollis", "vask", "mira"] as const;
/** Anyone, most often those beside the party, so that play and the --gm changes meet. */
const someone = fc.oneof(
  { weight: 3, arbitrary: fc.constant("hollis" as const) },
  { weight: 2, arbitrary: fc.constant("wren" as const) },
  fc.constantFrom("tamsin" as const, "vask" as const, "mira" as const),
);
/** How many --gm changes the second runs made, and after how many steps their truths differed. */
const tally = { hidden: 0, diverged: 0, story: 0, fired: 0 };
/**
 * The direct property (ADR 0007): how many sights the twins' logs held where they were compared,
 * and whether the plays compare the views too or the sights alone.
 */
const sights = { read: 0, views: true };
/** The kinds of --gm change that ran (exit 0) at least once, in this part (tallies.ts checks them). */
const ranKinds = new Set<string>();
/** How many GM-only consequences fired in a run. */
const gmFires = (dir: string) =>
  (lines(join(dir, ".bardo/events.jsonl")) as { data?: { fired?: unknown } }[])
    .flatMap((e) => (Array.isArray(e.data?.fired) ? e.data.fired : []))
    .filter((f) => (f as { gm?: unknown }).gm === true).length;
/** The conditions every person has in the truth, as their files say. */
const truths = (dir: string) =>
  PEOPLE.map(
    (id) =>
      /\nconditions:\n((?: {2}- .*\n)+)/.exec(
        readFileSync(
          join(
            dir,
            id === "wren" || id === "tamsin" ? "characters" : "npcs",
            `${id}.md`,
          ),
          "utf8",
        ),
      )?.[1] ?? "",
  ).join("|");
/** Hollis's experience in the truth. */
const hollisXp = (dir: string) =>
  Number(
    /\n {2}xp: (\d+)\n/.exec(
      readFileSync(join(dir, "npcs/hollis.md"), "utf8"),
    )?.[1] ?? 0,
  );
/** What the --gm changes touch. */
const HIDDEN = ["cursed", "dazed", "hexed", "stunned"] as const;
const GM_OPS = ["gains", "gains for 10m", "gains for 1r", "loses"] as const;
const gmRule = (op: (typeof GM_OPS)[number], c: string) =>
  `g-${c}-${GM_OPS.indexOf(op)}`;

const step = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constant("check" as const),
      rule: fc.constantFrom("jab", "hexmark", "daze1r", "cure"),
      target: fc.constantFrom("hollis", "tamsin"),
    }),
  },
  fc.constant({ kind: "far" as const }),
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constant("condition" as const),
      holder: someone,
      op: fc.constantFrom("add" as const, "remove" as const),
      name: fc.constantFrom(...HIDDEN, "prone"),
      for: fc.constantFrom(null, "10m", "1r"),
    }),
  },
  fc.record({
    kind: fc.constant("counter" as const),
    holder: fc.constantFrom("hollis", "wren"),
  }),
  fc.record({
    kind: fc.constant("learn" as const),
    who: fc.constantFrom("wren", "tamsin"),
    holder: fc.constantFrom("hollis", "wren", "mira"),
  }),
  // a belief about a fact the second run's --gm set may give a truth (review m10-fixes P2-2)
  fc.record({
    kind: fc.constant("believe" as const),
    who: fc.constantFrom("wren", "tamsin"),
  }),
  fc.record({
    kind: fc.constant("set" as const),
    holder: fc.constantFrom("hollis", "wren"),
    value: fc.constantFrom("calm", "angry"),
  }),
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant("time" as const),
      span: fc.constantFrom("15m", "40m"),
    }),
  },
  fc.record({
    kind: fc.constant("travel" as const),
    to: fc.constantFrom("square", "lantern-inn", "old-mill"),
  }),
  fc.record({
    kind: fc.constant("move" as const),
    who: fc.constantFrom("tamsin", "hollis"),
    to: fc.constantFrom("square", "lantern-inn"),
  }),
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant("fight" as const),
      action: fc.constantFrom("start", "turn", "turn", "end"),
    }),
  },
  fc.constant({ kind: "undo" as const }),
  // M10: threads and clues
  fc.record({
    kind: fc.constant("thread" as const),
    action: fc.constantFrom("add", "close", "reopen"),
  }),
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant("tell" as const),
      teller: fc.constantFrom("mira", "wren"),
      listener: fc.constantFrom("wren", "tamsin", "hollis"),
    }),
  },
  fc.record({
    kind: fc.constant("session" as const),
    action: fc.constantFrom("start", "end", "end-bare"),
  }),
  fc.record({
    kind: fc.constant("distrust" as const),
    holder: fc.constantFrom("wren", "tamsin"),
  }),
  fc.record({
    kind: fc.constant("found" as const),
    clue: fc.constantFrom("open", "gm"),
    by: fc.constantFrom("wren", "tamsin", "hollis"),
  }),
  // M11: a bond changed in front of the party, by the attitude it names; a public step moves
  // the truth, so it is refused in both runs alike, whatever the truth (review m11 P2-2)
  fc.record({
    kind: fc.constant("bond" as const),
    holder: fc.constantFrom("hollis", "wren"),
    attitude: fc.constantFrom("friendly", "wary", "+1"),
  }),
  // M12: a limit added in play, and a safety stop or its end (a paused game refuses the steps
  // after it in both runs alike)
  fc.record({
    kind: fc.constant("limit" as const),
    limit: fc.constantFrom("line" as const, "veil" as const),
  }),
  fc.record({
    kind: fc.constant("handout" as const),
    player: fc.constantFrom("ana", "bo"),
  }),
  fc.record({
    kind: fc.constant("xp" as const),
    who: fc.constantFrom("wren", "tamsin"),
  }),
  // an NPC's advance beside the party (hollis) refuses in both twins, whatever experience the
  // GM's nearxp gave it, and its refusal must hold none of it (review m12 P3-A). A far NPC's is
  // a GM insertion (faradvance).
  fc.record({
    kind: fc.constant("advance" as const),
    who: fc.constantFrom("wren", "tamsin", "hollis"),
  }),
  fc.record({
    kind: fc.constant("pause" as const),
    action: fc.constantFrom("pause" as const, "resume" as const),
  }),
  // M13: money between the party and to Hollis, and a trade at a given price (never an NPC
  // paying: whether he can reads his purse, which is the GM's, as an NPC's advance is no step)
  fc.record({
    kind: fc.constant("money" as const),
    action: fc.constantFrom(
      "pay" as const,
      "tip" as const,
      "buy" as const,
      "sell" as const,
      "market" as const,
    ),
  }),
  // M13 fixes: an item rolled for Wren on Bardo's gear table (review m13 P2-5)
  fc.constant({ kind: "item" as const }),
  // M13: Wren's knife, worn or put away, and in and out of her open satchel
  fc.record({
    kind: fc.constant("gear" as const),
    action: fc.constantFrom(
      "equip" as const,
      "unequip" as const,
      "into" as const,
      "out" as const,
    ),
  }),
  // a public consequence, due soon like the GM's: its id, its fire and any deferral are the
  // party's (review m10-fixes-2 P1-1, P2-1)
  fc.record({
    kind: fc.constant("schedule" as const),
    delay: fc.constantFrom("1m" as const, "20m" as const),
  }),
  // M15: a public consequence that recurs: each time fires as a one-off would
  fc.record({
    kind: fc.constant("recur" as const),
    delay: fc.constantFrom("1m" as const, "20m" as const),
  }),
  // M14: an encounter roll by no one, the GM's open dice: which table fits never weighs a GM-only one
  fc.record({
    kind: fc.constant("encounter" as const),
    reason: fc.constantFrom(null, "on the road"),
  }),
  // M14: a day of downtime: a party character's (the clock runs a day, its check rolls, its cost
  // is paid), or Hollis's, whose rolls and changes are the GM's
  fc.record({
    kind: fc.constant("downtime" as const),
    who: fc.constantFrom("wren", "tamsin", "hollis"),
  }),
  // review m14 round 3 P1-1: Hollis's day of a costless activity whose only result is a success:
  // his file changes only when his GM-only roll succeeds
  fc.constant({ kind: "nap" as const }),
  // M14: an answer tried on the public puzzle (one neither twin's solution takes), and a hint
  fc.record({
    kind: fc.constant("attempt" as const),
    answer: fc.constantFrom("a lantern", "the sun"),
    by: fc.constantFrom(null, "wren"),
  }),
  fc.constant({ kind: "hint" as const }),
);
/** A wait long enough to stall a quest, for the pinned plays alone: random plays stay short. */
type Step =
  | (typeof step extends fc.Arbitrary<infer S> ? S : never)
  | { readonly kind: "wait" }
  // M14, pinned plays alone: a journey to the second run's secret place, refused as no place at
  // all (review m14 P2-3; a random one only spread the plays thinner, round 2 P3-3); Vask walking
  // from the mill to the ford and back, by a way the second run may have hidden (round 2 P2-1)
  | { readonly kind: "travel"; readonly to: "smugglers" }
  | { readonly kind: "vaskwalk"; readonly to: "ford" | "old-mill" }
  // round 3: the party forced through a trapdoor into the secret undercroft, and climbing out
  | { readonly kind: "trapdoor" }
  | { readonly kind: "climbout" };

const gmCondition = fc.record({
  kind: fc.constant("condition" as const),
  who: someone,
  op: fc.constantFrom(...GM_OPS),
  condition: fc.constantFrom(...HIDDEN),
});
/** M10: --gm story material, whose words no player view may show or match. */
const gmStory = fc.constantFrom(
  { kind: "thread" as const },
  { kind: "clue" as const },
  // the truth of what Mira believes and tells: Vask's loyalty
  { kind: "truth" as const },
  // the truth behind what the believe step teaches: Hollis's debt
  { kind: "debt" as const },
  { kind: "record" as const },
  { kind: "quest" as const },
  // due long after any play the test makes: it never fires, it only waits
  { kind: "schedule" as const },
  // due within the next round, move or leg, or within a long wait: it fires in play (review
  // m10-fixes P1-1)
  { kind: "soon" as const, delay: "1m" as const },
  { kind: "soon" as const, delay: "20m" as const },
  // M15: a GM-only consequence that recurs within play, and fires in it again and again
  { kind: "drip" as const },
  // a place and an NPC there the party never meets (review m10 P2-4)
  { kind: "crypt" as const },
  { kind: "vesper" as const },
  // a secret fact, and a public clue no one has found: neither shows to the party (review
  // m10-fixes-4 P2-1)
  { kind: "hush" as const },
  { kind: "wetsand" as const },
  // a GM-only clue on the party's public quest (review m10-fixes-5 P1-1)
  { kind: "questclue" as const },
  // M11: an NPC's profile, which is the GM's
  { kind: "profile" as const },
  // M11: bonds only the GM knows of, beside the party and far off
  { kind: "bondgm" as const },
  { kind: "bondfar" as const },
  // M11: --gm steps of a bond beside the party and of a reputation (review m11 P2-2)
  { kind: "bondstep" as const },
  { kind: "reputestep" as const },
  // M11: a spy (a secret member) beside the party, a far one, and a secret reputation
  { kind: "spy" as const },
  { kind: "spyfar" as const },
  { kind: "repute" as const },
  // M11: a GM clock with a deadline that ticks as time passes, and a tick of one (a --gm tick of
  // a public clock is left out, as counters are: the next tick the party sees shows it)
  { kind: "gmclock" as const },
  { kind: "gmuntick" as const },
  // a faction only the GM knows of, the bonds it holds and that are held toward it, and its
  // secret member: no player view names it or tells it from an id nothing has (review m11 P2-1)
  { kind: "pale" as const },
  { kind: "palerepute" as const },
  { kind: "palebond" as const },
  { kind: "palemember" as const },
  // M12: an NPC's experience and advance, beside the party and far off: their counters are the
  // GM's, and a far one's facts too
  { kind: "farxp" as const },
  { kind: "faradvance" as const },
  { kind: "nearxp" as const },
  // M13: a thing put in the closed chest at the inn, which only its carrier would see (nobody's,
  // it lies at a place), and a value of Wren's knife only the GM knows
  { kind: "boxed" as const },
  { kind: "knifevalue" as const },
  // M13: an NPC's purse beside the party and far off, a payment and a trade far off
  { kind: "hollispurse" as const },
  // M13 fixes: at the far camp, which no step reaches: a payment, a trade, a hidden thing named
  // like what the party buys and rolls (review m13 P2-2), a far forced give out of a pack and
  // into it (P2-5), and a --gm item roll
  { kind: "farpay" as const },
  { kind: "farbuy" as const },
  { kind: "hiddenale" as const },
  { kind: "hiddenrope" as const },
  { kind: "farout" as const },
  { kind: "farinto" as const },
  { kind: "gmitem" as const },
  // M13 fixes 1 P2-B: the inn market's people changed in secret: its currency in every party
  // view and trade stays the one the party believes
  { kind: "innpeople" as const },
  // M14: a secret place by the square and a way into it, a hidden way from the inn to the crypt
  // (when there is one), and the crypt made secret: no party view, route or map shows them
  { kind: "secretplace" as const },
  { kind: "secretway" as const },
  { kind: "hiddenway" as const },
  { kind: "hidecrypt" as const },
  // review m14 round 1: the way into the secret place removed, alone and with the way back (P1-1);
  // a far way changed and added where no party character ever stands, and a far storm (P2-1, P2-4)
  { kind: "secretunway" as const },
  { kind: "secretunboth" as const },
  { kind: "farexit" as const },
  { kind: "farway" as const },
  { kind: "farweather" as const },
  // M14: a GM-only encounter table that fits the party's place better than the public one, so
  // the checks of time and travel pick it, and a GM-only encounter roll
  { kind: "encgm" as const },
  { kind: "encroll" as const },
  // M14: Hollis's wits, which his downtime's check adds: the twins' NPC downtime then rolls and
  // changes otherwise, all of it the GM's (an NPC's downtime runs the clock for everyone, so it
  // is a public step of both twins, not a GM insertion)
  { kind: "hollisw" as const },
  // M14: a GM-only puzzle, a hint on it, and an answer tried on it
  { kind: "gmpuzzle" as const },
  { kind: "gmhint" as const },
  { kind: "gmattempt" as const },
  // M16: the world's ticks weigh what only the GM knows: the drover's hidden goal beyond the far
  // camp, a GM-only faction clock whose news starts there, and the Red Hand's resources
  { kind: "simgoal" as const },
  { kind: "simclock" as const },
  { kind: "simrich" as const },
);
const gmChange = fc.oneof(
  { weight: 3, arbitrary: gmCondition },
  { weight: 2, arbitrary: gmStory },
);
/**
 * The --gm changes a random play may make, and those only a pinned play makes: an exit change at
 * the inn while the party stands elsewhere, which no party character sees then (review m14 P2-1);
 * a random play could make it while they stand there.
 */
type GmChange =
  | (typeof gmChange extends fc.Arbitrary<infer G> ? G : never)
  | { readonly kind: "innway" }
  // round 2: the mill's way to the ford hidden (P2-1), and a shortcut from the square to the
  // mill, both made while no party character stands there (P2-3)
  | { readonly kind: "hidemillford" }
  | { readonly kind: "shortcut" }
  // round 3 P2-1: the way out of the undercroft hidden while the party stands in it: refused
  // (PARTY_KNOWS), so both twins climb out alike
  | { readonly kind: "hideout" };

/** The GM recap a session end keeps: the second run's holds the GM's words. */
const gmRecap = (mixed: boolean) =>
  mixed
    ? `Hollis hides the ${GM_WORDS} from the party; nightshade grows there.`
    : "Nothing more happened.";

const argsOf = (s: Step, ids: Ids, second = false): string[] => {
  switch (s.kind) {
    case "check":
      return [
        "roll",
        "--check",
        s.rule,
        "--who",
        "wren",
        "--target",
        s.target,
        "--reason",
        s.rule,
      ];
    case "far":
      return [
        "roll",
        "--check",
        "jab",
        "--who",
        "vask",
        "--target",
        "mira",
        "--reason",
        "far",
      ];
    case "condition":
      return [
        "condition",
        s.holder,
        s.op,
        s.name,
        ...(s.op === "add" && s.for ? ["--for", s.for] : []),
      ];
    case "counter":
      return ["counter", s.holder, "hp", "-1"];
    case "learn":
      return [
        "learn",
        s.who,
        `told of ${s.holder}`,
        "--condition",
        `${s.holder}:prone`,
      ];
    case "believe":
      return [
        "learn",
        s.who,
        "Hollis owes nobody.",
        "--believes",
        "hollis:debt=none",
      ];
    case "set":
      return ["set", s.holder, `mood=${s.value}`];
    case "bond":
      return s.holder === "hollis"
        ? ["bond", "hollis", "wren", s.attitude, "--reason", "the inn"]
        : ["bond", "wren", "hollis", s.attitude, "--reason", "his ale"];
    case "time":
      return ["time", "advance", s.span];
    case "wait":
      return ["time", "advance", "8d"];
    case "vaskwalk":
      return ["move", "vask", "--to", s.to];
    case "trapdoor":
      return [
        "move",
        "wren",
        "tamsin",
        "--to",
        "undercroft",
        "--force",
        "--reason",
        "a trapdoor",
      ];
    case "climbout":
      return ["move", "wren", "tamsin", "--to", "lantern-inn"];
    case "travel":
      return ["travel", "wren", "tamsin", "--to", s.to];
    case "move":
      return ["move", s.who, "--to", s.to];
    case "fight":
      return s.action === "start"
        ? ["fight", "start", "wren", "hollis", "--order", "wren,hollis"]
        : ["fight", s.action];
    case "undo":
      return ["undo"];
    case "thread":
      return s.action === "add"
        ? ["thread", "add", "Mira owes the miller a favour.", "--about", "mira"]
        : s.action === "close"
          ? ["thread", "close", ids.thread, "--outcome", "Hollis paid it."]
          : ["thread", "reopen", ids.thread];
    case "tell":
      return ["tell", s.teller, s.listener, "--about", "vask"];
    case "distrust":
      return ["distrust", s.holder, "mira"];
    case "session":
      return s.action === "start"
        ? ["session", "start", "--title", "At the inn"]
        : s.action === "end"
          ? [
              "session",
              "end",
              "--recap",
              "Wren and Tamsin talked with Hollis about his debts.",
              "--gm-recap",
              gmRecap(second),
            ]
          : ["session", "end"];
    case "found":
      return [
        "clue",
        "found",
        s.clue === "open" ? ids.clue : ids.gmClue,
        "--by",
        s.by,
      ];
    case "schedule":
      return ["time", "schedule", "The bell tolls.", "--in", s.delay];
    case "recur":
      return [
        "time",
        "schedule",
        "The bell tolls again.",
        "--in",
        s.delay,
        "--every",
        "10m",
        "--count",
        "3",
      ];
    case "limit":
      return ["limits", "add", s.limit, "drowning"];
    case "handout":
      return ["handout", s.player, "A note slipped under the door."];
    case "xp":
      return ["xp", s.who, "2", "--reason", "a deed"];
    case "advance":
      return ["advance", s.who];
    case "pause":
      return s.action === "pause"
        ? ["pause", "--reason", "the GM's own note"]
        : ["resume"];
    case "money":
      return s.action === "pay"
        ? ["pay", "wren", "tamsin", "3", "mark"]
        : s.action === "tip"
          ? ["pay", "wren", "hollis", "1", "mark"]
          : s.action === "buy"
            ? ["buy", "wren", "ale", "--price", "2"]
            : s.action === "sell"
              ? ["sell", "wren", "ale", "--price", "1"]
              : ["buy", "wren", "grain"];
    case "item":
      return ["item", "roll", "loot", "--to", "wren", "--reason", "a find"];
    case "gear":
      return s.action === "equip"
        ? ["equip", "wren", "knife", "--slot", "hand"]
        : s.action === "unequip"
          ? ["unequip", "wren", "knife"]
          : s.action === "into"
            ? ["give", "knife", "--into", "satchel"]
            : ["give", "knife", "--out-of", "satchel"];
    case "encounter":
      return [
        "encounter",
        "roll",
        ...(s.reason === null ? [] : ["--reason", s.reason]),
      ];
    case "downtime":
      return ["downtime", s.who, "drill", "--for", "1d"];
    case "nap":
      return ["downtime", "hollis", "nap", "--for", "1d"];
    case "attempt":
      return [
        "puzzle",
        "attempt",
        "riddle",
        s.answer,
        ...(s.by === null ? [] : ["--by", s.by]),
      ];
    case "hint":
      return ["puzzle", "hint", "add", "riddle", "It waxes and wanes."];
  }
};

/** Every player and character view, of one run (its own ids). */
const VIEWS = (ids: Ids): string[][] => [
  ["scene"],
  ["scene", "--as", "wren"],
  ["scene", "--as", "tamsin"],
  ["history", "-n", "300"],
  ["history", "-n", "300", "--as", "wren"],
  ["history", "-n", "300", "--as", "tamsin"],
  ["fight"],
  ["check"],
  ["thread", "--all"],
  ["clue"],
  ["clue", "--as", "tamsin"],
  ["quest", "list"],
  ["session"],
  ["session", "draft"],
  ["brief"],
  ["brief", "--for", "tamsin", "--long"],
  ["search", "debt"],
  ["search", "vask loyal"],
  ["search", "smugglers tunnel"],
  ["search", "the", "--limit", "50"],
  // M10 fixes: the words of every --gm insertion, and the views the review found left out
  ["search", "traitor"],
  ["search", "cult"],
  ["search", "nightshade"],
  ["search", "tunnel", "--kind", "thread"],
  ["thread", "show", ids.thread],
  ["quest", "show", "q0"],
  ["brief", "--long"],
  // M11: bonds, as each view believes them
  ["bond", "hollis"],
  ["bond", "hollis", "--as", "tamsin"],
  ["bond", "vask"],
  ["bond", "wren"],
  ["search", "hostile"],
  ["faction"],
  ["faction", "show", "red-hand"],
  ["faction", "show", "red-hand", "--as", "tamsin"],
  ["bond", "red-hand"],
  ["clock"],
  ["clock", "--as", "wren"],
  ["search", "the", "--kind", "clock"],
  // a faction only the GM knows of reads as an id nothing has (review m11 P2-1)
  ["bond", "pale"],
  ["bond", "pale", "--as", "wren"],
  ["bond", "wren", "pale"],
  ["bond", "hollis", "pale"],
  ["faction", "show", "pale"],
  ["search", "pale court"],
  // M12: the limits, which are the table's; the players, the spotlight
  ["limits"],
  ["player"],
  ["spotlight"],
  // M17: the world view, with the deep world's moons and the feasts where they are practised
  ["world"],
  // M17: who here follows a language, as each view believes it
  ["scene", "--in", "hill"],
  ["scene", "--in", "common", "--as", "tamsin"],
  // M14: the map (its text and its picture), a planned route and the weather
  ["map"],
  ["map", "--as", "wren"],
  ["map", "--svg", "ni-map.svg"],
  ["route", "wren", "tamsin", "--to", "old-mill"],
  // a secret place, and a mode that is wrong too: refused as no place at all (review m14 P2-3)
  ["route", "wren", "tamsin", "--to", "smugglers", "--by", "camel"],
  ["weather"],
  ["search", "smugglers"],
  // M14: the encounter tables a player view may list; the puzzles it knows
  ["encounter"],
  ["puzzle"],
  ["puzzle", "show", "riddle"],
  ["puzzle", "show", "vault"],
];

/** M13: a thing's history and an NPC's purse, which only the --gm property's setup makes. */
const M13_VIEWS: readonly string[][] = [
  ["thing", "tunnel-map"],
  ["purse", "hollis"],
  // M13 fixes: the markets the party knows (the inn's), and what Rook's pack held
  ["market"],
  ["thing", "note"],
];

interface Ev {
  readonly seq: number;
  readonly undoes: number | null;
  readonly undoable?: boolean;
}

/**
 * Which test is running. A property that ran past its time keeps running after vitest moves on,
 * in the same worker, with the same dice and the same command queue: its next command throws, so
 * it cannot draw the next property's dice (the M12 NI40 run).
 */
let generation = 0;
beforeEach(() => {
  generation++;
});

/** One of the two runs: its campaign, and a name for each of its events that both runs share. */
export class Run {
  readonly dir = copyExample();
  readonly generation = generation;
  /** The dice seed of the next command, set in its own turn of the queue (bardoInAfter). */
  #seed: number | null = null;
  /**
   * The ids its setup gave its story material: the run's own, never a global, so a property that
   * ran past its time and still runs cannot write another run's (the M12 NI40 run).
   */
  readonly ids: Ids = { thread: "", clue: "", gmClue: "" };
  readonly labels = new Map<number, string>();
  /** The last event whose sights were checked for hidden names (sightLogs). */
  namesChecked = 0;
  /** The events undo would take back, latest last, by name. */
  readonly stack: string[] = [];
  #seen = 0;

  /** The next command rolls from this seed, whatever ran between. */
  seed(n: number) {
    this.#seed = n;
    return this;
  }

  /** bardoIn, stopped once its test is over, with the seed set just before the command. */
  #bardo(args: readonly string[]) {
    if (this.generation !== generation)
      throw new Error("a property that ran past its time stops here");
    const seed = this.#seed;
    this.#seed = null;
    return bardoInAfter(
      () => {
        if (seed !== null) dice.n = seed;
      },
      this.dir,
      ...args,
    );
  }

  async run(label: string, args: readonly string[]) {
    const r = await this.#bardo(args);
    const all = lines(join(this.dir, ".bardo/events.jsonl")) as Ev[];
    for (const e of all.slice(this.#seen)) {
      this.labels.set(e.seq, e.undoes === null ? label : `undo-${label}`);
      if (e.undoes !== null) this.stack.pop();
      // undo never takes back a pause or its resume (M12): they are not on the stack
      else if (e.undoable !== false) this.stack.push(label);
    }
    this.#seen = all.length;
    return r;
  }

  async must(label: string, ...args: string[]) {
    const r = await this.run(label, args);
    expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  }

  /** The output with what must differ between the runs made alike. */
  norm(text: string) {
    const name = (n: string) => this.labels.get(Number(n)) ?? `?${n}`;
    return (
      text
        .replace(/"revision":\d+/g, '"revision":#')
        .replace(/"ts":"[^"]*"/g, '"ts":"#"')
        .replace(/\b(ev|r)-(\d+)/g, (_, p, n) => `${p}-${name(n)}`)
        // an id Bardo made carries its event (madeId), which differs as event numbers do
        .replace(/([a-z0-9])-e(\d+)\b/g, (_, c, n) => `${c}-e${name(n)}`)
        .replace(/\bev:(\d+)/g, (_, n) => `ev:${name(n)}`)
        .replace(
          /"(seq|undid|undoes|sinceEvent)":(\d+)/g,
          (_, k, n) => `"${k}":"${name(n)}"`,
        )
        .replace(/\bevent (\d+)/g, (_, n) => `event ${name(n)}`)
        .replace(/^(\d+) /gm, (_, n) => `${name(n)} `)
        .replace(/^- (\d+) /gm, (_, n) => `- ${name(n)} `)
        .replace(/\b(th|cl)(\d+)/g, (_, p, n) => `${p}-${name(n)}`)
        .replace(/\bk_[0-9a-f]+/g, "k_#")
        .replace(/\btold\.[a-z0-9_-]+\.[0-9a-f]{16}\b/g, "told.#")
        .replace(
          /"events":\d+,"rolls":\d+,"voided":\d+/g,
          '"events":#,"rolls":#,"voided":#',
        )
        .replace(
          /\bevents \d+, rolls \d+, voided \d+/g,
          "events #, rolls #, voided #",
        )
    );
  }

  /**
   * What each viewer perceived, event by event, as stored with the events (ADR 0007): the party's
   * and each character's sight log, raw but for the ids of entities the viewer cannot name, which
   * read as it names them (people it cannot tell apart read alike), and then as the views read
   * it. Counts what it read in `sights`. Each event made since the last call must hold no real
   * name its viewer had not learned (the knowledge now is the knowledge at those events).
   */
  sightLogs() {
    const all = lines(join(this.dir, ".bardo/events.jsonl")) as (Ev & {
      sights?: { by: Record<string, Sight> };
    })[];
    const config = parseConfig(
      readFileSync(join(this.dir, "bardo.json"), "utf8"),
    );
    if (!config.ok) throw new Error("bardo.json");
    const entities = new Map<string, Entity>();
    for (const folder of ["characters", "npcs", "places", "things"])
      for (const n of readdirSync(join(this.dir, folder)).filter((f) =>
        f.endsWith(".md"),
      )) {
        const { header, body } = parseEntityFile(
          readFileSync(join(this.dir, folder, n), "utf8"),
        );
        if (header)
          entities.set(header.id, { path: `${folder}/${n}`, header, body });
      }
    const claimsOf = (id: string) => {
      const file = join(this.dir, "knowledge", `${id}.md`);
      const k = existsSync(file)
        ? parseKnowledge(readFileSync(file, "utf8"))
        : null;
      return k?.ok ? [...k.claims] : [];
    };
    const retired = retiredOf(all as unknown as EventLine[]);
    const out: string[] = [];
    for (const viewer of [":party", "wren", "tamsin"]) {
      // as the viewer names what it perceived now: people it cannot tell apart read alike
      const lens = makeLens(
        viewer === ":party"
          ? { kind: "party" }
          : { kind: "character", id: viewer },
        {
          config: config.config,
          entities,
          claims: (viewer === ":party" ? ["wren", "tamsin"] : [viewer]).flatMap(
            claimsOf,
          ),
          retired,
        },
      );
      const unnamed = [...entities.keys()].filter((id) => !lens.knows(id));
      const hiddenNames = [...entities.values()].flatMap((x) =>
        lens.knows(x.header.id)
          ? []
          : [x.header.name, ...(x.header.aliases ?? [])],
      );
      // an id, or a name token of one (with the stamp of the name it stands for)
      const idRe =
        unnamed.length === 0
          ? null
          : new RegExp(
              `\uE000(${unnamed.sort((a, b) => b.length - a.length).join("|")})(?:~[0-9a-f]{16})?\uE001|(?<![a-z0-9-])(${unnamed.join("|")})(?![a-z0-9-])`,
              "g",
            );
      const raw = (x: Sight) => {
        const json = JSON.stringify(x);
        return JSON.parse(
          idRe === null
            ? json
            : json.replace(
                idRe,
                (_, token: string | undefined, bare: string | undefined) =>
                  JSON.stringify(
                    `<${lens.display(token ?? bare ?? "").name}>`,
                  ).slice(1, -1),
              ),
        ) as unknown;
      };
      for (const e of all) {
        const sight = e.sights?.by[viewer];
        if (e.seq <= this.namesChecked || sight === undefined) continue;
        const json = JSON.stringify(sight).toLowerCase();
        for (const n of hiddenNames)
          expect(json, `${viewer} at ${e.seq}`).not.toContain(n.toLowerCase());
      }
      const log = all.flatMap((e) => {
        const sight = e.sights?.by[viewer];
        return sight === undefined
          ? []
          : [
              {
                event: this.labels.get(e.seq) ?? `?${e.seq}`,
                raw: raw(sight),
                sight: readSight(sight, lens),
              },
            ];
      });
      sights.read += log.length;
      out.push(`${viewer}\n${this.norm(JSON.stringify(log))}`);
    }
    this.namesChecked = all.at(-1)?.seq ?? 0;
    return out;
  }

  async views(views: readonly string[][] = VIEWS(this.ids)) {
    const out: string[] = [];
    for (const v of views)
      for (const j of [[], ["--json"]]) {
        const r = await this.#bardo([...v, ...j]);
        out.push(
          `$ ${[...v, ...j].join(" ")}\n${this.norm(r.stdout + r.stderr)}`,
        );
        // M14: the map's picture is a player view too
        const svg = v[0] === "map" ? v[v.indexOf("--svg") + 1] : undefined;
        if (v.includes("--svg") && svg !== undefined)
          out.push(readFileSync(join(this.dir, svg), "utf8"));
      }
    return out;
  }
}

/**
 * The --gm properties' setup. `market`: the inn is a market of a seeded world (M13); the
 * unseen-detail twins leave it out, since a seed gives each place its own weather, and their
 * twins' far routes are of one length only in the same weather.
 */
const setup = async (r: Run, mixed: boolean, second = false, market = true) => {
  const must = (...args: string[]) => r.must("setup", ...args);
  // M12: an advancement rule, there before Bardo's first change
  writeFileSync(
    join(r.dir, "rules/growth.md"),
    "---\nbardo: advancement\nid: growth\nlevels:\n  - 2 at 3: counter hp +1; stat grit +1; ability knack\n  - 3 at 30: counter hp +1\n---\n",
  );
  // M13: a closed chest at the inn, Wren's open satchel and her knife, and purses, written
  // before Bardo's first change (as the rule is), so the play costs no more commands
  const thing = (id: string, at: string, extra = "") =>
    writeFileSync(
      join(r.dir, `things/${id}.md`),
      `---\nbardo: thing\nid: ${id}\nname: "${id[0]?.toUpperCase()}${id.slice(1)}"\nat: ${at}\n${extra}---\n`,
    );
  thing("chest", "lantern-inn", "capacity: 4\nconditions:\n  - closed\n");
  thing("satchel", "wren", "capacity: 3\n");
  thing("knife", "wren", "facts:\n  value: 12\n");
  for (const [file, after, purse] of [
    ["characters/wren.md", "  hp: 8\n", "  purse.mark: 500\n"],
    ["characters/tamsin.md", "  hp: 10\n", "  purse.ring: 100\n"],
    ["npcs/hollis.md", "  hp: 6\n", "  purse.mark: 40\n"],
  ] as const) {
    const path = join(r.dir, file);
    writeFileSync(
      path,
      readFileSync(path, "utf8").replace(after, after + purse),
    );
  }
  // M13 fixes: a far camp no step reaches, with Rook, Jory, Rook's pack and the note in it; a
  // market at the inn (a seed and a market file); Bardo's gear table
  const file = (path: string, text: string) =>
    writeFileSync(join(r.dir, path), text);
  file(
    "places/far-camp.md",
    '---\nbardo: place\nid: far-camp\nname: "Far Camp"\nexits:\n  - far-field: 60\n---\n',
  );
  // M16: a field beyond the camp, and a drover there, whom the world may move (simgoal)
  file(
    "places/far-field.md",
    '---\nbardo: place\nid: far-field\nname: "Far Field"\nexits:\n  - far-camp: 60\n---\n',
  );
  file(
    "npcs/drover.md",
    '---\nbardo: npc\nid: drover\nname: "Drover"\nat: far-camp\n---\n',
  );
  for (const n of ["rook", "jory"])
    file(
      `npcs/${n}.md`,
      `---\nbardo: npc\nid: ${n}\nname: "${n[0]?.toUpperCase()}${n.slice(1)}"\nat: far-camp\ncounters:\n  purse.mark: 30\n---\n`,
    );
  thing("rook-pack", "rook", "capacity: 3\n");
  thing("note", "rook-pack");
  mkdirSync(join(r.dir, "tables"), { recursive: true });
  file("tables/loot.md", starterTableText("items-gear", "loot") ?? "");
  if (market) {
    file(
      "rules/world/markets.md",
      "# World markets\n<!-- bardo:markets v1 -->\n\n## Settlements\n- lantern-inn | 3 | grain,wool | ore\n",
    );
    const cfgPath = join(r.dir, "bardo.json");
    const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
    writeFileSync(
      cfgPath,
      `${JSON.stringify({ ...cfg, world: { ...(cfg.world ?? {}), seed: "abcdef12" } }, null, 2)}\n`,
    );
  }
  // M16: the world moves on its own as days pass, at the inn's market too (its stock, its rumours)
  if (market) await must("module", "on", "simulation");
  // M14: hidden ways, travel by road and weather, and the map; a secret undercroft under the
  // inn, with a way up into it, that no one has discovered (review m14 round 3)
  await must("module", "on", "exploration");
  await must(
    "add",
    "place",
    "The Undercroft",
    "--id",
    "undercroft",
    "--gm",
    "--exit",
    "lantern-inn:2",
  );
  // M11: a faction the party knows of, which Tamsin belongs to
  await must("module", "on", "factions", "economy", "items");
  // M12: two players at the table
  await must("module", "on", "players");
  // M17: languages; the party speaks the common tongue alone (no languages fact, no people)
  await must("module", "on", "languages");
  await must("player", "add", "Ana", "--plays", "wren");
  await must("player", "add", "Bo", "--plays", "tamsin");
  // M17: a deep world, seeded in both twins alike. Its pack's travel tuning lets no weather slow a
  // leg of any kind of way, so the twins' unseen journeys, which differ in where they go, take the
  // same time by construction (a seeded world has weather at every place, review m17)
  const still = Object.fromEntries(
    Object.entries({
      ...TRAVEL_DEFAULTS.kinds,
      ...structureOf(DEFAULT_PACK).routes,
    }).map(([k, v]) => [k, { pace: v.pace, weather: 0 }]),
  );
  writeFileSync(
    join(r.dir, PACK_PATH),
    serializePack({ ...DEFAULT_PACK, travel: { kinds: still } }),
  );
  // a seed M13's market twins already hold grows a deep world too (version 2)
  const cfgPath = join(r.dir, "bardo.json");
  const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
  if (cfg.world?.seed) {
    writeFileSync(
      cfgPath,
      `${JSON.stringify({ ...cfg, world: { ...cfg.world, version: 2 } }, null, 2)}\n`,
    );
    await must("world", "seed", "--regions", "2");
  } else await must("world", "seed", "--seed", "0a1b2c3d", "--regions", "2");
  // M14: a daily activity on the campaign's notice check, its cost a ration a day
  writeFileSync(
    join(r.dir, "rules/drill.md"),
    "---\nbardo: activity\nid: drill\ncheck: notice\nevery: day\ncost:\n  - self rations -1\nresults:\n  - success: self knack +1d2\n  - clue: self gains focused for 1d\n  - nothing: self gains weary for 1h\n---\n",
  );
  writeFileSync(
    join(r.dir, "rules/nap.md"),
    "---\nbardo: activity\nid: nap\ncheck: notice\nevery: day\nresults:\n  - success: self knack +1\n---\n",
  );
  await must("module", "on", "downtime");
  await must("check", "--accept");
  await must("rules", "approve", "notice");
  for (const who of ["wren", "tamsin", "hollis"])
    await must("counter", who, "rations", "=40", "--gm-reply");
  // a success rolls a die, so an NPC's downtime rolls as many dice as his GM-only wits let him
  // succeed (review m14 P1-2)
  for (const who of ["wren", "tamsin", "hollis"])
    await must("counter", who, "knack", "=0", "--gm-reply");
  await must("set", "hollis", "wits=1", "--gm");
  // M14: a public puzzle whose solution differs between the twins (the second's is another), and
  // whose answers tried in play match neither: every party view must read alike
  await must("module", "on", "puzzles");
  await must(
    "puzzle",
    "add",
    "riddle",
    "Pale and round, it walks the night.",
    "--solution",
    second ? "a shadow|the tide" : "the moon",
  );
  // M14: a public encounter table that fits anywhere, checked as time passes and on travel, at
  // chance 0: its checks roll no die, so a GM-only table that fits better (encgm) makes the
  // twins roll different numbers of dice, which no view, undo's included, may count (review m14 P1-1)
  await must("module", "on", "encounters");
  await must(
    "encounter",
    "add",
    "trail",
    "--name",
    "On the trail",
    "--entry",
    "a fallen tree",
    "--entry",
    "a stranger asking the way",
    "--chance",
    "0",
  );
  await must("add", "faction", "The Red Hand", "--id", "red-hand");
  await must("faction", "join", "red-hand", "tamsin");
  await must("bond", "red-hand", "party", "wary");
  // M11: a public countdown and a GM clock both runs share, which the second's GM ticks back
  await must(
    "clock",
    "add",
    "The harvest",
    "6",
    "--id",
    "harvest",
    "--every",
    "30m",
  );
  if (mixed)
    await must(
      "clock",
      "add",
      "The plan",
      "8",
      "--id",
      "plan",
      "--gm",
      "--every",
      "15m",
    );
  await must("fight", "settings", "--round", "1m", "--defeat", "hp<=0");
  for (const name of ["Vask", "Mira"])
    await must(
      "add",
      "npc",
      name,
      "--at",
      "old-mill",
      "--counter",
      "hp=40",
      "--text",
      `${name} of the mill`,
    );
  for (const who of PEOPLE) {
    await must("set", who, "pow=20", "--gm");
    await must("counter", who, "mark", "=50");
  }
  await must("counter", "hollis", "hp", "=12");
  // what Mira believes and tells, true in the first run; the second may make it false (truth)
  await must("set", "vask", "loyalty=loyal");
  await must(
    "learn",
    "mira",
    "Vask is loyal to the miller.",
    "--believes",
    "vask:loyalty=loyal",
  );
  await must(
    "world",
    "routine",
    "mira",
    "--home",
    "old-mill",
    "--slot",
    "00:30-01:30 lantern-inn",
  );
  const rule = async (id: string, ...effects: string[]) => {
    await must(
      "rules",
      "add",
      id,
      "--roll",
      "1d6+POW",
      "--band",
      "21+:hit",
      "--band=-20:miss",
      ...effects.flatMap((e) => ["--effect", e]),
    );
    await must("rules", "approve", id);
  };
  await rule("jab", "hit: target hp -1d4", "hit: target gains dazed for 10m");
  await rule("hexmark", "hit: target gains hexed");
  await rule("daze1r", "hit: target gains stunned for 1r");
  await rule("cure", "hit: target loses dazed", "hit: target loses cursed");
  // M10: a thread the party knows, a clue pointing to it, and one whose link is the GM's
  const made = async (key: keyof Ids, field: string, ...args: string[]) => {
    const out = await r.run("setup", [...args, "--json"]);
    expect(out.code, out.stdout).toBe(0);
    const data = out.json?.data as Record<string, unknown> | undefined;
    r.ids[key] = String(data?.[field]);
  };
  await made(
    "thread",
    "threadId",
    "thread",
    "add",
    "Hollis owes the miller a debt.",
    "--about",
    "hollis",
  );
  await made(
    "clue",
    "clueId",
    "clue",
    "add",
    "A tally of debts chalked behind the bar.",
    "--points-to",
    r.ids.thread,
  );
  await made(
    "gmClue",
    "clueId",
    "clue",
    "add",
    "A smear of flour on the cellar door.",
    "--points-to",
    "hollis",
    "--gm",
  );
  for (const op of GM_OPS)
    for (const c of HIDDEN)
      await rule(
        gmRule(op, c),
        `hit: self ${op === "loses" ? "loses" : "gains"} ${c}${op.startsWith("gains for") ? op.slice("gains".length) : ""}`,
        ...(mixed ? ["hit: self mark -1"] : []),
      );
};

/** The ids setup gives the story material it makes (the same in both runs: setup checks it). */
interface Ids {
  thread: string;
  clue: string;
  gmClue: string;
}
/** Words only the GM's story material holds. */
const GM_WORDS = "smugglers tunnel beneath chapel";

const GM_ARGS: Partial<Record<GmChange["kind"], string[]>> = {
  truth: ["set", "vask", "loyalty=traitor", "--gm"],
  debt: ["set", "hollis", "debt=forty", "--gm"],
  record: ["record", `Hollis bricks up the ${GM_WORDS}.`, "--gm"],
  quest: [
    "quest",
    "add",
    `Flood the ${GM_WORDS}`,
    "--kind",
    "secret",
    "--goal",
    `Hollis means to flood the ${GM_WORDS}.`,
  ],
  schedule: [
    "time",
    "schedule",
    `The ${GM_WORDS} floods.`,
    "--in",
    "30d",
    "--gm",
  ],
  drip: [
    "time",
    "schedule",
    `The ${GM_WORDS} drips.`,
    "--in",
    "1m",
    "--every",
    "10m",
    "--count",
    "4",
    "--gm",
  ],
  crypt: [
    "add",
    "place",
    "Sunken Crypt",
    "--text",
    "A flooded crypt where the cult meets.",
  ],
  vesper: [
    "add",
    "npc",
    "Lord Vesper",
    "--at",
    "sunken-crypt",
    "--text",
    "The cult's high priest, who stole the bell.",
  ],
  hush: ["set", "hollis", "--secret", "ledger=forty"],
  questclue: ["quest", "clue", "q0", `The ${GM_WORDS} hides the bell.`, "--gm"],
  bondgm: [
    "bond",
    "hollis",
    "wren",
    "hostile",
    "--gm",
    "--note",
    `He fears the ${GM_WORDS}.`,
  ],
  bondfar: ["bond", "vask", "mira", "devoted", "--gm"],
  bondstep: ["bond", "hollis", "wren", "-2", "--gm"],
  reputestep: ["bond", "red-hand", "party", "+3", "--gm"],
  spy: ["faction", "join", "red-hand", "hollis", "--gm", "--rank", "fence"],
  spyfar: ["faction", "join", "red-hand", "vask", "--gm"],
  repute: ["bond", "red-hand", "party", "devoted", "--gm"],
  gmclock: [
    "clock",
    "add",
    `The ${GM_WORDS} floods`,
    "5",
    "--gm",
    "--every",
    "20m",
  ],
  gmuntick: ["clock", "tick", "plan", "-1", "--gm"],
  pale: ["add", "faction", "The Pale Court", "--id", "pale", "--gm"],
  palerepute: ["bond", "pale", "party", "hostile", "--gm"],
  palebond: ["bond", "hollis", "pale", "devoted", "--gm"],
  palemember: ["faction", "join", "pale", "hollis", "--gm", "--rank", "envoy"],
  profile: [
    "profile",
    "hollis",
    "--motive",
    `Keep the ${GM_WORDS} hidden.`,
    "--voice",
    "A cult whisper.",
  ],
  wetsand: ["clue", "add", "Wet sand on the mill steps.", "--at", "old-mill"],
  farxp: ["xp", "vask", "20", "--reason", `the ${GM_WORDS}`],
  faradvance: ["advance", "vask", "--reason", `the ${GM_WORDS}`],
  nearxp: ["xp", "hollis", "1", "--reason", `the ${GM_WORDS}`],
  boxed: [
    "add",
    "thing",
    `Map of the ${GM_WORDS}`,
    "--id",
    "tunnel-map",
    "--at",
    "chest",
  ],
  knifevalue: ["set", "knife", "value=90", "--gm"],
  hollispurse: [
    "counter",
    "hollis",
    "purse.mark",
    "+7",
    "--reason",
    `the ${GM_WORDS}`,
  ],
  farpay: ["pay", "rook", "jory", "5", "mark", "--reason", `the ${GM_WORDS}`],
  farbuy: ["buy", "rook", "ale", "--price", "2"],
  hiddenale: ["add", "thing", "Ale", "--at", "rook"],
  hiddenrope: ["add", "thing", "Hemp Rope", "--at", "rook"],
  farout: [
    "give",
    "note",
    "--out-of",
    "rook-pack",
    "--to",
    "jory",
    "--force",
    "--reason",
    `the ${GM_WORDS}`,
  ],
  farinto: ["give", "note", "--into", "rook-pack"],
  innpeople: ["set", "lantern-inn", "people=hill", "--gm"],
  gmitem: [
    "item",
    "roll",
    "loot",
    "--at",
    "far-camp",
    "--gm",
    "--reason",
    `the ${GM_WORDS}`,
  ],
  secretplace: [
    "add",
    "place",
    `The ${GM_WORDS}`,
    "--id",
    "smugglers",
    "--gm",
    "--exit",
    "square:3",
  ],
  secretway: [
    "exit",
    "square",
    "smugglers",
    "--minutes",
    "3",
    "--kind",
    "trail",
    "--reason",
    `the ${GM_WORDS}`,
  ],
  hiddenway: [
    "exit",
    "lantern-inn",
    "sunken-crypt",
    "--minutes",
    "5",
    "--gm",
    "--both",
  ],
  hidecrypt: ["hide", "sunken-crypt"],
  secretunway: ["exit", "square", "smugglers", "--remove"],
  secretunboth: ["exit", "square", "smugglers", "--remove", "--both"],
  farexit: ["exit", "ford", "old-mill", "--minutes", "25"],
  farway: ["exit", "ford", "square", "--minutes", "40", "--kind", "road"],
  farweather: ["weather", "set", "storm", "--at", "ford"],
  innway: ["exit", "lantern-inn", "old-mill", "--minutes", "30"],
  hidemillford: ["exit", "old-mill", "ford", "--minutes", "20", "--gm"],
  shortcut: ["exit", "square", "old-mill", "--minutes", "1"],
  hideout: ["exit", "undercroft", "lantern-inn", "--minutes", "2", "--gm"],
  encgm: [
    "encounter",
    "add",
    "ambush",
    "--gm",
    "--name",
    `The ${GM_WORDS}`,
    "--entry",
    `cultists from the ${GM_WORDS}`,
    "--entry",
    "nightshade smoke",
    "--time",
    "morning,afternoon,evening,night",
    "--chance",
    "50",
  ],
  encroll: ["encounter", "roll", "--gm", "--reason", `the ${GM_WORDS}`],
  // high enough that his downtime always succeeds, and rolls its result's die
  hollisw: ["set", "hollis", "wits=20", "--gm"],
  gmpuzzle: [
    "puzzle",
    "add",
    "vault",
    `The ${GM_WORDS} lock.`,
    "--solution",
    "nightshade",
    "--gm",
  ],
  gmhint: ["puzzle", "hint", "add", "vault", `It grows by the ${GM_WORDS}.`],
  gmattempt: ["puzzle", "attempt", "vault", "nightshade"],
  simgoal: [
    "clock",
    "add",
    `The ${GM_WORDS} errand`,
    "4",
    "--npc",
    "drover",
    "--toward",
    "far-field",
    "--gm",
  ],
  simclock: [
    "clock",
    "add",
    `The ${GM_WORDS} scheme`,
    "3",
    "--faction",
    "red-hand",
    "--toward",
    "far-camp",
    "--gm",
  ],
  simrich: ["profile", "red-hand", "--resources", "5 — every toll"],
};

const gmArgs = (g: GmChange, ids: Ids): string[] => {
  if (g.kind === "condition")
    return [
      "roll",
      "--gm",
      "--check",
      gmRule(g.op, g.condition),
      "--who",
      g.who,
      "--reason",
      "hidden",
    ];
  if (g.kind === "thread")
    return [
      "thread",
      "add",
      `The ${GM_WORDS} will flood.`,
      "--gm",
      "--about",
      "hollis",
    ];
  if (g.kind === "clue")
    return [
      "clue",
      "add",
      `Wet sand from the ${GM_WORDS}.`,
      "--gm",
      "--points-to",
      ids.thread,
      "--at",
      "old-mill",
    ];
  if (g.kind === "soon")
    return [
      "time",
      "schedule",
      `The ${GM_WORDS} caves in.`,
      "--in",
      g.delay,
      "--gm",
    ];
  return GM_ARGS[g.kind] ?? [];
};

const property = (mixed: boolean) =>
  fc.asyncProperty(
    fc.array(
      fc.record({
        step,
        hidden: fc.array(gmChange, { maxLength: 2 }),
      }),
      { minLength: 4, maxLength: 12 },
    ),
    async (play) => {
      const a = new Run();
      const b = new Run();
      try {
        await setup(a.seed(7), mixed);
        await setup(b.seed(7), mixed, true);
        expect(b.ids, "the twins' setups gave the same ids").toEqual(a.ids);
        for (const [i, { step: s, hidden }] of play.entries()) {
          // the --gm changes, in the second run only, with dice of their own
          for (const [k, g] of hidden.entries()) {
            // Hollis's experience stays below his first level's 3: whether he advances would
            // tell, which is the next change a counter shows, not a leak (only his values are)
            if (g.kind === "nearxp" && hollisXp(b.dir) + 1 >= 3) continue;
            const ran = await b
              .seed(9_000 + k)
              .run(`gm-${i}-${k}`, gmArgs(g, b.ids));
            if (ran.code === 0) {
              ranKinds.add(g.kind);
              tally.hidden++;
              if (g.kind !== "condition") tally.story++;
            }
          }
          const label = `p${i}`;
          if (s.kind === "undo") {
            if (a.stack.at(-1)?.startsWith("p") !== true) continue;
            while (b.stack.at(-1)?.startsWith("gm-"))
              await b.run(`ungm-${i}`, ["undo"]);
          }
          const json = i % 2 === 0 ? ["--json"] : [];
          const args = [...argsOf(s, a.ids), ...json];
          const ra = await a.seed(100 + i).run(label, args);
          const rb = await b
            .seed(100 + i)
            .run(label, [...argsOf(s, b.ids, true), ...json]);
          const what = `step ${i}: ${args.join(" ")}`;
          expect(rb.code, what).toBe(ra.code);
          expect(b.norm(rb.stdout + rb.stderr), what).toBe(
            a.norm(ra.stdout + ra.stderr),
          );
          // what each viewer perceived is the same in both, event by event
          const [sa, sb] = [a.sightLogs(), b.sightLogs()];
          for (const [j, v] of sa.entries()) expect(sb[j], what).toBe(v);
          const [va, vb] = sights.views
            ? [
                await a.views([...VIEWS(a.ids), ...M13_VIEWS]),
                await b.views([...VIEWS(b.ids), ...M13_VIEWS]),
              ]
            : [[], []];
          for (const [j, v] of va.entries()) expect(vb[j], what).toBe(v);
          // the comparison is worth something only where the truths differ
          if (truths(a.dir) !== truths(b.dir)) tally.diverged++;
        }
        tally.fired += gmFires(b.dir);
      } finally {
        cleanup(join(a.dir, ".."));
        cleanup(join(b.dir, ".."));
      }
    },
  );

const plain = (step: Step) => ({ step, hidden: [] as GmChange[] });
const after = (step: Step, ...hidden: GmChange[]) => ({ step, hidden });
const gm = (
  who: (typeof PEOPLE)[number],
  op: (typeof GM_OPS)[number],
  condition: (typeof HIDDEN)[number],
): GmChange => ({ kind: "condition", who, op, condition });
const cond = (
  holder: (typeof PEOPLE)[number],
  op: "add" | "remove",
  name: (typeof HIDDEN)[number] | "prone",
  span: null | "10m" | "1r" = null,
): Step => ({ kind: "condition", holder, op, name, for: span });
const UNDO: Step = { kind: "undo" };
const TIME: Step = { kind: "time", span: "15m" };
const JAB: Step = { kind: "check", rule: "jab", target: "hollis" };
/** Pinned plays, one for each way a --gm change has shown so far: they run every time. */
const EXAMPLES: [{ step: Step; hidden: GmChange[] }[]][] = [
  // P2-1, P2-2: a condition change, and its undo, whatever the truth was
  [
    [
      after(cond("hollis", "add", "cursed"), gm("hollis", "gains", "cursed")),
      plain(UNDO),
      after(
        cond("hollis", "remove", "cursed"),
        gm("hollis", "gains", "cursed"),
      ),
      plain(UNDO),
      plain(cond("hollis", "add", "cursed")),
      after(cond("hollis", "add", "cursed"), gm("hollis", "loses", "cursed")),
    ],
  ],
  // P2-4: a round trip, and a party member's walk-in, after a --gm curse
  [
    [
      after({ kind: "travel", to: "square" }, gm("hollis", "gains", "cursed")),
      plain({ kind: "travel", to: "lantern-inn" }),
      after(
        { kind: "move", who: "tamsin", to: "square" },
        gm("wren", "gains", "hexed"),
      ),
      plain({ kind: "move", who: "tamsin", to: "lantern-inn" }),
    ],
  ],
  // a timed condition they saw ends for them on its time, whatever a --gm change did to it;
  // and the end of a --gm one is no one's, nor is its file in undo
  [
    [
      plain(cond("hollis", "add", "dazed", "10m")),
      after(
        TIME,
        gm("hollis", "loses", "dazed"),
        gm("wren", "gains for 10m", "cursed"),
      ),
      plain(UNDO),
      plain(TIME),
    ],
  ],
  // the time left they see is theirs: a --gm change sets a new end a minute later
  [
    [
      plain(cond("hollis", "add", "dazed", "10m")),
      plain({ kind: "fight", action: "start" }),
      plain({ kind: "fight", action: "turn" }),
      after(
        { kind: "fight", action: "turn" },
        gm("hollis", "gains for 10m", "dazed"),
      ),
      plain({ kind: "fight", action: "end" }),
    ],
  ],
  // a check's change, and its undo, read alike; the order of conditions is the view's
  [
    [
      after(
        { kind: "check", rule: "hexmark", target: "hollis" },
        gm("hollis", "gains", "hexed"),
      ),
      plain(UNDO),
      plain(cond("hollis", "add", "cursed")),
      after(
        { kind: "check", rule: "hexmark", target: "hollis" },
        gm("hollis", "loses", "cursed"),
      ),
    ],
  ],
  // a hand change that puts back what a check did keeps the re-roll a re-roll in both
  [
    [
      plain(JAB),
      after(cond("hollis", "remove", "dazed"), gm("hollis", "loses", "dazed")),
      plain(JAB),
    ],
  ],
  // M10: a falsehood Mira tells reads as a truth would, passed on and doubted
  [
    [
      after({ kind: "travel", to: "old-mill" }, { kind: "truth" }),
      plain({ kind: "tell", teller: "mira", listener: "wren" }),
      plain({ kind: "tell", teller: "wren", listener: "tamsin" }),
      plain({ kind: "distrust", holder: "tamsin" }),
      plain(UNDO),
      plain({ kind: "distrust", holder: "wren" }),
    ],
  ],
  // M10: a play session's start, draft and recap read alike beside --gm material
  [
    [
      plain({ kind: "session", action: "start" }),
      after(
        { kind: "check", rule: "jab", target: "hollis" },
        { kind: "thread" },
      ),
      after({ kind: "session", action: "end-bare" }, { kind: "clue" }),
      after({ kind: "session", action: "end" }, { kind: "truth" }),
      plain(UNDO),
      plain({ kind: "session", action: "end" }),
    ],
  ],
  // M10: a found clue and a thread's close and reopen read alike beside --gm story material
  [
    [
      after(
        { kind: "found", clue: "open", by: "wren" },
        { kind: "thread" },
        { kind: "clue" },
      ),
      after({ kind: "thread", action: "close" }, { kind: "thread" }),
      plain({ kind: "found", clue: "gm", by: "tamsin" }),
      after({ kind: "thread", action: "add" }, { kind: "clue" }),
      plain(UNDO),
      plain({ kind: "thread", action: "reopen" }),
    ],
  ],
  // M10 fixes: every kind of --gm story material, an unmet place and NPC, and a GM recap
  [
    [
      after(
        { kind: "session", action: "start" },
        { kind: "record" },
        { kind: "quest" },
      ),
      after(
        { kind: "tell", teller: "mira", listener: "wren" },
        { kind: "schedule" },
        { kind: "crypt" },
      ),
      after({ kind: "travel", to: "old-mill" }, { kind: "vesper" }),
      after(
        { kind: "tell", teller: "mira", listener: "wren" },
        { kind: "truth" },
      ),
      plain({ kind: "session", action: "end" }),
      plain(TIME),
      plain({ kind: "session", action: "start" }),
    ],
  ],
  // M10 fixes 2 (P2-2): a belief reads alike, its truth set by --gm or not there at all
  [
    [
      after({ kind: "believe", who: "wren" }, { kind: "debt" }),
      plain({ kind: "believe", who: "tamsin" }),
      plain(UNDO),
      plain({ kind: "tell", teller: "wren", listener: "tamsin" }),
    ],
  ],
  // M10 fixes 2 (P1-1): a GM-only consequence fires during time, travel, a move and a new round
  [
    [
      after(TIME, { kind: "soon", delay: "1m" }),
      after({ kind: "travel", to: "square" }, { kind: "soon", delay: "1m" }),
      after(
        { kind: "move", who: "tamsin", to: "lantern-inn" },
        { kind: "soon", delay: "1m" },
      ),
      plain({ kind: "fight", action: "start" }),
      plain({ kind: "fight", action: "turn" }),
      after({ kind: "fight", action: "turn" }, { kind: "soon", delay: "1m" }),
      after({ kind: "time", span: "40m" }, { kind: "soon", delay: "20m" }),
      plain(UNDO),
    ],
  ],
  // M10 fixes 3 (P1-1, P2-1): public consequences scheduled after GM-only ones keep their ids,
  // and four of each due at once fire as each schedule's own cap says, the party warned only of
  // its own deferral
  [
    [
      after(
        { kind: "schedule", delay: "1m" },
        { kind: "soon", delay: "1m" },
        { kind: "soon", delay: "1m" },
      ),
      after(
        { kind: "schedule", delay: "1m" },
        { kind: "soon", delay: "1m" },
        { kind: "soon", delay: "1m" },
      ),
      plain({ kind: "schedule", delay: "1m" }),
      plain({ kind: "schedule", delay: "1m" }),
      plain(TIME),
      plain(TIME),
      plain(UNDO),
      after({ kind: "schedule", delay: "20m" }, { kind: "soon", delay: "1m" }),
    ],
  ],
  // M10 fixes 4 (P2-2, seed 550158290): a secret quest added between two identical checks parts
  // nothing in a party view, so the second is a re-roll in both runs
  [
    [
      plain({ kind: "check", rule: "cure", target: "hollis" }),
      after(
        { kind: "check", rule: "cure", target: "hollis" },
        { kind: "quest" },
      ),
    ],
  ],
  // M10 fixes 5 (review m10-fixes-4 P2-1): an add of a place, an add of an NPC whose name the party
  // has not learned, a secret set and a public clue no one found, each between two identical
  // checks, part nothing in a player view: the party's view does not show them
  [
    [
      plain({ kind: "check", rule: "cure", target: "hollis" }),
      after(
        { kind: "check", rule: "cure", target: "hollis" },
        { kind: "crypt" },
      ),
      after(
        { kind: "check", rule: "cure", target: "hollis" },
        { kind: "vesper" },
      ),
      after(
        { kind: "check", rule: "cure", target: "hollis" },
        { kind: "hush" },
      ),
      after(
        { kind: "check", rule: "cure", target: "hollis" },
        { kind: "wetsand" },
      ),
      plain(UNDO),
    ],
  ],
  // M10 fixes 6 (review m10-fixes-5 P1-1): a GM-only clue on the public main quest between two
  // identical checks parts nothing for the party, and moves no stall count the party's check reads
  [
    [
      plain({ kind: "check", rule: "cure", target: "hollis" }),
      after(
        { kind: "check", rule: "cure", target: "hollis" },
        { kind: "questclue" },
      ),
      plain({ kind: "wait" }),
      after({ kind: "wait" }, { kind: "questclue" }),
      plain(UNDO),
    ],
  ],
  // M11: a --gm bond beside the party, then the same bond changed in front of it: the party
  // reads it from what it believed, and a change to what it believed reads as none
  [
    [
      plain({ kind: "bond", holder: "hollis", attitude: "friendly" }),
      after(TIME, { kind: "bondgm" }, { kind: "bondfar" }),
      plain({ kind: "bond", holder: "hollis", attitude: "friendly" }),
      plain({ kind: "bond", holder: "hollis", attitude: "wary" }),
      after(TIME, { kind: "bondgm" }),
      plain({ kind: "bond", holder: "wren", attitude: "wary" }),
      plain(UNDO),
    ],
  ],
  // M11: --gm steps, then public steps the party would read the truth from: refused alike in
  // both runs, and the attitude named in front of the party reads alike (review m11 P2-2)
  [
    [
      after(TIME, { kind: "bondstep" }, { kind: "reputestep" }),
      plain({ kind: "bond", holder: "hollis", attitude: "+1" }),
      after(
        { kind: "bond", holder: "wren", attitude: "+1" },
        { kind: "bondstep" },
      ),
      plain({ kind: "bond", holder: "hollis", attitude: "friendly" }),
      plain(UNDO),
    ],
  ],
  // M11: a spy and a secret reputation read in every player view as no member and the
  // reputation the party last heard
  [
    [
      after(JAB, { kind: "spy" }, { kind: "repute" }),
      plain(TIME),
      after({ kind: "move", who: "hollis", to: "square" }, { kind: "spyfar" }),
      plain({ kind: "move", who: "hollis", to: "lantern-inn" }),
      plain(UNDO),
    ],
  ],
  // M11: GM clocks tick through the GM side of the schedule as time passes, beside the
  // party's countdown: no player view shows, counts or defers anything for them
  [
    [
      after(JAB, { kind: "gmclock" }, { kind: "gmclock" }, { kind: "gmclock" }),
      after({ kind: "time", span: "40m" }, { kind: "gmuntick" }),
      plain({ kind: "travel", to: "square" }),
      plain({ kind: "fight", action: "start" }),
      plain({ kind: "fight", action: "turn" }),
      plain({ kind: "fight", action: "end" }),
      plain(UNDO),
    ],
  ],
  // M11: a faction only the GM knows of, its bonds and its secret member, beside the party:
  // every player view reads its id as one nothing has (review m11 P2-1)
  [
    [
      after(
        JAB,
        { kind: "pale" },
        { kind: "palerepute" },
        { kind: "palebond" },
        { kind: "palemember" },
      ),
      plain({ kind: "bond", holder: "hollis", attitude: "friendly" }),
      plain(TIME),
      plain(UNDO),
    ],
  ],
  // M11: an NPC's profile is the GM's: no view shows it, counts it or matches its words
  [
    [
      after(JAB, { kind: "profile" }),
      plain(TIME),
      after(TIME, { kind: "profile" }),
      plain(UNDO),
    ],
  ], // M12: an NPC's advance refusal holds none of the experience the GM gave it, nor its level
  // (review m12 P3-A)
  [
    [
      after(
        { kind: "advance", who: "hollis" },
        { kind: "nearxp" },
        { kind: "nearxp" },
      ),
      plain({ kind: "advance", who: "hollis" }),
      plain(UNDO),
      after({ kind: "advance", who: "hollis" }, { kind: "nearxp" }),
    ],
  ],
  // the M12 NI40 counterexample: the check's die differed between the twins, because a property
  // that ran past its time still rolled from the same dice between the seed and the check (the
  // seed is now set in the command's own turn, and such a property stops: Run)
  [
    [
      after({ kind: "xp", who: "wren" }, { kind: "thread" }),
      after(
        { kind: "thread", action: "reopen" },
        gm("hollis", "gains for 1r", "dazed"),
      ),
      after({ kind: "believe", who: "tamsin" }, { kind: "quest" }),
      after(
        { kind: "schedule", delay: "20m" },
        gm("wren", "gains for 10m", "cursed"),
      ),
      after(
        { kind: "check", rule: "hexmark", target: "tamsin" },
        gm("hollis", "loses", "hexed"),
      ),
      plain({ kind: "handout", player: "ana" }),
    ],
  ],
  // M13: a ledger hidden in the closed chest, a value only the GM knows, purses only the GM
  // sees, and a payment and a trade far off, around the party's gear and money
  [
    [
      after({ kind: "gear", action: "equip" }, { kind: "boxed" }),
      after({ kind: "money", action: "buy" }, { kind: "knifevalue" }),
      after({ kind: "money", action: "pay" }, { kind: "hollispurse" }),
      after(
        { kind: "gear", action: "into" },
        { kind: "farout" },
        { kind: "farpay" },
      ),
      after({ kind: "money", action: "tip" }, { kind: "farbuy" }),
      plain({ kind: "money", action: "sell" }),
      after(
        { kind: "money", action: "buy" },
        { kind: "hiddenale" },
        { kind: "gmitem" },
      ),
      after({ kind: "item" }, { kind: "hiddenrope" }, { kind: "farinto" }),
      plain({ kind: "money", action: "market" }),
      after({ kind: "money", action: "market" }, { kind: "innpeople" }),
      plain(UNDO),
    ],
  ],
  // M16: days pass while the world weighs the GM's secrets: the drover's goal, a faction's GM-only
  // clock and its resources; the party at the inn reads the same days, prices and rumours
  [
    [
      after(
        { kind: "wait" },
        { kind: "simgoal" },
        { kind: "simclock" },
        { kind: "simrich" },
      ),
      plain({ kind: "money", action: "market" }),
      plain(TIME),
      plain(UNDO),
    ],
  ],
  // M14: a secret place by the square and a way into it, the crypt with a hidden way to the inn,
  // and the crypt made secret: the party walks by them all and sees none
  [
    [
      after(
        { kind: "travel", to: "square" },
        { kind: "secretplace" },
        { kind: "secretway" },
      ),
      after(
        { kind: "travel", to: "lantern-inn" },
        { kind: "crypt" },
        { kind: "hiddenway" },
      ),
      after(TIME, { kind: "hidecrypt" }),
      plain({ kind: "travel", to: "old-mill" }),
      plain(UNDO),
    ],
  ],
  // review m14 round 1: the party at the square sees nothing of the inn's new way, nor of the way
  // into the secret place removed (alone, then with the way back), a far way's change, a far way
  // added or a far storm; it travels to the secret place's id and reads no place at all
  [
    [
      after(
        { kind: "travel", to: "square" },
        { kind: "secretplace" },
        { kind: "secretway" },
      ),
      after(TIME, { kind: "innway" }, { kind: "secretunway" }),
      after({ kind: "travel", to: "smugglers" }, { kind: "secretway" }),
      after(
        TIME,
        { kind: "secretunboth" },
        { kind: "farexit" },
        { kind: "farway" },
      ),
      after(TIME, { kind: "farweather" }),
      plain({ kind: "travel", to: "old-mill" }),
    ],
  ],
  // review m14 round 2 P2-1: the mill's way to the ford hidden while the party is at the inn,
  // and a GM consequence due inside Vask's walk along it: one clock, the same in both twins
  [
    [
      after(TIME, { kind: "hidemillford" }, { kind: "soon", delay: "20m" }),
      plain({ kind: "vaskwalk", to: "ford" }),
      plain({ kind: "vaskwalk", to: "old-mill" }),
      plain(TIME),
    ],
  ],
  // round 2 P2-3: a shortcut from the square to the mill, made while the party is at the inn: its
  // route to the mill (a view) plans over its map, and reads alike
  [[after(TIME, { kind: "shortcut" }), plain(TIME)]],
  // round 3 P2-1: what the party stands in it sees. Forced into the secret undercroft, it holds no
  // claim to it, yet its map shows it and the way out, and hiding that way is refused
  [
    [
      plain({ kind: "trapdoor" }),
      after(TIME, { kind: "hideout" }),
      plain({ kind: "climbout" }),
    ],
  ],
  // review m14 P1-1: a journey whose encounter checks roll dice in the second twin alone, and its
  // undo
  [
    [
      after({ kind: "travel", to: "old-mill" }, { kind: "encgm" }),
      plain(UNDO),
      plain({ kind: "travel", to: "old-mill" }),
      plain(UNDO),
    ],
  ],
  // review m14 round 3 P1-1: a public consequence due at the party's place fires in front of them
  // during Hollis's costless day, which changes his file in the second twin alone, and its undo
  [
    [
      plain({ kind: "schedule", delay: "20m" }),
      after({ kind: "nap" }, { kind: "hollisw" }),
      plain(UNDO),
    ],
  ],
  // review m14 P1-2: an NPC's downtime that succeeds, and rolls, in one twin alone, and its undo
  [
    [
      after({ kind: "downtime", who: "hollis" }, { kind: "hollisw" }),
      plain(UNDO),
      plain({ kind: "downtime", who: "hollis" }),
      plain(UNDO),
    ],
  ],
  // NI40 seed -1529414676: a hidden thread shifts the travel's event number, by which the scene's
  // "Knows:" ordered the two bells the travel rang; claims now order by what the party perceives
  [
    [
      { step: { kind: "schedule", delay: "1m" }, hidden: [] },
      { step: { kind: "recur", delay: "1m" }, hidden: [] },
      { step: { kind: "session", action: "start" }, hidden: [] },
      { step: { kind: "travel", to: "square" }, hidden: [{ kind: "thread" }] },
      { step: { kind: "time", span: "15m" }, hidden: [] },
    ] as never,
  ],
];

/**
 * How long a part of a property may take: each of its plays at three times the longest one takes
 * beside the other test files under pnpm check, so a hang fails within minutes, a busy machine
 * does not, and more runs get more time (review m10-fixes-8 P3-4, perf-log P2-2). Times SLOW on
 * a slower platform.
 */
const budget = (plays: number, perPlay: number) =>
  Math.max(5 * 60_000, plays * perPlay) * SLOW;
/**
 * Three times the longest a play took under pnpm check (perf-log): some 16 s for the --gm twins
 * and the direct ones, some 46 s for the unseen-detail twins (twice what they took at load 35).
 */
const PLAY_MS = 48_000;
const UNSEEN_PLAY_MS = 140_000;

// Review m10-fixes-6: unseen-detail noninterference. Twins play the same random steps, and differ
// only in details no party member perceives: where an NPC starts and where he goes, out of the
// party's sight; the route and legs of his journey (as long, so the clock reads alike); the GM's
// --reason on events about people outside the party; the counters, conditions and facts of a
// thing an NPC carries or that lies far off; NPC-on-NPC events at other places, and places the
// party has never heard of (the second twin's own insertions). Every player view the property
// above compares must read the same in both, text and --json, with only event numbers, revisions
// and sequence numbers normalized. The replies of the steps that differ are player views too
// (m10b-sight-log): a step both twins took replies alike in both, and so do the views after it.
//
// Review m10-fixes-7 adds: a thing an NPC carries, with timed conditions, later given to the
// party; an NPC who arrives carrying one; a fight far off (the second twin's alone, started after a
// step and ended before the next, so no step of the play meets it); the GM's reasons drawn per
// occurrence in the second twin, so that two of them match in one twin and differ in the other; an
// NPC's plain roll and a modifier's reason in front of the party; a far journey that runs the
// clock alike in both; searches for the property's own words; and a count of unseen steps that
// succeeded in both twins, so that a play cannot pass by refusing them all.
//
// Review m10-fixes-8 adds: the far fight runs new rounds (a round lasts 1m) while the first twin
// passes the same minutes with `time advance`, each under the same name, so the two lines must read
// as one; it may run on into later steps of play, which then meet it (a duration in rounds, a check
// whose effect lasts rounds); it may be started in both twins, the second alone running unseen
// rounds, and Wren may walk in on it there (the twins' views count it from her first sight); a far
// NPC's journey against the first twin's `time advance` of its length; an NPC's labelled plain
// rolls and table rolls in front of the party. Review m10-fixes-9 adds durations in rounds on the
// place where Wren stands and on the lamp she carries, whose replies must read alike (a place or a
// thing takes part in a fight held where it is), and pins Wren walking out of a fight both twins
// have, the second alone running a round while she is away, and an undo of a turn she watched
// after walking in: the party's views count only the rounds and turns they were shown. A fight
// is ended before a step of the party's own
// fight, an undo, or anything that would show the second twin's alone to the party. Review
// m10-fixes-10 pins Wren's lamp leaving that fight in her hands, as she walks back from it and
// after she has joined it and left, before the second twin alone runs a round. Review
// m10-fixes-11 adds Hollis's forced rolls and checks about party characters, whose reasons are
// the GM's, two in a row, and Bram leaving the fight both twins have and joining it again behind
// Orla, which the party must not read as a round it could not see pass. Review m10-fixes-12 adds
// forced rolls whose targets differ between the twins where the party cannot tell them apart:
// two people it never met, and two hidden ones beside it shown alike. Review m10-fixes-13 adds
// forced checks with effects at someone far, a hidden-name NPC or one never met, and by someone
// far at a party character, and the party learning that hidden name later.
type Twin = "a" | "b";
/** The command a step's arguments run: `fight turn`, `move`, `time advance`. */
const SUBCOMMANDS = new Set([
  "fight",
  "time",
  "quest",
  "thread",
  "clue",
  "table",
  "world",
]);
const commandOf = (args: readonly string[]) =>
  SUBCOMMANDS.has(args[0] ?? "") ? args.slice(0, 2).join(" ") : (args[0] ?? "");
const UNSEEN_PLACES = {
  a: { start: "fen", away: "sanctum" },
  // Orsk's starts are the twins' own places: the moor, where Orla and Bram are, reads alike
  b: { start: "bog", away: "barrow" },
} as const;
const unseenStep = fc.oneof(
  { weight: 2, arbitrary: fc.constant({ kind: "scar-travel" as const }) },
  fc.constant({ kind: "amulet-to-wren" as const }),
  fc.constant({ kind: "orla-here" as const }),
  fc.constant({ kind: "charm-to-wren" as const }),
  fc.constant({ kind: "npc-roll" as const }),
  fc.constant({ kind: "npc-mod" as const }),
  fc.constant({ kind: "far-walk" as const }),
  fc.constant({ kind: "scar-away" as const }),
  fc.constant({ kind: "scar-here" as const }),
  { weight: 2, arbitrary: fc.constant({ kind: "amulet" as const }) },
  fc.constant({ kind: "amulet-condition" as const }),
  fc.constant({ kind: "amulet-set" as const }),
  fc.constant({ kind: "ember" as const }),
  fc.constant({ kind: "npc-check" as const }),
  fc.constant({ kind: "npc-tell" as const }),
  fc.constant({ kind: "npc-leave" as const }),
  fc.constant({ kind: "npc-give" as const }),
  fc.constant({ kind: "far-move" as const }),
  fc.constant({ kind: "walk-or-wait" as const }),
  // walking in and out, the more often for fights both twins have (m10-fixes-9 P3-6)
  { weight: 2, arbitrary: fc.constant({ kind: "wren-in" as const }) },
  { weight: 2, arbitrary: fc.constant({ kind: "wren-back" as const }) },
  fc.constant({ kind: "npc-roll-label" as const }),
  fc.constant({ kind: "npc-table" as const }),
  fc.constant({ kind: "rounds-place" as const }),
  fc.constant({ kind: "rounds-thing" as const }),
  // m10-fixes-11 P2-1 and P3-1: forced rolls about a party character, whose reasons are the GM's,
  // and Bram leaving the far fight both twins have and joining it again behind Orla
  fc.constant({ kind: "forced-roll" as const }),
  fc.constant({ kind: "forced-check" as const }),
  fc.constant({ kind: "bram-behind" as const }),
  // m10-fixes-12 P2-1: forced rolls whose targets differ between the twins where no player view
  // can tell them apart: two people the party never met, or two hidden ones shown alike
  fc.constant({ kind: "forced-far" as const }),
  fc.constant({ kind: "forced-hooded" as const }),
  // m10-fixes-13 P1-1 and P2-1: a forced roll or check about the far veiled woman (a hidden name)
  // or Ansel (never met), a far one of them at Tamsin, and the party learning her name
  fc.constant({ kind: "forced-veiled" as const }),
  fc.constant({ kind: "forced-far-check" as const }),
  fc.constant({ kind: "far-roller" as const }),
  fc.constant({ kind: "learn-veiled" as const }),
  // m10b-fixes-1 P2-1 (r22, r6, r13): events in front of the party with someone far at their
  // other end, beside whom Pell stands in the first twin alone; the ring's far giver differs
  fc.constant({ kind: "ring-to-hollis" as const }),
  fc.constant({ kind: "cup-to-far" as const }),
  fc.constant({ kind: "far-fight-start" as const }),
  // and P2-2 (r15, r20): consequences that fire at the tor, where Pell stands in the first twin
  // alone, and at the inn, on the next steps that run the clock
  fc.constant({ kind: "tor-bell" as const }),
  fc.constant({ kind: "inn-bell" as const }),
  // M13 fixes 1 P2-A: Tamsin's spoon forced into Ansel's bag at the tor
  fc.constant({ kind: "spoon-into-far" as const }),
  // M17: speech in the hill tongue, which no party member speaks, whose words differ between the
  // twins: a record they witness, and Hollis telling Wren what he believes of the Brass Key
  fc.constant({ kind: "foreign-speech" as const }),
  fc.constant({ kind: "foreign-tell" as const }),
);
/**
 * Unseen-detail steps that are the same command in both twins and whose replies must read alike:
 * a duration in rounds on Wren's place and on her lamp (m10-fixes-9 P2-3).
 */
const SAME_REPLY = new Set<string>([
  "spoon-into-far",
  "rounds-place",
  "rounds-thing",
  "learn-veiled",
  "cup-to-far",
  "far-fight-start",
  "tor-bell",
  "inn-bell",
  "foreign-speech",
  "foreign-tell",
]);
/**
 * Steps only the pinned plays take: Bram, in the far fight, takes a condition lasting rounds, and
 * leaves the fight (m10-fixes-9 decision 1). Random plays could start them in one twin alone.
 */
type PinnedUnseen = {
  readonly kind: // the veiled woman comes to the inn, Hollis rolls about her there, and she goes back
    | "veiled-here"
    | "veiled-roll"
    | "veiled-away"
    | "bram-dazed"
    | "bram-leaves"
    | "far-turn"
    | "wren-joins"
    | "wren-leaves"
    | "orsk-joins";
};
type UnseenStep =
  | (typeof unseenStep extends fc.Arbitrary<infer U> ? U : never)
  | PinnedUnseen;
/** Events only the second twin has, none of which a party member perceives. */
const unseenEvent = fc.constantFrom(
  "charm-glow",
  "ember-hand",
  "amulet-hand",
  "amulet-glow",
  "far-check",
  "far-move",
  "far-counter",
  "far-condition",
  "far-set",
  "far-tell",
  "vale",
  "npc-mark",
  // M17: who follows the hill tongue is the GM's secret (review m17 P1-1, P1-2)
  "npc-tongue",
);
type UnseenEvent = typeof unseenEvent extends fc.Arbitrary<infer U> ? U : never;
/**
 * The GM's note on an event about people outside the party, unlike in the twins: the first's is
 * one per kind, the second's drawn per occurrence (`v`), so two notes may match in one twin and
 * differ in the other (review m10-fixes-7 P2-1).
 */
const why = (t: Twin, what: string, v = 0) =>
  t === "a"
    ? `the cult's ${what} at midnight`
    : v === 0
      ? `a smuggler's ${what} at dawn`
      : `a pilgrim's ${what} at noon`;

/** The things whose unseen details a play varies, until one of them reaches the party. */
const VARIED: Partial<Record<UnseenStep["kind"] | UnseenEvent, string>> = {
  amulet: "amulet",
  "amulet-condition": "amulet",
  "amulet-set": "amulet",
  "npc-give": "amulet",
  "amulet-hand": "amulet",
  "amulet-glow": "amulet",
  "charm-glow": "charm",
};
/** Whether a party character holds the thing now: its details are then the party's to see. */
const withParty = (dir: string, id: string) => {
  const at = /\nat: ([a-z0-9_-]+)\n/.exec(
    readFileSync(join(dir, "things", `${id}.md`), "utf8"),
  )?.[1];
  return at === "wren" || at === "tamsin";
};
const stillUnseen = (dir: string, kind: UnseenStep["kind"] | UnseenEvent) => {
  const id = VARIED[kind];
  return id === undefined || !withParty(dir, id);
};

const unseenArgs = (
  s: UnseenStep,
  t: Twin,
  v = 0,
  where: (id: string) => string | null = () => null,
): string[] => {
  const at = UNSEEN_PLACES[t];
  switch (s.kind) {
    case "bram-dazed":
      return ["condition", "bram", "add", "dazed", "--for", "2r"];
    case "bram-leaves":
      return ["fight", "leave", "bram"];
    // Wren, walked in, joins the fight both twins have and leaves it (m10-fixes-10 P2-1)
    case "wren-joins":
      return ["fight", "join", "wren"];
    case "wren-leaves":
      return ["fight", "leave", "wren"];
    // the turn Bram had passes on in both twins, so each is Orla's
    case "far-turn":
      return ["fight", "turn"];
    // the first twin passes the time that Ula's walk between the weirs takes the second (P1-1)
    case "walk-or-wait":
      return t === "a"
        ? ["time", "advance", "10m"]
        : ["move", "ula", "--to", where("ula") === "weir" ? "hweir" : "weir"];
    // a duration in rounds on the place Wren stands at, and on the lamp she carries
    case "rounds-place":
      return [
        "condition",
        where("wren") ?? "lantern-inn",
        "add",
        "smoky",
        "--for",
        "1r",
      ];
    case "rounds-thing":
      return ["condition", "lamp", "add", "flickering", "--for", "1r"];
    // Hollis's forced roll about far-off or nearby party characters: the reason is the GM's
    case "forced-roll":
      return [
        "roll",
        "1d6",
        "--who",
        "hollis",
        "--target",
        "wren",
        "--force",
        "--reason",
        why(t, "scrying", v),
      ];
    // Hollis's forced roll about Ivo, whom the party never meets, or in the second twin's other
    // notes Ula, whom it never meets either: neither is named to it
    case "forced-far":
      return [
        "roll",
        "1d6",
        "--who",
        "hollis",
        "--target",
        t === "b" && v === 1 ? "ula" : "ivo",
        "--force",
        "--reason",
        why(t, "hex", v),
      ];
    // and about the hooded pilgrim, or the hooded monk shown as she is, both beside the party
    case "forced-hooded":
      return [
        "roll",
        "1d6",
        "--who",
        "hollis",
        "--target",
        t === "b" && v === 1 ? "monk" : "hooded-pilgrim",
        "--force",
        "--reason",
        why(t, "omen", v),
      ];
    case "forced-check":
      return [
        "roll",
        "--check",
        "jab",
        "--who",
        "hollis",
        "--target",
        "tamsin",
        "--force",
        "--reason",
        why(t, "curse", v),
      ];
    // Hollis's forced roll, or check with effects, about the veiled woman, far at the tor, or in
    // the second twin's first notes Ansel there, whom the party never meets: no line names either
    case "forced-veiled":
      return [
        "roll",
        "1d6",
        "--who",
        "hollis",
        "--target",
        t === "b" && v === 0 ? "ansel" : "veiled",
        "--force",
        "--reason",
        why(t, "veil", v),
      ];
    case "forced-far-check":
      return [
        "roll",
        "--check",
        "jab",
        "--who",
        "hollis",
        "--target",
        t === "b" && v === 0 ? "ansel" : "veiled",
        "--force",
        "--reason",
        why(t, "hex", v),
      ];
    // one of them, far at the tor, casts at Tamsin: the party reads someone
    case "far-roller":
      return [
        "roll",
        "--check",
        "jab",
        "--who",
        t === "b" && v === 0 ? "veiled" : "ansel",
        "--target",
        "tamsin",
        "--force",
        "--reason",
        why(t, "curse", v),
      ];
    // the ring Ansel (first twin) or Pell (second) carries, both far, forced into Hollis's hands
    case "ring-to-hollis":
      return [
        "give",
        "ring",
        "--to",
        "hollis",
        "--force",
        "--reason",
        why(t, "ring", v),
      ];
    // Tamsin's spoon, forced into Ansel's bag at the tor, which each twin names otherwise
    case "spoon-into-far":
      return [
        "give",
        "spoon",
        "--into",
        "ansel-bag",
        "--force",
        "--reason",
        "a raven carries it",
      ];
    // Tamsin's cup, forced to Ansel at the tor
    case "cup-to-far":
      return [
        "give",
        "cup",
        "--to",
        "ansel",
        "--force",
        "--reason",
        "a raven carries it",
      ];
    // a fight between Tamsin and Ansel, far at the tor, by the GM's fiat; Ansel then leaves it
    case "far-fight-start":
      return [
        "fight",
        "start",
        "tamsin",
        "ansel",
        "--order",
        "tamsin,ansel",
        "--force",
        "--reason",
        "arrows from afar",
      ];
    case "tor-bell":
      return [
        "time",
        "schedule",
        "The tor bell rings",
        "--in",
        "1m",
        "--at",
        "tor",
      ];
    case "inn-bell":
      return ["time", "schedule", "The inn bell rings", "--in", "1m"];
    case "learn-veiled":
      return [
        "learn",
        "wren",
        "The veiled woman is Sister Maud.",
        "--name",
        "veiled",
      ];
    case "veiled-here":
      return [
        "move",
        "veiled",
        "--to",
        "lantern-inn",
        "--force",
        "--reason",
        "a visit",
      ];
    case "veiled-roll":
      return [
        "roll",
        "1d6",
        "--who",
        "hollis",
        "--target",
        "veiled",
        "--reason",
        "does he know her",
      ];
    case "veiled-away":
      return [
        "move",
        "veiled",
        "--to",
        "tor",
        "--force",
        "--reason",
        "she goes home",
      ];
    // after `fight leave bram` (unseenPlay): Bram joins the far fight again, behind the last
    // one in it (behind)
    case "bram-behind":
      return ["fight", "join", "bram", "--after", "orla"];
    // Orsk joins the far fight both twins have from wherever he is, by the GM's fiat
    case "orsk-joins":
      return [
        "fight",
        "join",
        "scar",
        "--force",
        "--reason",
        why(t, "oath", v),
      ];
    // Wren walks in where the far fight is, and back (P2-2)
    case "wren-in":
      return [
        "move",
        "wren",
        "--to",
        "moor",
        "--force",
        "--reason",
        "walks in",
      ];
    case "wren-back":
      return [
        "move",
        "wren",
        "--to",
        "lantern-inn",
        "--force",
        "--reason",
        "walks back",
      ];
    // a separate roll the party sees as one, and an NPC's table roll in front of them (P3-1, P3-2)
    case "npc-roll-label":
      return [
        "roll",
        "1d6",
        "--who",
        "hollis",
        "--label",
        v === 0 ? "first blow" : "second blow",
        "--reason",
        why(t, "threat", v),
      ];
    case "npc-table":
      return [
        "table",
        "roll",
        "omens",
        "--who",
        "hollis",
        "--reason",
        why(t, "omen", v),
      ];
    case "amulet-to-wren":
      return ["give", "amulet", "--to", "wren"];
    case "orla-here":
      return ["travel", "orla", "--to", "lantern-inn"];
    case "charm-to-wren":
      return ["give", "charm", "--to", "wren"];
    // an NPC's plain roll, and a modifier's reason, in front of the party (P2-2, P3-2)
    case "npc-roll":
      return [
        "roll",
        "1d6",
        "--who",
        "hollis",
        "--reason",
        why(t, "threat", v),
      ];
    case "npc-mod":
      return [
        "roll",
        "--check",
        "shove",
        "--who",
        "hollis",
        "--mod=+1",
        "--mod-reason",
        why(t, "blessing", v),
        "--reason",
        why(t, "grudge", v),
      ];
    // Ivo walks to one far place or another, as far: the clock runs alike (P3-3)
    case "far-walk":
      return ["travel", "ivo", "--to", t === "a" ? "sanctum" : "barrow"];
    case "scar-travel":
      return ["travel", "scar", "--to", "lantern-inn"];
    case "scar-away":
      return [
        "move",
        "scar",
        "--to",
        at.away,
        "--force",
        "--reason",
        why(t, "summons", v),
      ];
    case "scar-here":
      return [
        "move",
        "scar",
        "--to",
        "lantern-inn",
        "--force",
        "--reason",
        why(t, "errand", v),
      ];
    case "amulet":
      return [
        "counter",
        "amulet",
        "charges",
        t === "a" ? "-1" : "=0",
        "--reason",
        why(t, "call", v),
      ];
    case "amulet-condition":
      return [
        "condition",
        "amulet",
        "add",
        ...(t === "a"
          ? ["glowing", "--for", "30m"]
          : ["humming", "--for", "10m"]),
      ];
    case "amulet-set":
      return [
        "set",
        "amulet",
        t === "a" ? "glow=dim" : "glow=bright",
        "--reason",
        why(t, "charm", v),
      ];
    case "ember":
      return [
        "counter",
        "ember",
        "heat",
        t === "a" ? "-1" : "+3",
        "--reason",
        why(t, "fire", v),
      ];
    case "npc-check":
      return [
        "roll",
        "--check",
        "jab",
        "--who",
        "hollis",
        "--target",
        "hooded-pilgrim",
        "--reason",
        why(t, "grudge", v),
      ];
    case "foreign-speech":
      return [
        "record",
        t === "a" ? "The vault opens at midnight" : "The barge leaves at dawn",
        "--in",
        "hill",
        "--who",
        "wren,tamsin,hollis",
      ];
    case "foreign-tell":
      return ["tell", "hollis", "wren", "--about", "brass-key", "--in", "hill"];
    case "npc-tell":
      return [
        "tell",
        "hollis",
        "hooded-pilgrim",
        "--about",
        "hooded-pilgrim",
        "--reason",
        why(t, "password", v),
      ];
    case "npc-give":
      return [
        "give",
        "amulet",
        "--to",
        "hooded-pilgrim",
        "--reason",
        why(t, "bargain", v),
      ];
    case "npc-leave":
      return ["fight", "leave", "hollis", "--reason", why(t, "signal", v)];
    case "far-move":
      return [
        "move",
        "orla",
        "--to",
        t === "a" ? "fen" : "barrow",
        "--force",
        "--reason",
        why(t, "flight", v),
      ];
  }
};
const UNSEEN_ARGS: Record<UnseenEvent, string[]> = {
  "npc-tongue": ["set", "hooded-pilgrim", "languages=hill, common", "--gm"],
  "charm-glow": ["condition", "charm", "add", "glowing", "--for", "60m"],
  "ember-hand": ["counter", "ember", "heat", "-2", "--reason", why("b", "ash")],
  "amulet-hand": [
    "counter",
    "amulet",
    "charges",
    "+2",
    "--reason",
    why("b", "toll"),
  ],
  "amulet-glow": ["condition", "amulet", "add", "cracked", "--for", "15m"],
  "far-check": [
    "roll",
    "--check",
    "jab",
    "--who",
    "orla",
    "--target",
    "bram",
    "--reason",
    why("b", "feud"),
  ],
  "far-move": [
    "move",
    "bram",
    "--to",
    "sanctum",
    "--force",
    "--reason",
    why("b", "ride"),
  ],
  "far-counter": ["counter", "bram", "hp", "-3", "--reason", why("b", "wound")],
  // Bram never comes to the party; Orla may (orla-here)
  "far-condition": ["condition", "bram", "add", "hexed"],
  "far-set": ["set", "ember", "glow=red", "--reason", why("b", "omen")],
  "far-tell": [
    "tell",
    "orla",
    "bram",
    "--about",
    "ember",
    "--reason",
    why("b", "secret"),
  ],
  vale: [
    "add",
    "place",
    "Hidden Vale",
    "--text",
    "Where the smugglers hide the bell.",
  ],
  "npc-mark": [
    "counter",
    "hollis",
    "mark",
    "-1",
    "--reason",
    why("b", "tally"),
  ],
};

/** The far world: the same in both twins but for where Orsk starts and the amulet's and the stone's counters. */
const unseenSetup = async (r: Run, t: Twin) => {
  const must = (...args: string[]) => r.must("setup", ...args);
  for (const [name, id] of [
    ["Fen Hollow", "fen"],
    ["Moor Gate", "moor"],
    ["Cult Sanctum", "sanctum"],
    ["Ash Barrow", "barrow"],
    ["Black Bog", "bog"],
  ] as const)
    await must("add", "place", name, "--id", id, "--exit", "ford:10");
  await must(
    "add",
    "npc",
    "Orsk",
    "--id",
    "scar",
    "--at",
    UNSEEN_PLACES[t].start,
    "--shown-as",
    "a scarred man",
    "--counter",
    "hp=30",
  );
  for (const [name, id] of [
    ["Orla", "orla"],
    ["Bram", "bram"],
  ] as const)
    await must(
      "add",
      "npc",
      name,
      "--id",
      id,
      "--at",
      "moor",
      "--counter",
      "hp=30",
      "--counter",
      "pow=20",
    );
  await must(
    "add",
    "thing",
    "Cult Amulet",
    "--id",
    "amulet",
    "--at",
    "hollis",
    "--counter",
    `charges=${t === "a" ? 3 : 7}`,
  );
  await must(
    "add",
    "thing",
    "Ember Stone",
    "--id",
    "ember",
    "--at",
    "fen",
    "--counter",
    `heat=${t === "a" ? 2 : 9}`,
  );
  await must("set", "orla", "pow=20", "--gm");
  // Wren's lamp: a thing that takes part in a fight she is in, or one held where she stands
  await must("add", "thing", "Tin Lamp", "--id", "lamp", "--at", "wren");
  // the charm Orla carries, and Ivo, who walks between two far places as far from his own
  await must("add", "thing", "Bone Charm", "--id", "charm", "--at", "orla");
  await must(
    "add",
    "place",
    "Mire Cross",
    "--id",
    "mire",
    "--exit",
    "sanctum:10",
    "--exit",
    "barrow:10",
  );
  await must("add", "npc", "Ivo", "--id", "ivo", "--at", "mire");
  // Ula walks between two weirs, as far from the party, while the first twin waits as long
  await must("add", "place", "High Weir", "--id", "hweir", "--exit", "weir:10");
  await must("add", "place", "Low Weir", "--id", "weir", "--exit", "hweir:10");
  await must("add", "npc", "Ula", "--id", "ula", "--at", "weir");
  // at a far tor, Sister Maud, shown as a veiled woman, and Ansel, neither ever met
  await must("add", "place", "Grey Tor", "--id", "tor", "--exit", "ford:10");
  for (const [name, id, shown] of [
    ["Sister Maud", "veiled", "a veiled woman"],
    ["Ansel", "ansel", null],
  ] as const)
    await must(
      "add",
      "npc",
      name,
      "--id",
      id,
      "--at",
      "tor",
      ...(shown === null ? [] : ["--shown-as", shown]),
      "--counter",
      "hp=30",
      "--counter",
      "pow=20",
    );
  // Pell, never met, stands at the tor in the first twin and at the mire in the second; the ring
  // is Ansel's in the first and Pell's in the second; Tamsin carries a cup (m10b-fixes-1)
  await must(
    "add",
    "npc",
    "Pell",
    "--id",
    "pell",
    "--at",
    t === "a" ? "tor" : "mire",
  );
  await must(
    "add",
    "thing",
    "Silver Ring",
    "--id",
    "ring",
    "--at",
    t === "a" ? "ansel" : "pell",
  );
  await must("add", "thing", "Copper Cup", "--id", "cup", "--at", "tamsin");
  // M13 fixes 1 P2-A: Ansel's bag at the tor, named otherwise in each twin, and Tamsin's spoon,
  // which a far forced give puts into it: its reply must name no container the party never saw
  await must(
    "add",
    "thing",
    t === "a" ? "Quillsack" : "Saddlebag",
    "--id",
    "ansel-bag",
    "--at",
    "ansel",
    "--capacity",
    "3",
  );
  await must("add", "thing", "Tin Spoon", "--id", "spoon", "--at", "tamsin");
  // a second hidden NPC at the inn, shown as the pilgrim is
  await must(
    "add",
    "npc",
    "Brother Cael",
    "--id",
    "monk",
    "--at",
    "lantern-inn",
    "--shown-as",
    "a hooded pilgrim",
  );
  await must(
    "table",
    "add",
    "omens",
    "--name",
    "Omens",
    "--entry",
    "a crow on the sill",
    "--entry",
    "a cold draught",
    "--entry",
    "the bell's echo",
  );
  await must(
    "rules",
    "add",
    "shove",
    "--roll",
    "1d6+POW",
    "--band",
    "21+:hit",
    "--band=-20:miss",
    "--modifiers=-2..+2",
  );
  await must("rules", "approve", "shove");
  await must(
    "learn",
    "hollis",
    "The pilgrim's errand is in the north.",
    "--believes",
    "hooded-pilgrim:errand=north",
  );
  // M17: Hollis speaks the hill tongue, and believes something of the Brass Key the twins differ in
  await must("set", "hollis", "languages=hill, common", "--gm");
  await must(
    "learn",
    "hollis",
    t === "a"
      ? "The Brass Key opens the vault at midnight."
      : "The Brass Key opens the barge gate at dawn.",
  );
  await must(
    "learn",
    "orla",
    "The stone is warm.",
    "--believes",
    "ember:warmth=warm",
  );
  // M14: a far well both twins have, which the second alone makes secret; and, beside the party,
  // the second's secret nook by the square with a way into it, and a hidden way from the inn to
  // the far tor
  await must(
    "add",
    "place",
    "Sunken Well",
    "--id",
    "sunkwell",
    "--exit",
    "ford:30",
  );
  if (t === "b") {
    await must("hide", "sunkwell");
    await must(
      "add",
      "place",
      "Smugglers Nook",
      "--id",
      "nook",
      "--gm",
      "--exit",
      "square:3",
    );
    await must("exit", "square", "nook", "--minutes", "3");
    // review m14 P1-1: a way into the secret nook removed, with the way back, and made again
    await must("exit", "square", "nook", "--remove", "--both");
    await must("exit", "square", "nook", "--minutes", "3", "--both");
    await must("exit", "lantern-inn", "tor", "--minutes", "9", "--gm");
  }
};

/**
 * A far fight after a step, between Orla and Bram at the moor, or none: started in the second twin
 * alone, or in `both`; the second twin alone then runs `rounds` new rounds while no party member
 * sees it (the first passing the same minutes), and, alone in it, one more `turn`; a fight a party
 * member sees takes a turn in both. `keep`: it runs on into the next steps.
 */
type FarFight = null | {
  readonly both: boolean;
  readonly rounds: number;
  readonly turn: boolean;
  readonly keep: boolean;
};
type Mixed = (
  | {
      readonly step: Step;
      readonly unseen?: undefined;
      readonly hidden: UnseenEvent[];
    }
  | {
      readonly step?: undefined;
      readonly unseen: UnseenStep;
      readonly hidden: UnseenEvent[];
    }
) & {
  /** Which of the second twin's notes an unseen step's reasons take. */
  readonly v?: number;
  readonly fight?: FarFight;
};

/** The views this property compares: the first's, and searches for its own words. */
const UNSEEN_VIEWS = (ids: Ids): string[][] => [
  ...VIEWS(ids),
  ...[
    "fen",
    "moor",
    "sanctum",
    "barrow",
    "bog",
    "mire",
    "glowing",
    "humming",
    "cracked",
    "midnight",
    "dawn",
    "noon",
    "orla",
    "charm",
    "blessing",
    "weir",
    "ula",
    "blow",
    "omen",
    "round",
    "maud",
    "veiled",
    "ansel",
    "someone",
    "pell",
    "ring",
    "bell",
    "vault",
    "barge",
    "nook",
    "sunken",
    "tor",
  ].map((w) => ["search", w]),
];

/** Undo the latest events that are not the play's own (an unseen step's, or the second twin's). */
const unwind = async (r: Run, label: string) => {
  while (/^(u|gm-)/.test(r.stack.at(-1) ?? "")) await r.run(label, ["undo"]);
};

const unseenProperty = () =>
  fc.asyncProperty(
    fc.array(
      fc.record({
        what: fc.oneof(
          { weight: 3, arbitrary: step.map((s) => ({ step: s as Step })) },
          { weight: 2, arbitrary: unseenStep.map((u) => ({ unseen: u })) },
        ),
        hidden: fc.array(unseenEvent, { maxLength: 2 }),
        v: fc.nat({ max: 1 }),
        fight: fc.oneof(
          { weight: 4, arbitrary: fc.constant(null) },
          fc.record({
            both: fc.boolean(),
            rounds: fc.nat({ max: 2 }),
            turn: fc.boolean(),
            keep: fc.boolean(),
          }),
        ),
      }),
      { minLength: 4, maxLength: 12 },
    ),
    async (play) =>
      unseenPlay(
        play.map(({ what, hidden, v, fight }) => ({
          ...what,
          hidden,
          v,
          fight,
        })) as Mixed[],
      ),
  );

/** How many unseen steps ran, and how many of them both twins took, the far fights begun and their unseen rounds. */
const unseenTally = {
  tried: 0,
  took: 0,
  fights: 0,
  rounds: 0,
  walkIns: 0,
  replies: 0,
};
const stateOf = (dir: string) =>
  JSON.parse(readFileSync(join(dir, ".bardo/state.json"), "utf8")) as {
    clock?: number;
    fight?: { order: { id: string; left: unknown }[] };
  };
/** Whether the far fight (Orla's and Bram's) runs in a twin. */
const farIn = (dir: string) =>
  stateOf(dir).fight?.order.some((c) => c.id === "orla") === true;
/** Whether Bram is still in the far fight in a twin. */
const bramIn = (dir: string) =>
  stateOf(dir).fight?.order.find((c) => c.id === "bram")?.left === null;
/** Bram joining the far fight again behind the last one still in it but him. */
const behind = (dir: string) => [
  "fight",
  "join",
  "bram",
  "--after",
  stateOf(dir)
    .fight?.order.filter((c) => c.id !== "bram" && c.left === null)
    .at(-1)?.id ?? "orla",
];
/** Where someone stands, by their file. */
const whereIn = (dir: string, id: string) =>
  /\nat: ([a-z0-9_-]+)\n/.exec(
    readFileSync(
      join(
        dir,
        id === "wren" || id === "tamsin" ? "characters" : "npcs",
        `${id}.md`,
      ),
      "utf8",
    ),
  )?.[1] ?? null;
/** Whether a party member stands where Orla or Bram does: the far fight is then seen. */
const farSeen = (dir: string) => {
  const party = ["wren", "tamsin"].map((id) => whereIn(dir, id));
  return ["orla", "bram"].some((id) => party.includes(whereIn(dir, id)));
};
/** The second twin's insertions about Orla and Bram, which are unseen only while no party member stands with them. */
const FAR_PAIR = new Set<UnseenEvent>([
  "far-check",
  "far-move",
  "far-counter",
  "far-condition",
  "far-tell",
]);
const FAR_START = ["fight", "start", "orla", "bram", "--order", "bram,orla"];

const unseenPlay = async (play: readonly Mixed[]) => {
  const a = new Run();
  const b = new Run();
  try {
    for (const [r, t] of [
      [a, "a"],
      [b, "b"],
    ] as const) {
      await setup(r.seed(7), false, t === "b");
      await unseenSetup(r, t);
      // one weather everywhere, so the twins' far routes stay of one length with the seed's
      // market and weather in play (review m13 fixes 1 P3-5)
      await r.must("setup", "weather", "set", "clear", "--for", "31d");
    }
    expect(b.ids, "the twins' setups gave the same ids").toEqual(a.ids);
    let keep = false;
    // the second twin's own changes to Orla and Bram stay at the moor: once one is made, a walk
    // in there would show the party a difference that is no longer unseen
    let moorChanged = false;
    for (const [i, m] of play.entries()) {
      // a far fight runs on into this step when the last one kept it, unless the step acts on a
      // fight, undoes, or would show the second twin's alone to the party
      if (farIn(b.dir)) {
        const alone = !farIn(a.dir);
        const meets =
          m.step?.kind === "fight" ||
          m.step?.kind === "undo" ||
          (alone &&
            (m.unseen?.kind === "wren-in" || m.unseen?.kind === "orla-here"));
        if (!keep || meets) {
          await b.run(`gm-${i}-end`, ["fight", "end"]);
          if (!alone) await a.run(`gm-${i}-end`, ["fight", "end"]);
        }
      }
      for (const [k, h] of m.hidden.entries()) {
        if (!stillUnseen(b.dir, h)) continue;
        // what Orla and Bram do far off is seen once Wren has walked in on them
        if (FAR_PAIR.has(h) && (farSeen(a.dir) || farSeen(b.dir))) continue;
        if (
          (await b.seed(9_000 + k).run(`gm-${i}-${k}`, UNSEEN_ARGS[h])).code ===
          0
        ) {
          tally.hidden++;
          if (FAR_PAIR.has(h)) moorChanged = true;
        }
      }
      const label = `p${i}`;
      if (m.step?.kind === "undo") {
        for (const r of [a, b]) await unwind(r, `un-${i}`);
        if (a.stack.at(-1)?.startsWith("p") !== true) continue;
      }
      const json = i % 2 === 0 ? ["--json"] : [];
      if (m.step) {
        const args = [...argsOf(m.step, a.ids), ...json];
        const ra = await a.seed(100 + i).run(label, args);
        const rb = await b.seed(100 + i).run(label, args);
        const what = `step ${i}: ${args.join(" ")}`;
        expect(rb.code, what).toBe(ra.code);
        expect(b.norm(rb.stdout + rb.stderr), what).toBe(
          a.norm(ra.stdout + ra.stderr),
        );
      } else if (
        stillUnseen(a.dir, m.unseen.kind) &&
        !(m.unseen.kind === "wren-in" && moorChanged) &&
        // Bram rejoins only a far fight both twins have, and only from in it
        !(
          m.unseen.kind === "bram-behind" &&
          !(farIn(a.dir) && farIn(b.dir) && bramIn(a.dir) && bramIn(b.dir))
        ) &&
        // a fight with Ansel begins only where none runs in either twin
        !(
          m.unseen.kind === "far-fight-start" &&
          (stateOf(a.dir).fight !== undefined ||
            stateOf(b.dir).fight !== undefined)
        )
      ) {
        const codes: number[] = [];
        const replies: string[] = [];
        const commands: string[] = [];
        for (const [r, t] of [
          [a, "a"],
          [b, "b"],
        ] as const) {
          if (m.unseen.kind === "bram-behind")
            await r.must(`u${i}`, "fight", "leave", "bram");
          r.seed(100 + i);
          const args = [
            ...(m.unseen.kind === "bram-behind"
              ? behind(r.dir)
              : unseenArgs(m.unseen, t, m.v, (id) => whereIn(r.dir, id))),
            ...json,
          ];
          const ran = await r.run(`u${i}`, args);
          codes.push(ran.code);
          replies.push(r.norm(ran.stdout + ran.stderr));
          commands.push(commandOf(args));
        }
        tally.story++;
        const what = `step ${i}: ${m.unseen.kind}`;
        if (SAME_REPLY.has(m.unseen.kind)) {
          expect(codes[1], what).toBe(codes[0]);
          expect(replies[1], what).toBe(replies[0]);
        } else unseenTally.tried++;
        // Ansel leaves the fight he was forced into, Pell still at the tor in the first twin
        // alone, and the fight ends: both replies read alike too
        if (m.unseen.kind === "far-fight-start" && codes.every((c) => c === 0))
          for (const end of [
            ["fight", "leave", "ansel", ...json],
            ["fight", "end", ...json],
          ]) {
            const [ra, rb] = [
              await a.run(`u${i}`, end),
              await b.run(`u${i}`, end),
            ];
            expect(rb.code, `${what}: ${end.join(" ")}`).toBe(ra.code);
            expect(
              b.norm(rb.stdout + rb.stderr),
              `${what}: ${end.join(" ")}`,
            ).toBe(a.norm(ra.stdout + ra.stderr));
          }
        // a reply is a player view (docs/perception.md, "Replies"): a step both twins took with
        // the same command reads alike in both, though what the GM typed differs in what no party
        // member perceives (a step that is another command in each, a walk against a wait, is
        // another reply to what the GM typed)
        if (codes.every((c) => c === 0) && commands[0] === commands[1]) {
          expect(replies[1], `${what} (reply)`).toBe(replies[0]);
          unseenTally.replies++;
        }
        if (SAME_REPLY.has(m.unseen.kind)) {
          // a refusal there is the rule, not a step the twins failed to take
        } else if (codes.every((c) => c === 0)) unseenTally.took++;
        // a step one twin alone took has changed Orla or Bram there
        else if (
          codes.some((c) => c === 0) &&
          (m.unseen.kind.startsWith("bram-") || m.unseen.kind === "far-turn")
        )
          moorChanged = true;
        if (m.unseen.kind === "wren-in" && farIn(a.dir) && farIn(b.dir))
          unseenTally.walkIns++;
      }
      // a fight far off while the views are compared (P1-2): the second twin's alone, or both
      // twins', with rounds no party member sees in the second alone (P1-1, P2-2)
      if (m.fight) {
        const f = m.fight;
        if (!farIn(b.dir)) {
          // a fight a party member would see is one the first twin has too
          const both = f.both || farSeen(b.dir);
          const fb = await b.seed(9_500).run(`gm-${i}-fight`, FAR_START);
          if (fb.code === 0) {
            unseenTally.fights++;
            if (both) {
              const fa = await a.seed(9_500).run(`gm-${i}-fight`, FAR_START);
              expect(fa.code, `step ${i}: the far fight in both`).toBe(0);
            }
          }
        }
        if (farIn(b.dir)) {
          const alone = !farIn(a.dir);
          if (!farSeen(b.dir)) {
            // each turn that begins a round runs the clock in the second twin; the first passes
            // the same time under the same name
            const turns = f.rounds * 2 + (alone && f.turn ? 1 : 0);
            for (let k = 0; k < turns; k++) {
              const name = `gm-${i}-t${k}`;
              const before = stateOf(b.dir).clock ?? 0;
              await b.run(name, ["fight", "turn"]);
              const spent = (stateOf(b.dir).clock ?? 0) - before;
              if (spent > 0) {
                unseenTally.rounds++;
                await a.run(name, ["time", "advance", `${spent}m`]);
              }
            }
          } else if (!alone)
            for (const r of [a, b])
              await r.run(`gm-${i}-seen`, ["fight", "turn"]);
        }
        keep = f.keep;
      }
      const what = `step ${i}: ${m.step ? argsOf(m.step, a.ids).join(" ") : m.unseen.kind}${farIn(b.dir) ? " (a far fight runs)" : ""}`;
      const [sa, sb] = [a.sightLogs(), b.sightLogs()];
      for (const [j, v] of sa.entries()) expect(sb[j], what).toBe(v);
      const [va, vb] = sights.views
        ? [
            await a.views(UNSEEN_VIEWS(a.ids)),
            await b.views(UNSEEN_VIEWS(b.ids)),
          ]
        : [[], []];
      for (const [j, v] of va.entries()) expect(vb[j], what).toBe(v);
    }
  } finally {
    cleanup(join(a.dir, ".."));
    cleanup(join(b.dir, ".."));
  }
};

const seenStep = (step: Step, ...hidden: UnseenEvent[]): Mixed => ({
  step,
  hidden,
});
const unseen = (kind: UnseenStep["kind"], ...hidden: UnseenEvent[]): Mixed => ({
  unseen: { kind } as UnseenStep,
  hidden,
});
/** The same, with the second twin's other notes (`v`) or a far fight after it. */
const withV = (m: Mixed, v: number): Mixed => ({ ...m, v });
const withFight = (m: Mixed, fight: FarFight): Mixed => ({ ...m, fight });
/** The far fights of m10-fixes-7: its start, or its start and a turn, ended before the next step. */
const START: FarFight = { both: false, rounds: 0, turn: false, keep: false };
const START_TURN: FarFight = { ...START, turn: true };
/** A far fight that runs `rounds` unseen rounds and on into the next steps. */
const running = (rounds: number, both = false): FarFight => ({
  both,
  rounds,
  turn: false,
  keep: true,
});
/** Pinned plays: the review's two repros, and each kind of unseen detail once. */
const UNSEEN_EXAMPLES: [Mixed[]][] = [
  // P1-1: Orsk comes to the inn from a far place by his own road, and leaves for another with the
  // GM's reason; the party's views read that he arrives and leaves, and nothing more
  [
    [
      seenStep({ kind: "session", action: "start" }),
      unseen("scar-travel"),
      unseen("scar-away"),
      unseen("scar-travel"),
      seenStep(TIME),
      unseen("scar-away"),
      seenStep({ kind: "session", action: "end" }),
      seenStep(UNDO),
    ],
  ],
  // P1-2: a counter of the amulet Hollis carries changes in front of the party, with the GM's
  // reason; it shows in no player view, nor do its condition and its fact
  [
    [
      unseen("amulet"),
      unseen("amulet-condition", "amulet-hand"),
      seenStep(JAB),
      unseen("amulet-set", "amulet-glow"),
      seenStep(JAB),
      seenStep(UNDO),
      unseen("amulet"),
    ],
  ],
  // the GM's reason on a check, a telling, a fight leave and a give between NPCs the party
  // watches; the amulet the party saw change hands keeps its counters the GM's
  [
    [
      unseen("npc-check"),
      unseen("npc-tell"),
      seenStep({ kind: "fight", action: "start" }),
      unseen("npc-leave"),
      seenStep({ kind: "fight", action: "end" }),
      unseen("npc-check"),
      unseen("npc-give"),
      unseen("amulet"),
    ],
  ],
  // far things and people: a stone's heat, NPC-on-NPC events at another place, a new place, and
  // an NPC's counter by hand between two identical checks, which parts nothing for the party
  [
    [
      unseen("ember", "far-check", "far-tell"),
      seenStep(JAB, "far-move", "vale"),
      seenStep(JAB, "npc-mark", "far-counter"),
      unseen("far-move", "far-condition", "far-set"),
      seenStep({ kind: "time", span: "40m" }, "ember-hand"),
      seenStep(UNDO),
    ],
  ],
  // found at 40 runs (seed -1402082673): two identical NPC checks far off are a re-roll only
  // the GM's check may name; the party's never saw either roll
  [
    [
      seenStep(cond("tamsin", "add", "cursed"), "far-check", "far-check"),
      unseen("scar-travel"),
    ],
  ],
  // review m10-fixes-7 P1-1, walking in: the amulet in Hollis's pack glows (or hums) for a while;
  // Wren and Tamsin step out and back in, Hollis hands it to Wren, and its time runs out
  [
    [
      unseen("amulet-condition", "amulet-glow"),
      seenStep({ kind: "travel", to: "square" }),
      seenStep({ kind: "travel", to: "lantern-inn" }),
      unseen("amulet-to-wren"),
      seenStep({ kind: "time", span: "40m" }),
      unseen("amulet"),
      seenStep(UNDO),
    ],
  ],
  // P1-1, an arrival: Orla's charm glows far off in the second twin alone; she walks to the inn
  // and hands it to Wren, and its time runs out in Wren's hands
  [
    [
      unseen("orla-here", "charm-glow"),
      unseen("charm-to-wren"),
      seenStep({ kind: "time", span: "15m" }),
      seenStep(TIME),
    ],
  ],
  // P1-2: a fight far off, its start and a turn, in the second twin alone, between steps of play;
  // the party's own fight begins once it has ended
  [
    [
      withFight(seenStep(JAB), START_TURN),
      withFight(seenStep(cond("tamsin", "add", "cursed")), START),
      seenStep({ kind: "fight", action: "start" }),
      withFight(seenStep({ kind: "fight", action: "turn" }), START),
      seenStep({ kind: "fight", action: "end" }),
      withFight(seenStep(UNDO), START),
    ],
  ],
  // P2-1: the GM's notes on two checks between NPCs match in one twin and differ in the other;
  // P2-2: an NPC's plain roll in front of the party, twice, the same way; P3-2: a modifier's reason
  [
    [
      unseen("npc-check"),
      withV(unseen("npc-check"), 1),
      unseen("npc-roll"),
      withV(unseen("npc-roll"), 1),
      unseen("npc-mod"),
      withV(unseen("npc-mod"), 1),
      seenStep(UNDO),
    ],
  ],
  // P3-3: Tamsin is dazed for 10m; Ivo walks to a far place, as far in each twin, out of sight
  [
    [
      seenStep(cond("tamsin", "add", "dazed", "10m")),
      unseen("far-walk"),
      unseen("far-walk"),
    ],
  ],
  // m10-fixes-8 P1-1 and P2-1: the second twin's far fight runs rounds while the first passes
  // their minutes, and runs on into steps of play: a duration in rounds and a check whose effect
  // lasts rounds, on people outside it, refuse alike; Ula's walk against the first twin's wait
  // ends Tamsin's daze in both
  [
    [
      seenStep(cond("tamsin", "add", "dazed", "10m")),
      withFight(seenStep(JAB), running(2)),
      seenStep(cond("wren", "add", "stunned", "1r")),
      withFight(
        seenStep({ kind: "check", rule: "daze1r", target: "hollis" }),
        running(2),
      ),
      unseen("walk-or-wait"),
      unseen("walk-or-wait"),
      seenStep(UNDO),
    ],
  ],
  // m10-fixes-8 P2-2: the far fight in both twins, the second running two unseen rounds; Wren walks
  // in, watches a turn, refuses a duration in rounds, walks back, and the fight ends
  [
    [
      withFight(seenStep(JAB), running(2, true)),
      unseen("wren-in"),
      withFight(seenStep(cond("tamsin", "add", "prone")), running(1, true)),
      seenStep(cond("wren", "add", "stunned", "1r")),
      unseen("wren-back"),
      withFight(seenStep(TIME), running(1, true)),
      seenStep({ kind: "fight", action: "start" }),
    ],
  ],
  // found by pnpm check (seed -974856318): the second twin alone takes Bram from the moor, and Wren
  // must not then walk in there, where the twins differ
  [
    [
      withFight(seenStep({ kind: "far" }), START),
      unseen("amulet", "far-move"),
      unseen("wren-in"),
      unseen("charm-to-wren"),
    ],
  ],
  // m10-fixes-9 decision 1: in a far fight both twins have, Bram takes a daze for two rounds and
  // leaves; the daze ends as he leaves, in both, so the far rounds the second twin alone runs
  // after it end nothing, and Wren, walking in, finds Bram alike
  [
    [
      withFight(seenStep(JAB), running(0, true)),
      unseen("bram-dazed"),
      unseen("bram-leaves"),
      unseen("far-turn"),
      withFight(seenStep(cond("tamsin", "add", "prone")), running(2, true)),
      unseen("wren-in"),
    ],
  ],
  // m10-fixes-8 P3-1 and P3-2: Hollis's labelled blows and his table rolls in front of the party,
  // the second twin's reasons differing where the first's match
  [
    [
      unseen("npc-roll-label"),
      withV(unseen("npc-roll-label"), 1),
      unseen("npc-roll-label"),
      unseen("npc-table"),
      withV(unseen("npc-table"), 1),
      seenStep(UNDO),
    ],
  ],
  // m10-fixes-9 P2-1: the fight in both twins; Wren walks in, watches a turn and walks out; the
  // second twin alone runs a round while she is away; she walks back in, and the party's views
  // count only the turns they were shown; a duration in rounds on the moor and on her lamp, a seen
  // turn that ends them, and the end
  [
    [
      withFight(seenStep(JAB), running(0, true)),
      unseen("wren-in"),
      withFight(seenStep(cond("tamsin", "add", "prone")), running(0, true)),
      unseen("wren-back"),
      withFight(seenStep(cond("tamsin", "add", "prone")), running(1, true)),
      unseen("wren-in"),
      unseen("rounds-place"),
      unseen("rounds-thing"),
      withFight(seenStep(cond("tamsin", "add", "prone")), running(0, true)),
      seenStep({ kind: "fight", action: "end" }),
    ],
  ],
  // m10-fixes-9 P2-2: play 12's first three steps, then an undo, which takes back the turn Wren
  // watched after walking in: the undone line keeps the count it was shown with
  [
    [
      withFight(seenStep(JAB), running(2, true)),
      unseen("wren-in"),
      withFight(seenStep(cond("tamsin", "add", "prone")), running(1, true)),
      seenStep(UNDO),
    ],
  ],
  // m10-fixes-9 P2-3: durations in rounds on the inn and on Wren's lamp in the party's own fight;
  // then, with a fight far off in the second twin alone, refused alike
  [
    [
      seenStep({ kind: "fight", action: "start" }),
      unseen("rounds-place"),
      unseen("rounds-thing"),
      seenStep({ kind: "fight", action: "turn" }),
      seenStep({ kind: "fight", action: "end" }),
      withFight(seenStep(TIME), running(1)),
      unseen("rounds-place"),
      unseen("rounds-thing"),
    ],
  ],
  // m10-fixes-10 P2-1 (k2-away-timers.sh): Wren walks in on the fight both twins have, and her
  // lamp flickers for a round there; she walks back, which ends it, and the second twin alone
  // runs a round while she is away: the far round ends nothing she sees
  [
    [
      withFight(seenStep(JAB), running(0, true)),
      unseen("wren-in"),
      unseen("rounds-thing"),
      unseen("wren-back"),
      withFight(seenStep(cond("tamsin", "add", "prone")), running(1, true)),
      seenStep(TIME),
    ],
  ],
  // m10-fixes-10 P2-1 (k2b-leaver-lamp.sh): Wren walks in, joins that fight, her lamp flickers
  // for a round, and she leaves it, the lamp still at the fight's place; she walks back, and the
  // second twin alone runs a round while she is away
  [
    [
      withFight(seenStep(JAB), running(0, true)),
      unseen("wren-in"),
      unseen("wren-joins"),
      unseen("rounds-thing"),
      unseen("wren-leaves"),
      unseen("wren-back"),
      withFight(seenStep(cond("tamsin", "add", "prone")), running(1, true)),
      seenStep(TIME),
    ],
  ],
  // m10-fixes-11 P2-1 (z5-forced-reroll-key.sh): Hollis's forced rolls and checks about Wren and
  // Tamsin, twice each; the first twin's reasons match, the second's differ, and no player view
  // shows either, so their re-roll marks read alike
  [
    [
      unseen("forced-roll"),
      withV(unseen("forced-roll"), 1),
      unseen("forced-check"),
      withV(unseen("forced-check"), 1),
    ],
  ],
  // m10-fixes-12 P2-1 (r2b-far-target-met.sh, r3b-forced-party-target.sh): Hollis's forced rolls
  // about Wren, then about someone the party never met (the same one in the first twin, two in
  // the second), then about a hidden one beside it (likewise), then Wren again: a known and an
  // unknown target, two unknown ones and two known ones the party reads alike
  [
    [
      unseen("forced-roll"),
      unseen("forced-far"),
      withV(unseen("forced-far"), 1),
      unseen("forced-hooded"),
      withV(unseen("forced-hooded"), 1),
      unseen("forced-roll"),
      seenStep({ kind: "session", action: "end" }),
    ],
  ],
  // m10-fixes-13 P1-1 and P2-1 (r15b, r10, r13, r16): the veiled woman visits the inn, where
  // Hollis rolls about her, and goes back to the tor; forced rolls and checks about her or, in the
  // second twin, about Ansel, whom the party never met; checks by one of them at Tamsin; then the
  // party learns her name, and it all comes again
  [
    [
      seenStep({ kind: "session", action: "start" }),
      unseen("veiled-here"),
      unseen("veiled-roll"),
      unseen("veiled-away"),
      unseen("forced-veiled"),
      unseen("forced-far-check"),
      withV(unseen("forced-far-check"), 1),
      unseen("far-roller"),
      withV(unseen("far-roller"), 1),
      unseen("learn-veiled"),
      unseen("forced-veiled"),
      withV(unseen("forced-far-check"), 1),
      unseen("forced-far-check"),
      unseen("far-roller"),
      seenStep({ kind: "session", action: "end" }),
    ],
  ],
  // m10b-fixes-1 P2-1 (r22, r6, r13): the ring forced from Ansel or Pell, far, into Hollis's
  // hands; Tamsin's cup forced to Ansel, beside whom Pell stands in the first twin alone; a fight
  // forced on Tamsin and Ansel there, which he leaves
  [
    [
      seenStep({ kind: "session", action: "start" }),
      unseen("ring-to-hollis"),
      unseen("cup-to-far"),
      unseen("far-fight-start"),
      seenStep({ kind: "session", action: "end" }),
      seenStep(UNDO),
    ],
  ],
  // M17: speech in the hill tongue, its words differing between the twins, read alike by every
  // player view, before and after an undo and a session's draft
  [
    [
      seenStep({ kind: "session", action: "start" }),
      unseen("foreign-speech", "npc-tongue"),
      unseen("foreign-tell"),
      seenStep(TIME),
      unseen("foreign-tell"),
      seenStep(UNDO),
      unseen("foreign-speech"),
      // review m17 P1-1, P1-2: an NPC hearer follows the hill tongue in the second twin alone,
      // by a --gm set; a telling repeated, and an undo of a telling and of a record
      unseen("foreign-tell", "npc-tongue"),
      unseen("foreign-tell"),
      seenStep(UNDO),
      unseen("foreign-speech", "npc-tongue"),
      seenStep(UNDO),
      seenStep({ kind: "session", action: "end" }),
    ],
  ],
  // m10b-fixes-1 P2-2 (r15, r20): a bell at the tor, where Pell stands in the first twin alone,
  // fires as time passes, as the party travels, and in a round of the party's fight, beside one
  // at the inn
  [
    [
      unseen("tor-bell"),
      seenStep(TIME),
      unseen("tor-bell"),
      unseen("inn-bell"),
      seenStep({ kind: "travel", to: "square" }),
      seenStep({ kind: "travel", to: "lantern-inn" }),
      unseen("tor-bell"),
      seenStep({ kind: "fight", action: "start" }),
      seenStep({ kind: "fight", action: "turn" }),
      seenStep({ kind: "fight", action: "turn" }),
      seenStep({ kind: "fight", action: "end" }),
    ],
  ],
  // m10-fixes-11 P3-1 (z7-round-rejoin.sh): Orsk joins the fight both twins have, Bram, Orla and
  // a scarred man; Wren walks in, joins and leaves it at Bram's turn, and walks back; the turn
  // passes to Orla, the second twin alone runs two whole rounds, and Bram leaves and joins again
  // behind the scarred man, whose turn comes next; Wren walks in again to his turn in the same
  // order in both, which she cannot tell from a fight that ran no round
  [
    [
      withFight(seenStep(JAB), running(0, true)),
      unseen("orsk-joins"),
      unseen("wren-in"),
      unseen("wren-joins"),
      unseen("wren-leaves"),
      unseen("wren-back"),
      unseen("far-turn"),
      withFight(seenStep(cond("tamsin", "add", "prone")), running(3, true)),
      unseen("bram-behind"),
      unseen("far-turn"),
      unseen("wren-in"),
      unseen("far-turn"),
    ],
  ],
];

/**
 * The random plays of each property in all (NONINTERFERENCE_RUNS, default 2), shared among its
 * files. Every part also runs its share of the pinned plays, which alone meet the tallies' guards.
 */
const RUNS = Number(process.env.NONINTERFERENCE_RUNS ?? 2);

/** Which of a property's files this is: part `k` of `n` plays that share of its plays. */
export interface Part {
  readonly k: number;
  readonly n: number;
}
/** Part k of n of a count, or of a list: the n parts make up the whole. */
const share = (total: number, { k, n }: Part) =>
  Math.floor((total * (k + 1)) / n) - Math.floor((total * k) / n);
const slice = <T>(xs: readonly T[], { k, n }: Part) =>
  xs.slice(
    Math.floor((xs.length * k) / n),
    Math.floor((xs.length * (k + 1)) / n),
  );

const unseenExamples = (p: Part) =>
  slice(UNSEEN_EXAMPLES, p).map(([play]) => [
    play.map((m) => ({
      what: m.step ? { step: m.step } : { unseen: m.unseen },
      hidden: m.hidden,
      v: m.v ?? 0,
      fight: m.fight ?? null,
    })),
  ]) as never as [unknown][];

/**
 * One part of a property: its share of the pinned plays (`examples`) and of the random ones, as
 * one test. Each part must compare some sights; what all of a property's parts tallied together
 * is checked once they have all run (tallies.ts).
 */
const playPart = (
  property: TallyName,
  title: string,
  p: Part,
  random: number,
  examples: readonly unknown[],
  run: (numRuns: number) => Promise<void>,
  perPlay: number,
) => {
  const plays = random + examples.length;
  it.skipIf(plays === 0)(
    `${title} (property, part ${p.k + 1} of ${p.n})`,
    async () => {
      tallyFolder();
      tally.hidden = tally.diverged = tally.story = tally.fired = 0;
      sights.read = 0;
      ranKinds.clear();
      unseenTally.tried = unseenTally.took = unseenTally.fights = 0;
      unseenTally.rounds = unseenTally.walkIns = unseenTally.replies = 0;
      // fast-check counts the examples among numRuns: every pinned play runs, then the random ones
      await run(plays);
      expect(sights.read).toBeGreaterThan(0);
      recordTally(property, p, {
        ...tally,
        ...unseenTally,
        sights: sights.read,
        ran: [...ranKinds],
      });
    },
    budget(plays, perPlay),
  );
};

/** No player view tells what a --gm change did; `mixed`: the --gm checks also change a counter only the GM sees. */
export const gmPart = (mixed: boolean, p: Part) =>
  describe("no player view tells what a --gm change did (noninterference)", () => {
    const examples = slice(EXAMPLES, p);
    playPart(
      mixed ? "gm-counter" : "gm-only",
      mixed
        ? "--gm checks that also change a counter only the GM sees"
        : "--gm checks that only add and remove conditions",
      p,
      share(mixed ? Math.ceil(RUNS / 2) : RUNS, p),
      examples,
      (numRuns) => fc.assert(property(mixed), { numRuns, examples }),
      PLAY_MS,
    );
  });

export const unseenPart = (p: Part) =>
  describe("no player view tells what no party member perceived (unseen-detail noninterference)", () => {
    const examples = unseenExamples(p);
    playPart(
      "unseen",
      "twins that differ only in unseen details read alike in every player view",
      p,
      share(RUNS, p),
      examples,
      (numRuns) =>
        fc.assert(unseenProperty(), { numRuns, examples: examples as never }),
      UNSEEN_PLAY_MS,
    );
  });

// ADR 0007: every player view is built from its viewer's sights alone, so twins that give every
// viewer the same sights read alike by construction. The plays above also compare the sights at
// every step; this property plays the same twins (the --gm ones and the unseen-detail ones) and
// compares only the sights, for the party and each character, after every step, so it runs more
// plays in the same time. Each play must compare some sights, so it cannot pass empty.
export const directPart = (twins: "gm" | "unseen", p: Part) =>
  describe("twins give every viewer the same sights (direct noninterference)", () => {
    const gm = slice(EXAMPLES, p);
    const unseen = unseenExamples(p);
    const run = async (numRuns: number) => {
      sights.views = false;
      try {
        if (twins === "gm")
          await fc.assert(property(true), { numRuns, examples: gm });
        else
          await fc.assert(unseenProperty(), {
            numRuns,
            examples: unseen as never,
          });
      } finally {
        sights.views = true;
      }
    };
    playPart(
      twins === "gm" ? "direct-gm" : "direct-unseen",
      `${twins === "gm" ? "--gm twins" : "unseen-detail twins"}: equal sights for every viewer after every step`,
      p,
      share(RUNS, p),
      twins === "gm" ? gm : unseen,
      run,
      PLAY_MS,
    );
  });
