// Bardo's own starter tables: genre-neutral, written for Bardo, never taken from a rulebook.
// A campaign copies one into tables/ (bardo table add <id> --from starter:<name>) and rolls on
// its copy, so its results never change when Bardo updates these.
import {
  type EncounterConditions,
  NO_CONDITIONS,
} from "../encounters/conditions.ts";
import { serializeTable } from "./table.ts";

interface Starter {
  readonly name: string;
  readonly dice: string;
  readonly text: string;
  readonly entries: readonly string[];
  /** A starter encounter table's conditions. */
  readonly encounter?: EncounterConditions;
}

const ranges = (entries: readonly string[], from = 1) =>
  entries.map((e, i) => `${from + i}: ${e}`);
const d66 = (entries: readonly string[]) =>
  entries.map((e, i) => `${Math.floor(i / 6) + 1}${(i % 6) + 1}: ${e}`);

const STARTERS: Readonly<Record<string, Starter>> = {
  "inspiration-action": {
    name: "Inspiration: action",
    dice: "d66",
    text: "A verb for when the story needs a push: read it with a subject, loosely. The oracle's twist rolls here.",
    entries: d66([
      "abandon",
      "awaken",
      "bargain",
      "betray",
      "bind",
      "break",
      "build",
      "call",
      "chase",
      "conceal",
      "corrupt",
      "cross",
      "defend",
      "deliver",
      "divide",
      "endure",
      "escape",
      "expose",
      "follow",
      "forget",
      "gather",
      "guard",
      "heal",
      "hunt",
      "inherit",
      "lose",
      "mend",
      "mislead",
      "open",
      "promise",
      "release",
      "return",
      "seek",
      "spoil",
      "steal",
      "warn",
    ]),
  },
  "inspiration-subject": {
    name: "Inspiration: subject",
    dice: "d66",
    text: "A thing or idea for the action to touch. The oracle's twist rolls here.",
    entries: d66([
      "an ally",
      "an old debt",
      "a border",
      "a burden",
      "a child",
      "a crowd",
      "a door",
      "a dream",
      "the dead",
      "faith",
      "a feast",
      "a fire",
      "a gift",
      "a grudge",
      "a guide",
      "a home",
      "a journey",
      "a key",
      "the law",
      "a letter",
      "a map",
      "a memory",
      "a mask",
      "a message",
      "money",
      "a name",
      "an oath",
      "power",
      "a rival",
      "a road",
      "a rumour",
      "a secret",
      "a stranger",
      "a tool",
      "a vow",
      "the weather",
    ]),
  },
  "npc-trait": {
    name: "NPC trait",
    dice: "d20",
    text: "One trait that makes a person easy to play and remember.",
    entries: ranges([
      "speaks in a hush, as if overheard",
      "laughs at the wrong moments",
      "keeps careful count of every favour",
      "never sits with their back to a door",
      "hums while working",
      "asks one question too many",
      "is fiercely proud of a small skill",
      "distrusts anyone who is too polite",
      "carries a keepsake they touch when nervous",
      "repeats the last word others say",
      "is generous until crossed",
      "is late, always, with a good excuse",
      "talks to animals more kindly than to people",
      "names every tool they own",
      "is hopeful against all evidence",
      "is blunt to the edge of rudeness",
      "collects gossip and trades it",
      "is homesick for somewhere far away",
      "fears one ordinary thing",
      "owes someone dangerous",
    ]),
  },
  complication: {
    name: "Complication",
    dice: "d20",
    text: "Something that makes the moment harder without ending it.",
    entries: ranges([
      "someone arrives who should not be here",
      "a tool or weapon fails at the worst time",
      "the way ahead is blocked",
      "an ally wants something in return, now",
      "it takes far longer than expected",
      "a noise draws attention",
      "the weather turns",
      "a rumour about the party is already spreading",
      "someone innocent is in the way",
      "a supply runs short",
      "an old enemy is nearby",
      "the price has gone up",
      "a clue points the wrong way",
      "the light fails",
      "someone lies, and is believed",
      "an injury slows someone down",
      "a rival gets there first",
      "the ground gives way",
      "a promise made earlier comes due",
      "two goals now pull in opposite directions",
    ]),
  },
  "place-detail": {
    name: "Place detail",
    dice: "d20",
    text: "One detail that makes a place feel lived in.",
    entries: ranges([
      "a smell of smoke and something cooking",
      "a door that does not quite close",
      "fresh tracks in the dust or mud",
      "a sign or mark nobody has explained",
      "a sound that comes and goes",
      "something recently mended",
      "a draught from somewhere unseen",
      "a stain that someone tried to scrub away",
      "an animal that lives here",
      "a view farther than expected",
      "a place to hide, if needed",
      "a forgotten offering or memorial",
      "a broken thing nobody has thrown out",
      "a crowd, or the signs of one that left",
      "light falling in an odd way",
      "a warning, scratched or painted",
      "a sound of water",
      "something valuable left in plain sight",
      "an unexpected silence",
      "a second way out",
    ]),
  },
  // M13: items for bardo item roll (the items module): <name>; rarity; value in the base
  // currency's smallest coin; durability
  "items-trinkets": {
    name: "Items: trinkets",
    dice: "d8",
    text: "Small finds for a pocket or a pouch, for bardo item roll. Values are in the base currency's smallest coin.",
    entries: ranges([
      "Chipped Clay Whistle; rarity: common; value: 2",
      "Bone Dice; rarity: common; value: {1d6}",
      "Copper Locket; rarity: common; value: {2d6}; durability: 3",
      "Glass Eye; rarity: uncommon; value: 25",
      "Pressed Flower in Wax; rarity: common; value: 1; durability: 1",
      "Tin Compass; rarity: uncommon; value: 40; durability: 4",
      "Silver Thimble; rarity: uncommon; value: {3d10}",
      "Black Feather Quill; rarity: rare; value: 120; durability: 2",
    ]),
  },
  "items-gear": {
    name: "Items: gear",
    dice: "d10",
    text: "Everyday gear that wears out with use, for bardo item roll. Values are in the base currency's smallest coin.",
    entries: ranges([
      "Hemp Rope; rarity: common; value: 8; durability: 6",
      "Hooded Lantern; rarity: common; value: 15; durability: 5",
      "Iron Crowbar; rarity: common; value: 12; durability: 10",
      "Waxed Cloak; rarity: common; value: 20; durability: 8",
      "Short Blade; rarity: common; value: {2d10}; durability: 8",
      "Climbing Spikes; rarity: uncommon; value: 35; durability: 6",
      "Oiled Leather Pack; rarity: uncommon; value: 30; durability: 10",
      "Spyglass; rarity: uncommon; value: 90; durability: 4",
      "Fine Steel Sword; rarity: rare; value: 250; durability: 14",
      "Lamp That Never Smokes; rarity: very rare; value: 600; durability: 20",
    ]),
  },
  "encounter-road": {
    name: "On the way",
    dice: "1d8",
    text: "Who or what the travellers meet on the way, anywhere, at any hour. An entry is a prompt for the GM: narrate it, or let it pass.",
    encounter: NO_CONDITIONS,
    entries: ranges([
      "a lone traveller going the other way, in a hurry",
      "a cart stuck fast, its owner asking for a hand",
      "signs of a camp left in haste, still warm",
      "an animal that will not get off the path",
      "a toll or a checkpoint that was not here before",
      "a stranger who seems to know one of the party",
      "weather turning faster than anyone expected",
      "{1d4+1} figures watching from a distance",
    ]),
  },
  "encounter-night": {
    name: "After dark",
    dice: "1d6",
    text: "What stirs once the light goes. An entry is a prompt for the GM: narrate it, or let it pass.",
    encounter: { ...NO_CONDITIONS, time: ["evening", "night"] },
    entries: ranges([
      "a light moving where no one should be",
      "a sound of footsteps that stop when you stop",
      "something has been at the supplies",
      "a voice calling a name, far off",
      "a sleepless watcher with a warning",
      "nothing at all, and the silence is worse",
    ]),
  },
};

/** The names of the starter tables, in order. */
export const STARTER_NAMES: readonly string[] = Object.keys(STARTERS);

/** The starter encounter tables (bardo encounter add --from starter:<name>). */
export const ENCOUNTER_STARTERS: readonly string[] = STARTER_NAMES.filter(
  (n) => STARTERS[n]?.encounter !== undefined,
);

/** A starter table's file, under `id` (its own name by default), or null for an unknown name. */
export function starterTableText(name: string, id = name): string | null {
  const s = Object.hasOwn(STARTERS, name) ? STARTERS[name] : undefined;
  if (!s) return null;
  return serializeTable({
    id,
    name: s.name,
    dice: s.dice,
    gm: false,
    entries: s.entries,
    text: s.text,
    encounter: s.encounter ?? null,
  });
}
