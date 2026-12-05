import { AGENT_FILE_STEMS_TEXT } from "./campaign/path.ts";
import { MAX_ENTITIES } from "./entity/entityFile.ts";

/** Exit codes: 0 ok, 1 usage, 2 refusal, 3 conflict, 4 invalid campaign, 5 internal. */
export type ErrorKind =
  | "usage"
  | "refusal"
  | "conflict"
  | "campaign"
  | "internal";

export const EXIT_CODES: Record<ErrorKind, number> = {
  usage: 1,
  refusal: 2,
  conflict: 3,
  campaign: 4,
  internal: 5,
};

export const ERROR_CODES = {
  USAGE: [
    "usage",
    "The command line is not valid. Run the command with --help.",
  ],
  BAD_ID: [
    "usage",
    `An id must be lowercase letters, digits, - or _, start with a letter, and not be a reserved device name or an agent instruction file name such as ${AGENT_FILE_STEMS_TEXT}.`,
  ],
  BAD_TEXT: [
    "usage",
    "Text must be one line, without control characters or HTML comment markers, and not too long.",
  ],
  BAD_INPUT: [
    "usage",
    "The command would write a file Bardo could not read back. Change the input.",
  ],
  BAD_DICE: [
    "usage",
    "The dice expression is not valid (for example 2d6+1, d20+STR, 4d6kh3).",
  ],
  NO_CAMPAIGN: [
    "campaign",
    "No bardo.json found here or in a parent folder. Run bardo init, or pass --campaign <dir>.",
  ],
  CAMPAIGN_EXISTS: [
    "refusal",
    "This folder already holds a campaign (bardo.json exists).",
  ],
  BAD_CAMPAIGN: [
    "campaign",
    "bardo.json or a file under .bardo/ cannot be read.",
  ],
  BAD_FILE: [
    "campaign",
    "A campaign file cannot be read. Fix it by hand, then run bardo check.",
  ],
  AGENT_FILE_NAME: [
    "refusal",
    `The command would write a file named like one a coding agent loads as instructions (${AGENT_FILE_STEMS_TEXT}). Bardo reads such a file but never writes it. Rename its id and file by hand, then run bardo check.`,
  ],
  ID_TAKEN: ["refusal", "Another entity already uses this id."],
  EXIT_TARGET: [
    "refusal",
    "A place's exit already leads to this id, so only a place may take it. Pass --id <other-id>, or add the place the exit means.",
  ],
  SHOWN_AS_REVEALS_NAME: [
    "usage",
    "The --shown-as text holds the name it should hide, so it hides nothing. Pick a shown-as that does not name it, or leave --shown-as out.",
  ],
  ID_REVEALS_NAME: [
    "usage",
    "The --id holds a word of the name hidden behind --shown-as. Leave --id out (Bardo makes a neutral one from the shown-as) or pick a neutral id.",
  ],
  UNKNOWN_ENTITY: ["refusal", "No character, NPC, place or thing has this id."],
  NOT_A_PLACE: ["refusal", "That id is not a place."],
  NOT_A_CHARACTER: ["refusal", "That id is not a character or NPC."],
  UNKNOWN_FACTION: [
    "refusal",
    "No faction has this id (bardo faction lists them).",
  ],
  NOT_A_MEMBER: [
    "refusal",
    "They are no member of that faction, so they cannot leave it.",
  ],
  BAD_CLOCK: [
    "usage",
    "A progress clock has 2 to 12 segments, and a campaign keeps at most 100 clocks.",
  ],
  CLOCK_EXISTS: [
    "refusal",
    "A clock already has this id. Pass --id <other-id>.",
  ],
  UNKNOWN_CLOCK: [
    "refusal",
    "No progress clock has this id (bardo clock lists them).",
  ],
  CLOCK_FULL: [
    "refusal",
    "The clock is full: a tick cannot fill it again. Tick it back (a negative tick) or remove it.",
  ],
  BAD_ATTITUDE: [
    "usage",
    "An attitude is one of hostile, unfriendly, wary, neutral, friendly, loyal or devoted (-3 to +3), or a step such as +1 or -1.",
  ],
  PAUSED: [
    "refusal",
    "The game is paused (a safety stop): nothing changes until bardo resume, but undo, the limits and the read-only views.",
  ],
  UNKNOWN_LIMIT: ["refusal", "No limit has this id (bardo limits lists them)."],
  NO_ADVANCEMENT_RULE: [
    "refusal",
    "The campaign has no advancement rule. Write one from the player's rulebook, in your own words (rules/<id>.md, bardo: advancement), then run bardo check --accept.",
  ],
  NOT_ENOUGH_XP: [
    "refusal",
    "The character's experience has not reached the next level's threshold. The message says how much is left.",
  ],
  TOP_LEVEL: [
    "refusal",
    "The character is at the highest level the advancement rule gives.",
  ],
  NO_CREATION_RULE: [
    "refusal",
    "The campaign has no creation rule (or not the one named). Write one from the player's rulebook, in your own words (rules/<id>.md, bardo: creation), or make the character by hand with bardo add character.",
  ],
  BAD_POINT_BUY: [
    "refusal",
    "The point buy breaks the creation rule: a stat outside its bounds, or more points than the budget. The message says which.",
  ],
  NOT_PLACEABLE: [
    "refusal",
    "Rolled values are placed only on a character made by a creation rule that allows it, and each value goes to one rolled stat, once.",
  ],
  UNKNOWN_PLAYER: [
    "refusal",
    "No player has this name (bardo player lists them).",
  ],
  PLAYER_EXISTS: [
    "refusal",
    "A player of that name is at the table already, or that character is played by another player.",
  ],
  NOT_A_CONTAINER: [
    "refusal",
    "That thing is no container: a container is a thing with a capacity (capacity: <n> in its file, or bardo add thing --capacity <n>).",
  ],
  CONTAINER_CLOSED: [
    "refusal",
    "The container is closed. Open it first: bardo condition <container> remove closed.",
  ],
  CONTAINER_FULL: [
    "refusal",
    "The container is full: its contents, a stack by its count, would be more than its capacity.",
  ],
  CONTAINER_LOOP: [
    "refusal",
    "A thing cannot go inside itself or a thing inside it, and things nest at most 4 containers deep.",
  ],
  NOT_INSIDE: ["refusal", "The thing is not inside that container."],
  NOT_CARRIED: [
    "refusal",
    "The character does not carry that thing in hand (not inside a container): give it to them first.",
  ],
  SLOT_TAKEN: [
    "refusal",
    "Another thing is equipped in that slot. Unequip it first: bardo unequip <character> <thing>.",
  ],
  NOT_EQUIPPED: ["refusal", "That thing is not equipped."],
  BAD_ITEM_ENTRY: [
    "refusal",
    "The table's entry does not describe an item: <name>; rarity: <word>; value: <n>; durability: <n>, every part but the name optional.",
  ],
  UNKNOWN_CURRENCY: [
    "refusal",
    "The world pack names no currency with that id (bardo purse lists the currencies).",
  ],
  BAD_AMOUNT: [
    "usage",
    "An amount is a whole number of the currency's smallest coin (30), or coins by their ids (2s6p).",
  ],
  NOT_ENOUGH_MONEY: [
    "refusal",
    "The purse holds less than the price in that currency. The message says how much is missing.",
  ],
  NO_MARKET: [
    "refusal",
    "There is no market there: a market is a settlement of the seeded world (rules/world/markets.md). Without one, give the price with --price.",
  ],
  NOT_SOLD_HERE: [
    "refusal",
    "The market has none of that good: a hamlet or a village sells only what it produces.",
  ],
  PRICE_REQUIRED: [
    "usage",
    "Without a market price (the world module off, or a thing that is no good of the pack), give the price with --price <amount>.",
  ],
  PROFILE_GM_ONLY: [
    "refusal",
    "An NPC's or a faction's profile is the GM's: show it with --gm, and never show that output to the player.",
  ],
  BAD_PROFILE: [
    "refusal",
    "The entity file holds a profile: block that this Bardo cannot read (an older campaign's own line), so Bardo will not write over it. Rename or remove that block by hand, then run bardo check --accept.",
  ],
  BAD_LOCATION: [
    "refusal",
    "A thing can be at a place or held by a character or NPC; others only at a place.",
  ],
  PLACE_REQUIRED: [
    "refusal",
    "Bardo cannot tell where this happens. Pass --at <place> or --who.",
  ],
  TOO_MANY_WITNESSES: [
    "refusal",
    "More than 32 witnesses. Name them with --who.",
  ],
  UNKNOWN_STAT: [
    "refusal",
    "The roller has no fact or counter with that name.",
  ],
  STAT_NOT_NUMBER: [
    "refusal",
    "That fact is not a number, so it cannot be added to a roll.",
  ],
  STAT_NEEDS_WHO: [
    "usage",
    "A named stat (like +STR) needs --who <character>.",
  ],
  UNKNOWN_CHECK: ["refusal", "No rule file defines this check."],
  CHECK_NOT_APPROVED: [
    "refusal",
    "This check is a draft. Show the player the exact rule, ask, and run bardo rules approve only after a yes.",
  ],
  CHECK_CHANGED: [
    "refusal",
    "This check changed after the player approved it. Show it again and re-approve only after a yes.",
  ],
  NO_TIE_RULE: [
    "refusal",
    "An opposed check (--vs) needs its rule to say who wins a tie (tie: attacker, defender or stalemate).",
  ],
  RULE_EXISTS: ["refusal", "A rule with this id already exists."],
  TABLE_EXISTS: ["refusal", "A table with this id already exists."],
  UNKNOWN_TABLE: [
    "refusal",
    "No table file tables/<id>.md, or a {table:<id>} an entry names, reads.",
  ],
  BAD_TABLE: [
    "usage",
    "The table would not read, or a roll on it could fail: its ranges must cover the dice exactly, its weights be positive, the tables it names exist, without a loop, at most 4 deep, and one event make at most 200 rolls, with --count or an oracle twist.",
  ],
  TABLE_GM_ONLY: [
    "refusal",
    "The table is GM-only, or names one: roll or show it with --gm, and never show that output to the player.",
  ],
  NO_ENCOUNTER_TABLE: [
    "refusal",
    "No encounter table fits the place now: its terrain, place kind, region, time of day, season and weather match none (bardo encounter lists them).",
  ],
  UNKNOWN_ACTIVITY: [
    "refusal",
    "No downtime activity rules/<id>.md (bardo: activity) has that id.",
  ],
  UNKNOWN_PUZZLE: ["refusal", "No puzzle has that id (bardo puzzle list)."],
  UNKNOWN_RESULT: [
    "refusal",
    "No result of the world's has that id (bardo world log --gm lists them).",
  ],
  ALREADY_OVERRULED: ["refusal", "That result was overruled already."],
  RESULT_GONE: [
    "refusal",
    "Nothing that result changed still stands as it left it: there is nothing to take back.",
  ],
  OVERRULE_SEEN: [
    "refusal",
    "Taking that result back would change what the party sees where it stands: narrate it instead.",
  ],
  PUZZLE_EXISTS: ["refusal", "A puzzle with that id exists already."],
  PUZZLE_SOLVED: [
    "refusal",
    "The puzzle is solved already: nothing more to attempt, hint or solve.",
  ],
  BAD_DURATION: [
    "usage",
    "A duration looks like 30m, 2h, 3d or 1d4h on the clock (at most 100 days; time advance goes up to 3650 days), or 2r for rounds of the running fight (condition --for).",
  ],
  BAD_DATE: [
    "usage",
    "A date looks like the clock prints it: 14 Sowing year 413 08:00 (the year and time may be left out), or day 40 08:00.",
  ],
  TOO_MANY_PENDING: [
    "refusal",
    "At most 1000 scheduled consequences can be pending, and 1000 GM-only ones besides. Cancel one first.",
  ],
  UNKNOWN_CONSEQUENCE: ["refusal", "No pending consequence has this id."],
  NO_EXIT: [
    "refusal",
    "There is no exit from the mover's place to that place. Use travel for a longer route, or move --force --reason for story fiat.",
  ],
  REASON_REQUIRED: [
    "usage",
    'A command that sets a check aside or bends the story needs its why: --force (move, roll, fight start) needs --reason "<why>", and --mod needs --mod-reason "<why>".',
  ],
  ALREADY_THERE: ["refusal", "The mover is already at that place."],
  NOT_TOGETHER: [
    "refusal",
    "Everyone who travels together must start at the same place.",
  ],
  NO_ROUTE: ["refusal", "No route of exits leads there."],
  LEG_TIME_UNKNOWN: [
    "refusal",
    "A leg of the route has no time. Set its minutes on the exit (place-id: minutes), then travel.",
  ],
  HIDDEN_WAY: [
    "refusal",
    "That way is hidden, and a party character who would take it has not discovered it. This is the GM's refusal (--gm-reply): the party's reads as no such way. Discover it first (bardo discover, after a check), tell them of it, or move --force --reason for story fiat. NPCs may take any hidden way.",
  ],
  NOTHING_HIDDEN: [
    "refusal",
    "There is nothing hidden there to discover: the way or place is in plain sight, or they know it already.",
  ],
  PARTY_KNOWS: [
    "refusal",
    "The party has seen that way or place already, so it cannot be hidden from them now. Hide only what no party character has seen.",
  ],
  NOT_SVG: [
    "refusal",
    "bardo map --svg writes only a .svg file inside the campaign folder (not in .bardo/), and never over a file that is not an SVG.",
  ],
  UNKNOWN_WEATHER: [
    "refusal",
    "That weather is not one of the world pack's kinds of weather: the refusal lists them.",
  ],
  NOT_HERE: [
    "refusal",
    "A combatant is not at the fight's place, or a newcomer to fight join is not where someone in the fight stands. Move them first, or use fight start or fight join --force --reason for story fiat.",
  ],
  FIGHT_ACTIVE: [
    "refusal",
    "A fight is already running. End it first (bardo fight end).",
  ],
  NO_FIGHT: ["refusal", "No fight is running."],
  TARGET_REQUIRED: [
    "usage",
    "The check's effects land on a target: name it with --target <id> (in an opposed check, --vs is the target unless --target says otherwise).",
  ],
  COST_UNPAID: [
    "refusal",
    "The roller cannot pay the check's cost: the counter is missing or would drop below 0. Nothing was rolled.",
  ],
  BAD_MODIFIER: [
    "usage",
    "A situational modifier (--mod) needs an approved rule that allows modifiers, and a whole number in the rule's range.",
  ],
  GM_DEFEAT: [
    "refusal",
    "A --gm check may not take anyone out of the running fight: every view of the fight would show it. Roll it without --gm. Nothing was rolled.",
  ],
  NOT_IN_FIGHT: [
    "refusal",
    "That combatant is not in the fight, or a duration in rounds names a holder that takes no part in it.",
  ],
  ALREADY_IN_FIGHT: ["refusal", "That combatant is already in the fight."],
  HANDOUT_REVEALS: [
    "refusal",
    "The handout holds a secret value or a name the player's characters have not learned. Nothing was written.",
  ],
  ALREADY_DEFEATED: [
    "refusal",
    "That combatant already meets the campaign's defeat rule, or is marked defeated: they cannot fight. Nothing was changed.",
  ],
  UNKNOWN_COUNTER: [
    "refusal",
    "The entity has no counter with that name. Set one first with =n.",
  ],
  UNKNOWN_CLAIM: ["refusal", "That character holds no claim with this id."],
  UNKNOWN_PEOPLE: ["refusal", "The world pack has no people with this id."],
  UNKNOWN_WAY_KIND: [
    "refusal",
    "The world pack's routes have no kind of way with this name (rules/world/pack.json lists them).",
  ],
  NO_REALM: [
    "refusal",
    "The world has no atlas: only a world seeded since M17 (world version 2) has polities and faiths.",
  ],
  UNKNOWN_REALM: [
    "refusal",
    "The world atlas has no polity or faith with this id (bardo world --gm lists them).",
  ],
  UNKNOWN_STATUS: ["refusal", "That people has no name forms for this status."],
  UNKNOWN_LANGUAGE: [
    "refusal",
    "The world has no language with this id: a people's language has the people's id, the common tongue is common.",
  ],
  NOT_SPOKEN: [
    "refusal",
    "The speaker does not speak that language: set their languages fact first.",
  ],
  UNKNOWN_SECRET: [
    "refusal",
    "That entity has no secret with this key (learn --secret also takes an open fact).",
  ],
  TOO_LARGE: ["refusal", "The file would exceed its size or count cap."],
  TOO_MANY_ENTITIES: [
    "refusal",
    `A campaign holds at most ${MAX_ENTITIES.toLocaleString("en-US")} entities.`,
  ],
  TOO_MANY_CLAIMS: [
    "refusal",
    "A knowledge file holds at most 400 claims (48 KB).",
  ],
  NOTHING_TO_UNDO: ["refusal", "There is no event left that undo can restore."],
  BAD_UNDO: [
    "campaign",
    "An undo image under .bardo/undo/ does not match what the event log recorded: it was changed by hand. Undo refuses to restore it.",
  ],
  UNDO_CONFLICT: [
    "conflict",
    "A file changed after the event being undone. Undo refuses rather than lose that change.",
  ],
  STALE: [
    "conflict",
    "A file changed while the command ran. Run the command again.",
  ],
  LOCK_TIMEOUT: [
    "conflict",
    "Another bardo command holds the campaign lock. Try again.",
  ],
  LOCK_LOST: [
    "conflict",
    "Another bardo command took over the campaign lock, so this one stopped before changing anything more. Run bardo check, then the command again if it is missing from history.",
  ],
  BAD_JOURNAL: [
    "campaign",
    ".bardo/pending.json (an unfinished command) is damaged or points outside the campaign. Nothing was changed. Check the files, then remove it by hand.",
  ],
  RECOVERY_CONFLICT: [
    "campaign",
    "An unfinished command would overwrite a file that changed since it stopped. Nothing was changed. Keep the version you want, then remove .bardo/pending.json by hand.",
  ],
  PENDING_RECOVERY: [
    "refusal",
    "A command stopped before it finished (.bardo/pending.json). check reports on the campaign, but it cannot change until that command is completed or removed.",
  ],
  CANNOT_REPAIR: [
    "refusal",
    "check --fix repairs only a torn last line of .bardo/events.jsonl or .bardo/dice.jsonl; this damage needs a person.",
  ],
  CHECK_FAILED: [
    "refusal",
    "check found errors; --accept adopts hand edits only when every file is valid.",
  ],
  WORLD_CONFLICT: [
    "refusal",
    "world seed fills blanks only: something it would create already exists differently. Nothing was changed; the message lists the conflicts.",
  ],
  TOO_MANY_FILES: [
    "refusal",
    "One world seed writes at most 200 files. Seed fewer regions at a time (--regions), then run it again.",
  ],
  NO_WORLD: [
    "refusal",
    "The campaign has no world seed yet. Run bardo world seed (only when the player wants a generated world).",
  ],
  PACK_IN_USE: [
    "refusal",
    "The seeded world was made with other pack words than this pack can keep (its markets' goods) or make again (its regions). Nothing was changed; the message says which. Set the pack before bardo world seed.",
  ],
  NO_ROUTINE: ["refusal", "That NPC has no routine."],
  BAD_ROUTINE: [
    "usage",
    "A routine slot looks like 08:00-18:00 <place> [Weekday, Weekday], inside the day, without overlapping another slot.",
  ],
  SETUP_PENDING: [
    "refusal",
    "Session zero is not finished, so play waits. Run bardo setup, ask the player the next question, record the answer, and finish with bardo setup done.",
  ],
  SETUP_INCOMPLETE: [
    "refusal",
    'bardo setup done needs an answer to every question ("you decide" is one) and an open main quest. The message lists what is missing.',
  ],
  UNKNOWN_QUESTION: [
    "refusal",
    "Session zero has no question with this id. bardo setup --all lists them.",
  ],
  QUESTION_EXISTS: ["refusal", "Session zero already asks this question."],
  UNKNOWN_QUEST: [
    "refusal",
    "No quest has this id. bardo quest list shows the quests.",
  ],
  MAIN_QUEST_EXISTS: [
    "refusal",
    "A main quest is already open; there is one at a time. Close it first, or add this one as a side quest.",
  ],
  QUEST_NOT_SECRET: [
    "refusal",
    "learn --quest is for a secret quest: main and side quests show to every player view, a personal quest to its owner.",
  ],
  QUEST_CLOSED: [
    "refusal",
    "The quest is closed and stays as it ended. Add a new quest for what comes next.",
  ],
  UNKNOWN_STEP: [
    "refusal",
    "The quest has no such step, or it is already done. bardo quest show <id> numbers its steps.",
  ],
  CAMPAIGN_TOO_NEW: [
    "campaign",
    "The campaign was made or upgraded by a newer Bardo, whose format this one does not read. Update Bardo (pnpm add -g @bardo-ttrpg/cli).",
  ],
  UNKNOWN_MODULE: [
    "refusal",
    "No module has this id. bardo module lists the modules and what each is good for.",
  ],
  MODULE_OFF: [
    "refusal",
    "The command belongs to a module that is off in this campaign. Switch it on with bardo module on <id> if the game needs it.",
  ],
  GUIDE_EDITED: [
    "refusal",
    "AGENTS.md has hand edits outside its ## Your notes section, so Bardo will not write it again or switch modules it would no longer describe. Move your own text under ## Your notes, or pass --force: Bardo writes the guide again and keeps a copy of the old file in .bardo/guide-before-force-<event>.md.",
  ],
  UNKNOWN_THREAD: ["refusal", "No thread has this id."],
  THREAD_CLOSED: [
    "refusal",
    "The thread is closed already. Reopen it (bardo thread reopen <id>) if the story takes it up again.",
  ],
  THREAD_OPEN: ["refusal", "The thread is open already."],
  UNKNOWN_CLUE: ["refusal", "No clue has this id."],
  SESSION_ACTIVE: [
    "refusal",
    'A play session is running already. End it with bardo session end --recap "…" first.',
  ],
  NO_SESSION: [
    "refusal",
    "No play session is running. Start one with bardo session start.",
  ],
  RECAP_REQUIRED: [
    "usage",
    'A play session end needs a text for the player, in your own words: bardo session end --recap "…" (or --recap-file). bardo session draft prints what happened, to summarise.',
  ],
  RECAP_LEAK: [
    "refusal",
    "The recap (or a session's title) is player-facing, and it gives away what only the GM knows: a secret, a name the party has not learned or of someone or somewhere it has not met, a GM fact value, or a run of words copied from the GM's prose. The refusal names them and is for the GM alone, never the player: rewrite them, or keep them in --gm-recap.",
  ],
  INTERNAL: ["internal", "Bardo hit an unexpected error. Please report it."],
  INTERNAL_STATE: [
    "internal",
    "The command would have written a .bardo/state.json Bardo could not read back: a hand edit of that file, or Bardo's fault (a bug). Nothing was changed. Run bardo check: STATE_EDITED names a hand edit, to put back; without it, report it. Another input will not help.",
  ],
} as const satisfies Record<string, readonly [ErrorKind, string]>;

