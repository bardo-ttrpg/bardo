// Builds the example campaign examples/the-salt-road with Bardo's own commands, so it can be
// built again after a format change: pnpm gen:example (or node tools/build-example.ts <folder>).
// It needs the built bin (pnpm build). The clock and the dice are fixed for each command
// (tools/example-clock-and-dice.mjs), so every build is the same, byte for byte.
import { execFileSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BIN = join(ROOT, "packages/cli/dist/bardo.mjs");
const PRELOAD = pathToFileURL(join(ROOT, "tools/example-clock-and-dice.mjs"));
const START = Date.parse("2026-11-20T11:00:00Z");

// The seeded world's market town, an id the world seed below makes.
const MARKET = "drosdraedale-0a114e";

const STEPS: readonly (readonly string[])[] = [
  // Session zero
  [
    "setup",
    "answer",
    "game",
    "Simple rules we make up together: roll 2d6 and add a stat; 10 or more goes well, 7 to 9 goes well at a cost, 6 or less goes badly.",
  ],
  [
    "setup",
    "answer",
    "setting",
    "A river valley of toll bridges and salt carts, a generation after a long war. Little magic, and the gods do not answer.",
  ],
  ["setup", "answer", "modules", "world economy factions simulation"],
  ["setup", "answer", "tone", "Warm and wry, with real danger on the road."],
  [
    "setup",
    "answer",
    "limits",
    "No harm to children; torture stays off-screen.",
  ],
  ["limits", "add", "line", "harm to children"],
  ["limits", "add", "veil", "torture"],
  ["limits", "remove", "1"],
  [
    "setup",
    "answer",
    "party",
    "Two carters who share one cart: Oda drives it, Pell keeps the ledger.",
  ],
  [
    "setup",
    "answer",
    "characters",
    "Put 2, 1 and 0 into Grit, Wits and Charm; everyone starts with 8 hit points and five marks.",
  ],
  [
    "setup",
    "answer",
    "danger",
    "Hard but fair: failure costs time, coin or blood, rarely a life.",
  ],
  ["setup", "answer", "dice", "Rolled in the open."],
  [
    "setup",
    "answer",
    "goal",
    "Four or five sessions: one cart of salt across the river before the new toll.",
  ],
  [
    "setup",
    "answer",
    "narration",
    "Second person, present tense, a few sentences at a time.",
  ],
  [
    "setup",
    "answer",
    "opening",
    "Dusk at Greyford Crossing: the cart is empty and the bridge is barred.",
  ],
  // The world, the party and the people they meet
  ["world", "pack", "use", "default"],
  [
    "add",
    "place",
    "Greyford Crossing",
    "--text",
    "A toll bridge over a slow brown river, and a waystation beside it.",
    "--gm-text",
    "The waystation's cellar opens on the river: the Grey Lanterns land goods there by night.",
  ],
  [
    "world",
    "seed",
    "--regions",
    "1",
    "--seed",
    "5a170ad1",
    "--join",
    "greyford-crossing",
  ],
  [
    "add",
    "character",
    "Oda",
    "--at",
    "greyford-crossing",
    "--text",
    "A broad carter with a broken nose and a patient mule.",
    "--fact",
    "grit=2",
    "--fact",
    "wits=0",
    "--fact",
    "charm=1",
    "--counter",
    "hp=8",
  ],
  [
    "add",
    "character",
    "Pell",
    "--at",
    "greyford-crossing",
    "--text",
    "A thin clerk who counts everything twice.",
    "--fact",
    "grit=0",
    "--fact",
    "wits=2",
    "--fact",
    "charm=1",
    "--counter",
    "hp=8",
  ],
  ["counter", "oda", "purse.mark", "=500"],
  ["counter", "pell", "purse.mark", "=500"],
  [
    "add",
    "npc",
    "Brannoc",
    "--at",
    "greyford-crossing",
    "--text",
    "The tollkeeper: bald, broad, never without his tally stick.",
    "--secret",
    "debt=forty marks to the Grey Lanterns",
  ],
  [
    "profile",
    "brannoc",
    "--personality",
    "Patient and sly, kind to beasts",
    "--motive",
    "Keeping the bridge, and his post with it",
    "--goal",
    "Pay off the smugglers before the duke's men find out",
    "--fear",
    "The river in flood",
    "--voice",
    "Slow, with a toll-keeper's sums in every sentence",
  ],
  [
    "add",
    "faction",
    "The Grey Lanterns",
    "--id",
    "grey-lanterns",
    "--text",
    "Smugglers who move goods by night, around the tolls.",
  ],
  [
    "profile",
    "grey-lanterns",
    "--goal",
    "Own the crossing",
    "--resources",
    "3 flat boats, a dozen hands, and coin to lend",
    "--methods",
    "Debts, then favours, then threats",
  ],
  [
    "clock",
    "add",
    "The Lanterns' hold on Greyford",
    "6",
    "--faction",
    "grey-lanterns",
    "--id",
    "lanterns-hold",
  ],
  [
    "rules",
    "add",
    "haggle",
    "--roll",
    "2d6+CHARM",
    "--band",
    "10+:deal",
    "--band",
    "7-9:deal at a cost",
    "--band=-6:no deal",
    "--text",
    "Haggle when a price matters: roll 2d6 and add Charm.",
  ],
  ["rules", "approve", "haggle"],
  [
    "quest",
    "add",
    "The salt road",
    "--kind",
    "main",
    "--goal",
    "Bring a cart of salt from the market at Drosdraedale back across Greyford before the new toll.",
    "--stakes",
    "Without the salt, the valley's winter meat spoils.",
    "--giver",
    "brannoc",
    "--step",
    "Reach the market at Drosdraedale",
    "--step",
    "Buy the salt",
    "--step",
    "Cross back over the bridge",
  ],
  ["setup", "done"],
  // The first session
  ["faction", "join", "grey-lanterns", "brannoc", "--gm"],
  [
    "clock",
    "add",
    "The Lanterns buy the toll",
    "8",
    "--faction",
    "grey-lanterns",
    "--toward",
    "greyford-crossing",
    "--gm",
    "--id",
    "lanterns-toll",
  ],
  [
    "clock",
    "add",
    "Brannoc pays off his debt",
    "6",
    "--npc",
    "brannoc",
    "--gm",
    "--id",
    "brannoc-debt",
  ],
  ["session", "start"],
  [
    "record",
    "Brannoc lifts the bar for the empty cart and warns that the toll doubles at the new moon.",
  ],
  [
    "record",
    "Two flat boats with grey lanterns at their bows tie up under the bridge, and nobody asks them for a toll.",
  ],
  ["clock", "tick", "lanterns-hold"],
  [
    "bond",
    "brannoc",
    "oda",
    "friendly",
    "--note",
    "likes her mule",
    "--reason",
    "Oda brings the mule an apple",
  ],
  ["travel", "oda", "pell", "--to", MARKET],
  ["market"],
  [
    "roll",
    "--check",
    "haggle",
    "--who",
    "pell",
    "--reason",
    "Pell haggles with the salt seller",
  ],
  ["buy", "oda", "salt", "--qty", "4"],
  [
    "record",
    "Pell talks the salt seller round, at a cost: she rides back with them as far as Greyford. She weighs out four sacks and ties them on the cart.",
  ],
  ["quest", "step", "q31", "--done", "1"],
  ["quest", "step", "q31", "--done", "2"],
  [
    "time",
    "advance",
    "3d",
    "--reason",
    "Rain keeps the cart in Drosdraedale while the fords run high",
  ],
  [
    "session",
    "end",
    "--recap",
    "You crossed Greyford with an empty cart, made a friend of the tollkeeper and bought four sacks of salt at Drosdraedale, then sat out three days of rain. The bridge, and its new toll, wait on the way home.",
  ],
];

const run = (dir: string, step: number, args: readonly string[]) => {
  const env: Record<string, string> = { TZ: "UTC" };
  for (const [k, v] of Object.entries(process.env))
    if (v !== undefined && !k.startsWith("BARDO_") && k !== "TZ") env[k] = v;
  env.BARDO_EXAMPLE_NOW = new Date(START + step * 60_000).toISOString();
  env.BARDO_EXAMPLE_DICE = String(1000 + step);
  try {
    return execFileSync(
      process.execPath,
      ["--import", PRELOAD.href, BIN, ...args],
      { cwd: dir, env, encoding: "utf8" },
    );
  } catch (e) {
    const { stdout, stderr } = e as { stdout?: string; stderr?: string };
    throw new Error(
      `bardo ${args.join(" ")} failed:\n${stdout ?? ""}${stderr ?? ""}`,
    );
  }
};

export const buildExample = (target: string) => {
  if (!existsSync(BIN)) throw new Error(`${BIN} is missing: run pnpm build`);
  const dir = resolve(target);
  rmSync(dir, { recursive: true, force: true });
  run(dirname(dir), 0, ["init", dir, "--name", "The Salt Road"]);
  for (const [i, args] of STEPS.entries()) run(dir, i + 1, args);
  const check = run(dir, STEPS.length + 1, ["check"]);
  if (!/^check: 0 error\(s\), 0 warning\(s\)/.test(check))
    throw new Error(`bardo check is not clean:\n${check}`);
  // the entity index is a cache that names the Bardo version that wrote it; the next command rebuilds it
  rmSync(join(dir, ".bardo/index"), { recursive: true, force: true });
};

if (process.argv[1] === fileURLToPath(import.meta.url))
  buildExample(process.argv[2] ?? join(ROOT, "examples/the-salt-road"));