export type ErrorCode = keyof typeof ERROR_CODES;

/** A decision core refuses to make. Never thrown across the core boundary: returned. */
export interface Refusal {
  readonly _tag: "Refusal";
  readonly code: ErrorCode;
  readonly message: string;
  readonly hint: string | null;
}

export const refuse = (
  code: ErrorCode,
  message?: string,
  hint?: string,
): Refusal => ({
  _tag: "Refusal",
  code,
  message: message ?? ERROR_CODES[code][1],
  hint: hint ?? null,
});

export const isRefusal = (x: unknown): x is Refusal =>
  typeof x === "object" && x !== null && "_tag" in x && x._tag === "Refusal";

export const exitCodeFor = (code: ErrorCode) =>
  EXIT_CODES[ERROR_CODES[code][0]];

/** Warnings ride along with a success; they never change the exit code. */
export interface Warning {
  readonly code: string;
  readonly message: string;
  readonly path?: string;
  /** Shown only in the GM view, or only in a player view; unmarked, in every view. */
  readonly view?: "gm" | "player";
}

/** The warnings a view shows, unmarked: a player view never sees one marked for the GM. */
export const warningsSeen = (
  warnings: readonly Warning[],
  gm: boolean,
): Warning[] =>
  warnings.flatMap(({ view, ...w }) =>
    view === undefined || view === (gm ? "gm" : "player") ? [w] : [],
  );

/**
 * The refusal for an id Bardo makes from its event (madeId, questId, threadId, clueId) that a
 * file made by hand holds already: the GM's own refusal, never a step to another id, which
 * would depend on what exists (review m13 P2-2, fixes 1 P3-7).
 */
export const madeIdTaken = (id: string): Refusal =>
  refuse(
    "ID_TAKEN",
    `The id ${id} this event would make is held by a file made by hand.`,
    "Rename that file's id by hand, then run bardo check.",
  );
