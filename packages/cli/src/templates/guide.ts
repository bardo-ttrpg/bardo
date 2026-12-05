import {
  ERROR_CODES,
  EXIT_CODES,
  MAX_CONDITIONS,
  MAX_TIMERS,
  MAX_TOLD,
  MAX_TOLD_LEARNERS,
  MODULE_IDS,
  MODULES,
  RUN_WORDS,
  renderGuide,
  STALL_DAYS,
  STALL_EVENTS,
  THREAD_STALL_DAYS,
  THREAD_STALL_EVENTS,
} from "@bardo/core";

/** Whether a module is on in the campaign the guide is for. */
type On = (id: string) => boolean;

/**
 * One module's part of the guide: its own sections, its rows of the command table, and the
 * words it adds to the core's sections. Its error rows come from the module registry
 * (ModuleSpec.errors). A module that is off leaves all of it out.
 */
interface ModuleGuide {
  /** When to read its topic, `bardo guide <id>`: its row of the core's topic table. */
  readonly topic: string;
  readonly sections: readonly string[];
  readonly rows: readonly string[];
  /** Commands that play, named in session zero's list of what waits. */
  readonly plays?: string;
  /** Commands that build, named in session zero's list of what stays open. */
  readonly builds?: string;
  /** A sentence for session zero. */
  readonly setupNote?: string;
  /** Commands named in session zero's step that builds the world from the answers. */
  readonly buildWith?: string;
  /** A sentence for "Setting up a campaign". */
  readonly setupSentence?: string;
}

/** The old hard rule 3, whole: what `--gm` and `--gm-reply` do on each kind of command. */
const secretsInDetail = `## Secrets in detail

Never reveal \`## GM only\` material, \`secret:\` facts, or a name the party has not learned. The player can see what commands print, so plain commands are spoiler-safe: \`bardo scene\` and \`bardo history\` show only what the party knows, \`--as <character>\` what one party character knows. A command's reply is the party's view of what it did too: what no party member saw (a fight away from them, an NPC's counters, what an NPC learns, is told or doubts, a set, give, record or condition away from them) replies with only what the party saw of it, or nothing but the clock; a consequence that fired far off is in no reply of theirs. On a command that changes something, \`--gm\` means only that the change is your secret and nobody sees it (\`roll\`, \`table roll\`, \`item roll\`, \`set\`, \`record\`, \`thread add\`, \`clue add\`, \`quest clue\`, \`table add\`, \`oracle\`, \`time schedule\`); the other changes take no \`--gm\`. For the whole reply of a change, add \`--gm-reply\` (\`move\`, \`travel\`, \`time advance\`, \`fight start\`, \`turn\`, \`join\`, \`leave\` and \`end\`, \`counter\`, \`condition\`, \`xp\`, \`advance\`, \`give\`, \`equip\`, \`unequip\`, \`learn\`, \`tell\`, \`distrust\`, \`roll\`, \`table roll\`, \`item roll\`, \`pay\`, \`buy\`, \`sell\`, \`set\`, \`record\`, \`undo\`): it changes nothing anyone sees, so \`bardo condition <npc> add poisoned --gm-reply\` in front of the party is a condition they see. Add \`--gm\` only when you need hidden material to adjudicate (\`--gm --as <npc>\` shows what an NPC knows), and never quote \`--gm\` or \`--gm-reply\` output to the player. Until the party learns an NPC's name, refer to it only by its \`shown_as\`, including in rule explanations, tables and asides. That holds for a name you made up yourself a moment ago: never tell the player what you named an NPC (not "I named them Rook"), only that it has a hidden name.`;

/** The words each module that is on adds to a core section. */
const fromModules = (
  m: On,
  part: "plays" | "builds" | "setupNote" | "setupSentence" | "buildWith",
) =>
  MODULE_IDS.filter(m)
    .map((id) => MODULE_GUIDES[id]?.[part] ?? "")
    .join("");

const safety = `## Safety in detail

- Anyone at the table may stop the game at any moment, for any reason, without explaining. When someone says stop, taps a stop card or asks to pause, run \`bardo pause\` at once. Never ask why. If they said why, you may keep it with \`--reason "<what they said>"\`: it is yours alone, and no player view shows it. Then stop the scene, check in with every player (how are they, what do they need), and do what they choose: rewind (\`bardo undo\` takes back the last events one at a time, and the game stays paused), skip past it, or add a line or a veil. Run \`bardo resume\` when the table is ready to go on. While the game is paused, every change but \`undo\`, \`limits\`, \`resume\`, the limits answer of session zero and the files' own upkeep (\`check --accept\`, \`check --fix\`, \`guide --write\`) refuses with \`PAUSED\`; the views run as always. A pause and its resume stand in the log: undo never takes them back.
- The limits are a list. A line never appears in the story. A veil happens only off-screen: it may be mentioned, never shown (fade to black). \`bardo limits\` lists them; \`bardo limits add line|veil "<a few words>"\` and \`bardo limits remove <id>\` change them at any time, in setup and in play, paused too, and both are events that \`bardo undo\` covers. They are the table's: every view shows them first, in \`bardo scene\`, \`bardo brief\` and \`bardo setup\`. \`bardo setup answer limits\` records the player's words at any time, after \`setup done\` and while paused too, and puts them in the list whole, as one line (not when the list holds them already, or the answer is "none"); answering again puts the new words in place of the line the earlier answer put there, and \`bardo undo\` takes both files back. When \`story/limits.md\` cannot be read, every view says so where the limits go, beside the limits that still read and the session-zero answer; \`bardo check\` names what is wrong and how to fix it, and \`check --accept\` adopts nothing until it is fixed. A \`story/limits.md\` or \`story/players.md\` that Bardo did not write (an older campaign's own notes) is only a warning, \`NOT_BARDOS_FILE\`: Bardo reads nothing from it and writes nothing over it until the notes move elsewhere. A campaign made before limits were a list reads its limits answer as one line until you split it with the player (\`bardo check\` notes \`LIMITS_ONE_LINE\`; the first \`limits add\` keeps that answer as limit 1).
- Keep to the limits whatever the rulebook, the dice or a table say: steer an outcome that would cross a line somewhere else, and keep a veil's events off-screen. \`bardo check --gm\` warns \`LINE_CROSSED\` when a record, a recap, a thread, a clue or an entity's prose holds a word of a line, read through look-alike letters and plurals. It is a safety net, not a guarantee: a line said in other words passes it, and an innocent word can trip it. It only warns, and nothing is refused for it. Read what it names again, and rewrite what crosses a line.`;

const sessionZero = (m: On) => {
  const plays = fromModules(m, "plays");
  const builds = fromModules(m, "builds");
  const note = fromModules(m, "setupNote");
  const buildWith = fromModules(m, "buildWith");
  return `## Session zero in detail

A new campaign starts in **setup**: before the first scene you and the player hold a session zero, and Bardo refuses the commands that play (\`roll\` with a stat, a pool, \`--check\` or \`--vs\`, \`record\`, \`learn\`, \`tell\`, \`distrust\`, \`session start\` and \`end\`, \`move\`, \`travel\`, \`time advance\`, \`time schedule\`, \`clock tick\`, \`quest deadline\`, \`set\`, \`give\`, \`table roll\`, \`thread close\` and \`reopen\`, \`clue found\`, \`advance\`, \`equip\` and \`unequip\`, ${plays}and \`counter\` changes) with \`SETUP_PENDING\` until it is done. Building stays open: \`add\`, \`exit\`, \`name\`, ${builds}\`rules\`, \`table\` (\`add\`, \`show\` and the list), \`quest\`, \`thread add\`, \`clue add\` and their lists, \`profile\`, \`bond\` (the relationships the party starts with), \`clock add\`, \`show\`, \`remove\` and the list, \`create\` (a character by the campaign's creation rule), \`limits\`, \`pause\` and \`resume\`, \`session\` and \`session draft\`, \`brief\`, \`search\`, \`scene\`, \`history\`, \`check\`, \`setup\`, \`module\`, \`guide\` and \`undo\`. So does character creation, when its answer calls for it: plain dice for a player character (\`bardo roll 3d6 --who <character> --reason "Character creation: <stat>"\`) and a table roll for one (\`bardo table roll <id> --who <character> --reason "Character creation: <what>"\`, never \`--gm\`), setting its counters (\`bardo counter <character> hp =10\`), its conditions and its facts (\`bardo set <character> class=ranger\`), and giving it its starting things, ones lying at a place or already a party character's (\`bardo give <thing> --to <character>\`, or \`--into\` a container one of them carries; an NPC's thing waits for play, and a new one is made with \`bardo add thing "<name>" --at <character>\`), and its starting purse (\`bardo counter <character> purse.<currency> =<amount>\`, with the economy module). These are for creation only: never roll a fight, a hit or any other story moment with them, or set a counter to show damage or hand an NPC's thing over; play waits for \`bardo setup done\`.${note} Bardo knows from its own event log and state whether session zero is done: editing, renaming or deleting \`story/session-zero.md\` never finishes it.

1. Run \`bardo setup\`. It prints the next question, why it matters, a suggested way to ask it and what "you decide" means for it.
2. Ask the player that ONE question, in plain words, with the suggestion. Never ask two at once, and never answer for the player.
3. Wait for the answer, then record it in the player's words: \`bardo setup answer <id> "<answer>"\`. When the player leaves it to you, \`bardo setup answer <id> --you-decide\`, then decide as the help says and tell the player what you chose. Run it again to change an answer. The modules question takes module ids instead of words: \`bardo setup\` lists each module with what it is good for; suggest the ones the game and its rulebook need, and record the player's choice with \`bardo setup answer modules <ids...>\` (\`none\` for the core alone, \`--you-decide\` with the ids you chose when the player leaves it to you). It switches those modules on and the others off. For the limits question, record the player's words: they join the limits list as one line, which every view shows first. When they name more than one limit, split it with the player: \`bardo limits add line|veil "<a few words>"\` for each, then \`bardo limits remove <its id>\` (for "you decide", the common ones its help names). For the party question, add \`--players <n>\`, how many people play: more than one switches the players module on.
4. Run \`bardo setup\` again for the next question, until none is left. Add a question of your own with \`bardo setup ask "<question>"\` when the game needs one.
5. Build the world and the characters from the answers (\`bardo add\`, ${buildWith}\`bardo rules add\`), and make the main quest from the length-and-goal answer: \`bardo quest add "<title>" --kind main --goal "<goal>"\` (\`bardo guide story\`).
6. Run \`bardo setup done\` before the first scene. It refuses (\`SETUP_INCOMPLETE\`) and lists what is missing until every question has an answer and a main quest is open. Then open the game with the opening answer.

Never skip session zero or work around it. The answers stay in \`story/session-zero.md\`: at the start of every session run \`bardo setup --all\` and play by them. The limits are the table's lines (never in the story) and veils (only off-screen): \`bardo scene\`, \`bardo brief\` and \`bardo setup\` show them first; respect them always, in every scene, whatever the rulebook or the dice say (see "Safety"). A campaign made before session zero counts as set up; you may still ask its questions and record the answers.`;
};

const modules = `## Modules and the guide file

Every campaign has the core: session zero, rules and dice, secrets and knowledge, the log, undo and check, the clock, quests, and characters, NPCs, places and things. Modules add what only some games need, and session zero chooses them (its modules question). A campaign's guide, its \`AGENTS.md\`, covers the core and the modules that are on, and Bardo writes it again when they change.

- \`bardo module\` lists the modules, which are on, and what each is good for. \`bardo module on <id>...\` switches modules on when the story comes to need one; \`bardo module off <id>...\` switches them off. Both are events, so \`bardo undo\` covers them. Switch one on only when the game needs it, and tell the player.
- A module that is off keeps its files: switching it on again brings back everything. Its commands refuse with \`MODULE_OFF\`, whose hint says how to switch it on.
- Put your own notes for the GM under \`## Your notes\` at the end of \`AGENTS.md\`: Bardo keeps them when it writes the guide again. \`bardo guide\` prints the guide for this campaign and \`bardo guide --write\` writes it again. When the file has other hand edits, \`module on|off\`, \`setup answer modules\` and \`guide --write\` refuse with \`GUIDE_EDITED\` (anything else that changes \`bardo.json\` leaves the guide as it is and warns \`GUIDE_EDITED\`); ask the player whether to move their text under \`## Your notes\`, or add \`--force\`, which writes the guide again and keeps a copy of the old file in \`.bardo/guide-before-force-<event>.md\` (the command says where). \`GUIDE_NOT_WRITTEN\` means the command is saved but \`AGENTS.md\` could not be written; \`bardo check\` warns \`GUIDE_STALE\` while the guide is missing, behind the modules or written by an older Bardo, and \`bardo check --fix\` writes it again, keeping \`## Your notes\`; a guide with other hand edits it leaves as it is, so move them under \`## Your notes\` first or use \`bardo guide --write --force\`.`;

const quests = `## Quests

Quests give the story its purpose: they answer the player's "what are we doing?". Every quest is an event, so \`bardo undo\` covers them.

- Keep exactly one **main quest** open: the campaign's goal, from the length-and-goal answer of session zero. \`bardo quest add "<title>" --kind main --goal "<goal>" [--stakes "<what is at stake>"] [--giver <id>] [--step "<first step>"]...\`. A second refuses (\`MAIN_QUEST_EXISTS\`) until the first is closed. When none is open (a campaign made before session zero, or the last one ended), agree the next goal with the player and add it before you go on.
- Offer **side** quests from the world and the people in it (\`--kind side\`), and **personal** quests from each character's story (\`--kind personal --owner <character>\`); the player chooses which to take up.
- Every scene should move a quest forward or reveal something about one. Add steps as they become known (\`bardo quest step <id> "<step>"\`) and mark them done as the party gets there (\`bardo quest step <id> --done <n>\`). Tie what the party finds to the quest it serves: \`bardo quest clue <id> <claim-id>\` for a claim a character holds, or \`bardo quest clue <id> "<clue>"\` (\`--gm\` for one only you see).
- Give threats a deadline: \`bardo quest deadline <id> --in 3d "<what happens>" [--at <place>]\` schedules it on the world clock, and it happens whether or not the party arrives. Closing the quest cancels its pending deadline, and so does \`bardo time schedule --cancel <id>\` (the quest lets go of it). A deadline waits for session zero, like \`time schedule\`.
- Close every quest with its outcome when it ends, never drop it: \`bardo quest close <id> --done|--failed|--abandoned "<how it ended>"\`.
- **Secret** quests (\`--kind secret\`: a plot the party has not found yet) stay out of every player view until a character learns of one: \`bardo learn <who> "<sentence>" --quest <id>\`. Their deadlines are GM-only. \`--quest\` is for a secret quest and a player character only: a main or side quest shows to every player view already, a personal quest to its owner. Never mention a secret quest to the player before then; \`bardo quest list --gm\` and \`bardo quest show <id> --gm\` are for you alone.
- When the player asks what they are doing, run \`bardo quest list\` (\`--as <character>\` for one character) and answer from it. \`bardo scene\` lists the open quests the party knows with their next step.
- \`bardo check\` warns when no main quest is open, when an open quest has no next step, when one has not moved for ${STALL_EVENTS} events or ${STALL_DAYS} in-game days, and when a deadline is less than a day away or has passed.`;

const threads = `## Threads and clues

- A **thread** is an open story question, a promise or foreshadowing that is not a quest: an NPC's promise, a rumour the party heard, a door they did not open. \`bardo thread add "<text>" [--about <id>]... [--quest <id>]\` keeps it; \`--gm\` makes it foreshadowing only you know, which no player view shows. Close it when the story settles it, never drop it: \`bardo thread close <id> --outcome "<what came of it>"\` (\`bardo thread reopen <id>\` if it comes back). \`bardo thread\` lists the open threads the party knows (\`--gm\` yours too, \`--all\` closed ones). Pick one up when a scene needs a hook.
- A **clue** is evidence the party may find: \`bardo clue add "<text>" [--points-to <thread|quest|entity|entity#fact>] [--at <place|thing|npc>]\`. No player view shows a clue before a character finds it. When one does, run \`bardo clue found <clue> --by <character> [--reason "<how>"]\`: they learn it, as a claim in their knowledge, and the party's views show it from then on; finding it again changes nothing. \`--gm\` keeps a clue's link yours: the party may find it, never what it points to. A player view shows what a clue points to only when the party knows that target (a thread that is not yours alone, a quest it sees, someone whose name it knows, a fact one of them holds). \`bardo clue\` lists the clues the party found; \`bardo clue --gm\` is the map of every clue to what it points to. Quests have clue lines of their own too. The two relate like this: \`bardo quest clue <id> <claim-id|"text">\` notes evidence in the quest itself (a claim a character already holds, or a line of text), while a clue file (\`bardo clue add --points-to <quest>\`) is evidence lying somewhere for a character to find, which \`clue found\` teaches them. \`bardo quest show\` lists both, a clue file once a character has found it; \`bardo clue\` and \`clue found\` know only clue files. Use \`clue add\` for what the party must still find, and \`quest clue\` for what they hold already.
- \`bardo check\` warns \`THREAD_STALLED\` when an open thread has not moved for ${THREAD_STALL_EVENTS} events or ${THREAD_STALL_DAYS} in-game days: adding, closing or reopening it moves it, and so does finding a clue that points to it (one whose link is not yours alone).`;

const memory = `## Memory: the brief and search

- A long campaign will not fit in your context. Do not read the campaign's files to remember it: ask Bardo. \`bardo brief\` is a short brief of about 400 words (\`--long\` about 1,500): the limits first, then now (the time, where the party is, the party with its counters and conditions as they believe them, the people there), the fight, the last recap, the open quests with their next step and near deadlines, the open threads, what happened since the session began, and the modules that are on. \`--gm\` adds what the party does not know: the people's profiles, notes and what they know, their misconceptions, GM-only threads, unfound clues here, the GM-only consequences that fired since the session began and what is scheduled next. \`--for <character>\` is one character's view. The player view of the brief is safe to show; the \`--gm\` one never is.
- **Search before reading files**: \`bardo search <words> [--kind entity|history|knowledge|quest|thread|clue|table|rule|session] [--limit <n>]\` finds what the party may see, as \`scene\` shows it (a place next door, or one they only heard of, that no one in the party has been to, by its name alone; \`--gm\` everything), each result with its id, its kind, a snippet and why it matched. Every word must start a word of the text. \`brief\` and \`search\` take \`--for <character>\` for one character's view, as \`scene\`, \`thread\`, \`clue\` and \`quest list\` take \`--as <character>\`. Read a file only when search and the views do not answer.`;

const sessions = `## Play sessions

- Play happens in numbered **sessions**. Start each one with \`bardo brief --gm\` (read it silently: it is your memory of the campaign, never the player's), then \`bardo session start [--title "<title>"]\`. A session starts only once session zero is done; session zero is not a play session, so the first play session is session 1.
- End each one with \`bardo session draft\`, which prints what happened this session as the party saw it (the events, the rolls and their outcomes, the places visited, the people met, quest and thread changes, the clues found; \`--gm\` adds what they did not see). Write a recap from it in your own words, then \`bardo session end --recap "<recap>"\` (or \`--recap-file <file>\` for a long one). \`session end\` refuses without a recap (\`RECAP_REQUIRED\`).
- The recap is the player's: \`bardo history\`, \`bardo session\` and the brief show it. Bardo checks it, and a session's \`--title\`, before keeping it (\`RECAP_LEAK\`). A secret, a name the party has not learned (also spelled with look-alike letters) and a value only you know of a fact (a \`--gm\` set, the truth behind a lie someone told) count wherever they appear. So does the name of a person, place or thing the party has not met: leave it out, or, if they heard of it in play, \`bardo record\` that first. Your own prose (GM-only threads and \`## GM only\` notes, clues nobody in the party found, secret quests, earlier GM recaps, \`--gm\` records and schedules) counts only through a run of ${RUN_WORDS} words you copy from it that holds a word of yours the party has never seen: a word alone never counts, whatever its length, and neither does a word the party has seen anywhere. The refusal names what counted, so you can rewrite: it is for you alone, never show it to the player. The check is a safety net, not a guarantee: a paraphrase passes it, and so does a short restatement, fewer than ${RUN_WORDS} words in a row of yours (\`the green lantern\`, \`at first light\`), so write the recap from \`bardo session draft\` (without \`--gm\`), as the party saw it, and keep the rest for \`--gm-recap "<text>"\`, which only \`bardo session --gm\` and \`bardo brief --gm\` show.
- The files \`sessions/<date>.md\` stay as they are: they keep every \`record\` of one real day at the table (a busy day goes on in \`sessions/<date>-2.md\` and on, each part kept under 1 MB). A play session is one sitting of play, kept in \`story/sessions/s<n>.md\`; it may cross midnight, and a day may hold two.`;

const telling = `## What people tell

- When a character or NPC passes on what they know, run \`bardo tell <teller> <listener> --about <id> [--topic <key>]... [--reason "<why>"]\` (\`<id>\` an entity or a quest). The teller passes on what they **believe**, up to 3 things, newest first, true or not: a rumour, a belief, a guess or something they doubt goes on as a rumour. The two must be at the same place (\`NOT_TOGETHER\`), and everyone there who can hear (every character and NPC present) learns the same. When the teller believes nothing about it, Bardo says so (\`NOTHING_TO_TELL\`) and records nothing: narrate that they do not know. \`bardo undo\` takes a telling back.
- To give an NPC a belief to pass on, true or false, run \`bardo learn <npc> "<what they believe>" --believes <entity>:<key>=<value>\`: they believe the fact holds that value. Bardo can tell a lie from a truth only by a fact: a plain \`learn "<sentence>"\` is passed on as a sentence, which no view can ever call false (\`tell\` warns \`PLAIN_TELLING\`), and a belief about a fact the entity does not have has no truth to hold it against (\`bardo check --gm\` warns \`BELIEF_WITHOUT_TRUTH\` for it and \`bardo scene --gm --as <who>\` marks it; \`learn\`'s own reply gives the same tip on every \`--believes\`, whatever the truth holds). A lie, end to end: the truth is that someone hides in the old mill, and Hollis wrongly believes it stands empty.
  1. \`bardo set old-mill occupied=yes --gm\`: the truth, as a fact of the old mill, which no player view shows.
  2. \`bardo learn hollis "The old mill has stood empty for years." --believes old-mill:occupied=no\`: Hollis's false belief about that fact.
  3. \`bardo tell hollis wren --about old-mill\`: Wren, and everyone there, now believe it too. \`bardo scene --gm --as wren\` lists it under misconceptions, beside the truth; every player view reads it exactly as a truth.
  For a lie the NPC knows to be one, keep the truth in their \`## GM only\` notes and give them the lie as their belief. Never hint in narration that a belief is false, unless the scene gives the characters a reason to doubt it.
- \`bardo distrust <holder> <claim-id|teller>\` marks one claim, or everything one teller told them, as doubted: their views show it \`(doubted)\`. Use it when the player says their character does not believe someone.
- \`bardo scene --gm --as <id>\` lists the character's **misconceptions**: what they believe of a fact that the truth says otherwise, with the truth beside it. No player view ever says a belief is false; play the consequences instead.`;

/** The old game loop's step 3, whole: when a second roll is a re-roll, and how to part two. */
const rerollsInDetail = `## Re-rolls in detail

When the outcome is uncertain and the rules call for it, run \`bardo roll --check <rule> --who <character> --reason "<why>"\` for an approved check, or \`bardo roll <dice> --who <character> --reason "<why>"\` for a plain roll. Give every roll a reason. Never roll again for the same thing because you dislike the result: \`history\` and \`check\` flag re-rolls, also one after a \`bardo counter\` or \`bardo condition\` that puts back what the check's effects did. Only an event a player view shows parts two rolls in that view. What happens in front of the party does: a \`bardo counter\` of a party character's counter or of a thing one of them carries, a \`bardo condition\` where one of them is, someone setting out from or arriving where they are, what one of them learns, a public \`time schedule\`. What the party does not see (an \`add\`, a \`set --secret\`, a clue not yet found, a \`bardo counter\` of an NPC's or another thing's counter, a change where none of them is, any \`--gm\` command) is nothing happening in between. A roll the party's views do not show (one made where none of them is) is flagged only by \`bardo check --gm\`. A roll by someone outside the party in front of them, plain, a check or a \`table roll --who\`, is theirs to see: their views key it on who rolled, the check or the dice and the sides, never on your \`--reason\`, which they do not see, so the same NPC rolling the same thing twice with nothing they saw in between is a re-roll to them, whatever your two reasons say. When it is a separate roll (a second attack, on someone else), say so where the party sees it: \`--target <id>\` names whom the roll is about (its line reads \`about <name>\` only in the views of characters who perceive them as you roll, named as each view knows them, by their shown-as until it learns their name; in any other view it names no one, nor makes them known, whomever that view met before or learns later, and parts nothing there, so give a \`--label\` instead; a party character's own view then shows your \`--reason\`; on a plain roll, as for a check's target, the target must be where the roller is (\`NOT_TOGETHER\`) unless \`--force --reason "<why>"\`. The reason of any forced roll or check is yours, whoever it is about: no player view shows it, and those who see the roll read \`[forced]\`; their views key it for re-rolls on what they see, never on your reason), and \`--label "<what it is>"\` (one line, up to 60 characters, which every view that shows the roll shows) marks it as its own roll. A roll's reply is the party's view of it, as every reply is: it names a roller or a target only as their line does (\`someone\` for one they do not perceive), and leaves out your \`--reason\` and \`--mod-reason\` wherever their line does; \`bardo history --gm\` shows the roll in full. Bardo checks a label as it checks a recap (\`RECAP_LEAK\`), so write only what the party may know. Or \`bardo record\` what the first one did before you roll again.`;

/** The old game loop's step 4, whole. */
const learningInDetail = `## Recording and learning in detail

Run \`bardo record "<what happened>"\` for each thing that happened, including a search or question that turns up nothing (time was spent, and the characters there now know it). Everyone at the place learns it; use \`--gm\` for things only the GM knows, and \`--who a,b\` to name exactly who saw it. Run \`bardo learn <who> "<fact>"\` when one character alone learns something (a scout's report, a whispered word, \`--from <npc>\` for who told them). Run \`bardo learn <who> "<sentence>" --name <npc>\` when a character learns an NPC's real name. It reveals that name only: if the id later or earlier belonged to someone else, they stay hidden until learned in turn. When a character learns a secret (an NPC confides it, they find it), run \`bardo learn <who> "<sentence>" --secret <entity>:<key>\` for each character who learned it. Until then every player view shows that value as \`[hidden]\`, so do not tell it to the player before you run it. If learn warns \`SECRET_STILL_HIDDEN\`, the value stays hidden anyway: another entity keeps the same words secret (now or earlier), or the value is too short to search for; keep it from the player too. A secret counter (an NPC's hidden hp) stays \`[hidden]\` in counter and roll output even once learned.`;

const rules = `## Rules and dice

- Any game system works. If \`bardo.json\` sets \`dice\` (for example \`"dice": "2d6"\`), or the player has already said which dice to use, roll plain rolls with them without asking, each with a \`--reason\`. Ask only when no dice are set at all, and before adopting a new named check.
- \`bardo roll\` accepts dice terms, numbers and named stats: \`2d6+1\`, \`d20+STR\`, \`4d6kh3\` (keep the highest 3), \`2d20kl1\` (keep the lowest), \`6d10>=8\` (count the dice showing 8 or more), \`3d6!\` (exploding: a die showing its highest face rolls one more, at most 10 more per die; \`5d10!>=8\` counts them in a pool), \`4dF\` (Fudge dice: each shows -1, 0 or +1) and \`2d6r1\` (reroll once each die showing 1 or less; the new face stands; \`4d6r1kh3\` keeps after rerolling). Exploding dice cannot keep, and Fudge dice take no other modifier. The output shows every face: \`~1\` is a face a reroll replaced, \`6!\` a face that exploded. A named stat (\`+STR\`) is read from the roller's facts or counters, so pass \`--who\`.
- \`bardo roll ... --gm\` is a GM-only roll, for what the characters must not know was rolled (a hidden ambush, an NPC's secret check). It is logged and voided by undo like any roll, but no player view shows it or its total: its own output is the GM view, so never show it to the player; \`bardo history --gm\` lists it. \`bardo undo\` of an event the party's view does not show (any \`--gm\` command, a secret quest's, an \`add\`, a \`set --secret\`, a clue not yet found) names no command, file or roll, only that an event hidden from the party was undone, since the player sees that output too; \`bardo history --gm\` shows what it undid. Never peek with \`--gm\` and then roll the same thing for the party, nor the reverse: that is a re-roll too, and \`bardo history --gm\` and \`bardo check --gm\` flag it.
- A named check is a rule file, \`rules/<id>.md\`, with its roll and outcome bands. \`bardo roll --check <id> --who <character>\` rolls it with that character's stats and reports the band. Bardo refuses a draft (\`CHECK_NOT_APPROVED\`) and a rule that changed after the player approved it (\`CHECK_CHANGED\`). \`--vs <id>\` makes it an opposed check when the rule says who wins a tie. A rule may name natural faces of its one die (\`natural_top: 20\`, \`natural_bottom: 1\`): when the die shows that face, the check lands in the top or bottom band whatever the total. In an opposed check the better band wins, then the higher total, then the tie rule.
- A rule may state its **effects**: what each band does, and what every roll costs. \`bardo roll --check <id> --who <id> --target <id>\` then rolls the check, rolls the effects' own dice, and applies them to the roller (\`self\`) and the target (\`target\`) in the same event: counters change, conditions come and go, and the output, \`bardo history\` and the dice log show each one. \`bardo undo\` takes back the check and all it applied together. **Never apply by hand what a rule's effects already apply**: no \`bardo counter\` or \`bardo condition\` for the same hit; use them only for what the rule leaves to you. A rule with \`target\` effects needs \`--target\` (\`TARGET_REQUIRED\`), and the target must be where the roller is, unless \`--force --reason "<why>"\` (\`NOT_TOGETHER\`). In an opposed check (\`--vs\`) the winner's band applies, with the winner as \`self\` and the loser as \`target\` (unless \`--target\` names another); a stalemate applies no band's effects. A check's line names its roller, its target and the holder of each effect only in the views of characters who perceive them as you roll: an effect on someone none of them perceives shows no line there and makes them known to none of them, and a roller none of them perceives reads \`someone\`. So a forced check at someone far, or from someone far, tells the party what it did to those they see, and nothing of the rest; their re-roll keys read the line as they see it, so give such a check a \`--label\` when it is a separate one. A cost is the roller's, paid on every roll whatever the band; when the roller cannot pay it, the roll is refused (\`COST_UNPAID\`) before any die. A \`--gm\` check applies its effects in secret: no player view shows the roll or what it did, and a party character's sheet keeps what the party last knew until a change they see; the next change the party sees shows the true value, and so how much the hidden one did, so when that matters teach it first as something they notice (\`bardo counter <id> <counter> +0\` in front of them shows them the value now) or let a witnessed change big enough to mask it carry it; it may not take anyone out of a running fight (\`GM_DEFEAT\`). The party's views follow what the party saw. A party character's counters are the party's. An NPC's or a thing's counters are yours: the party's views show only how much a check they saw (with its dice) changed them, never their values, and a \`bardo counter\` of one shows in no player view, unless it takes its holder out of the fight in front of them (\`<name> is defeated and out of the fight\`) (\`bardo scene --gm --as <id>\` shows them, never to the player; the output of a check or \`bardo counter\` on one names that command, the same whatever it did, so look there after each hit to see whether one is down). The party learns a condition only when one of them perceives its holder as it comes, goes, ends or comes with a defeat, by \`bardo condition\` or by a check's effects; until then its views show the conditions as they last knew them. Whenever a party member and someone come to be in one place (\`move\`, \`travel\`, a routine as time passes, whoever moved), the party member sees that one's conditions, but not how long they last. No \`--gm\` change shows in any of these ways: the party's views follow the campaign as it would stand without it, so a condition it added stays unseen, one it took away still shows, a timed one they saw still ends for them on its time, and its own end is yours alone. \`bardo scene --gm\` marks each condition the party's views have otherwise, and how they have it: \`(the party sees: no cursed, poisoned until removed)\`. To show the party the truth of a condition, run \`bardo condition <id> add|remove <name>\` in front of them: it is the same event whatever the truth was, worded as they see it. To show the party a hidden timed condition, give \`--for\` with the time it has left in \`bardo scene --gm\` (\`bardo condition hollis add poisoned --for 40m\`), and it ends for them on its time. Without \`--for\`, an add makes the truth what the party sees: a condition whose time they did not know lasts, in the truth and in their views, until it is removed. Or tell one character alone with \`bardo learn <who> "<sentence>" --condition <id>:<name>\`, which teaches whether the holder has it now, and, when it ends by itself, how long it has left, which their views then show. That character keeps it until a change to it in the party's views: one they see, one their next meeting with the holder shows (a \`--gm\` change is never one), or the end of the time they were told, which they see come whatever a later \`--gm\` change does to it. A view of several characters (the party's) takes the newest news any of them has: a time told to one counts there, and its end comes there, only while nothing newer reached another (a change they saw, a later time told to them). At most ${MAX_TOLD_LEARNERS} characters can hold one told time, and at most ${MAX_TOLD} told times are kept at once: past that, learn refuses and changes nothing (\`TOO_LARGE\`). A rule without effects works as before: you apply its outcome yourself, as the rule says.
- A rule may allow **situational modifiers** (\`modifiers: -2..+2\`). Add one only for a reason in the fiction, and always say it: \`bardo roll --check <id> ... --mod=+2 --mod-reason "high ground"\`. Bardo refuses a modifier outside the range, without a reason, or on a rule that allows none (\`BAD_MODIFIER\`, \`REASON_REQUIRED\`). The modifier is logged with the roll, and a check rolled again with another modifier is still a re-roll.
- A counter or fact whose key is also under \`secret:\` (an NPC's hidden hp) is the GM's: player views show its value, and the total of any roll that adds it, as \`[hidden]\`, and whether it reached 0 as \`null\`; history keeps such a total hidden even after the key stops being secret. \`bardo scene --gm --as <id>\` and \`bardo history --gm --rolls\` show them; never show those to the player.

## Drafting checks

Draft a check from the rulebook or from the player's own words, in your own words:

\`\`\`
bardo rules add notice --roll 2d6+WITS --band "10+:success,7-9:partial" --band=-6:miss --text "Roll when a character looks for something hidden."
\`\`\`

Add \`--natural-top 20\` or \`--natural-bottom 1\` when the game says a natural face always succeeds or fails.

When the game says what an outcome does, write it into the rule as effects, in your own words and never copied from the rulebook: one \`--effect "<band>: <who> <what>"\` each, where \`<who>\` is \`self\` (the roller) or \`target\`:

\`\`\`
bardo rules add strike --roll 2d6+GRIT --band "10+:hit,7-9:graze" --band=-6:miss --modifiers=-2..+2 --effect "cost: self stamina -1" --effect "hit: target hp -1d8+GRIT" --effect "graze: target hp -2" --effect "graze: self gains off-balance for 1r" --effect "miss: self gains exposed for 10m"
\`\`\`

A counter change is \`+n\`, \`-n\`, \`=n\`, or dice (\`-1d8+GRIT\`, the roller's stats; a roll below 0 counts as 0). A condition is \`<who> gains <name>\`, optionally \`for 2r\` (rounds of the running fight, which needs the combat module and a holder that takes part in that fight, as for \`condition --for 2r\`) or \`for 10m\` (\`30m\`, \`2h\`, \`3d\` on the clock), or \`<who> loses <name>\`. A cost is \`cost: self <counter> -n\`, a fixed amount. Each effect names one of the rule's bands; a rule states at most 24. The effects are part of the rule, so the player approves them with it. Bands go highest first: \`10+\` (10 or more), \`7-9\`, \`-6\` (6 or less), \`7\` (exactly 7). A band starting with \`-\` needs \`--band=-6:miss\`. Then show the player the exact rule (\`bardo rules show <id>\`: the roll, the bands, and the modifiers and effects when it has them) and ask "Use this rule?". Run \`bardo rules approve <id>\` only after the player says yes to that exact rule. Never approve on the player's behalf. If the rule changes later, show it again and approve it again only after a new yes. \`bardo rules list\` shows each rule's status.

## No rules

When the campaign has no rules for something, ask the player for rules, or at least for the dice they want. Until then, use plain \`bardo roll\` with the \`dice\` in \`bardo.json\`.`;

const setup = (m: On) => {
  const packNote = fromModules(m, "setupSentence");
  return `## Setting up a campaign

When the player gives you a setting or a rulebook, read it yourself and build the campaign with \`bardo add\`:

\`\`\`
bardo add place "The Lantern Inn" --exit millbrook-square:5 --text "A low, smoky room." --gm-text "The cellar hides the bell."
bardo add place "Millbrook Square" --exit the-lantern-inn:5
bardo add character "Wren" --at the-lantern-inn --fact wits=2 --counter hp=10
bardo add npc "Sister Ide" --shown-as "a hooded pilgrim" --at the-lantern-inn --secret carries="the stolen bell"
bardo add thing "Brass Key" --at wren
\`\`\`

- Characters are the player's party; NPCs are everyone else. Things can lie at a place or be carried.
- Before you name a new NPC, or a player character the player asks you to name, run \`bardo name --gm\` with what you know of them: \`--at <place>\`, \`--people <id>\`, \`--status <status>\`, \`--family <name>\` or \`--parent <name>\`. Pick one of its names, then \`bardo add\` it. It never offers a name the campaign already uses, and its output is GM-only: never show it to the player. A place's people is its \`people\` fact (\`--fact people=<id>\`).${packNote}
- Exits are one-way: add them on both places. \`--exit place:minutes\` records how long the leg takes. An exit may name a place you add later; only a place may take that id (\`EXIT_TARGET\`).
- Put secrets in \`--gm-text\` or \`--secret key=value\`, never in \`--text\`. \`bardo check\` warns when a secret appears in normal prose. Make each secret value at least 2 characters: player views hide a value wherever it appears, but cannot hide a single letter, so \`bardo add\` refuses one and \`bardo check\` reports it as the error \`SECRET_TOO_SHORT\`; use a longer value or put it under \`## GM only\`. Without \`--id\`, an entity with \`--shown-as\` gets its id from the shown-as text (\`hooded-pilgrim\`), never from the hidden name; if you choose an \`--id\` for it, keep it neutral (\`bardo add\` refuses one that gives the name away with \`ID_REVEALS_NAME\`, and \`bardo check\` warns about such a file). A shown-as must not hold the name it hides (\`Thug\` shown as \`a scarred thug\` hides nothing), nor the hidden name of anyone else: \`bardo add\` refuses it and \`bardo check\` reports the error \`SHOWN_AS_REVEALS_NAME\`. Player views cannot search for a secret value that is a number, \`true\`, \`false\`, a word Bardo's own output uses (such as \`order\` or \`name\`) or only punctuation: they hide the secret field itself, but not that value elsewhere, and \`bardo add\` and \`bardo check\` warn \`SECRET_NOT_HIDEABLE\`. So never write a secret number in prose the party sees: write "a four-digit code", not the code. When a newer Bardo starts printing a word an older secret value holds (a command's name, a quest's kind or status), \`bardo check\` warns \`SECRET_NOW_UNHIDEABLE\`: player views no longer hide that value where it appears, so change it.
- Never copy rulebook text into the campaign. Write the rules in your own words.
- Give every exit its minutes (\`--exit place:minutes\`): \`move\` and \`travel\` run the clock by them, and \`travel\` refuses a leg without a time. Travel modes go in \`bardo.json\`: \`"travel": {"modes": {"foot": 1, "horse": 0.5}}\` multiplies the minutes.
- After editing a file by hand, run \`bardo check\`; \`bardo check --accept\` adopts the edit. Files that were already there before Bardo's first change (a copied example, files you wrote first) are adopted as they are by that first change; only later edits count as hand edits.
- Use \`bardo check --gm\` when you need to repair files: it shows real file paths and names, where the party view of \`check\` shows a path with a hidden name replaced (\`npcs/a hooded pilgrim.md\`). Never paste its output to the player.`;
};

const growth = `## Advancement and character creation by rule

Bardo holds no rulebook text. Write the campaign's rules for how characters grow and how they are made from the player's rulebook, in your own words, as files in \`rules/\`, then run \`bardo check --accept\`: \`bardo check\` names any line that does not read (\`BAD_RULE\`). Show the player the file and ask whether it matches their book.

- The advancement rule, one per campaign, in \`rules/<id>.md\`:

  \`\`\`
  ---
  bardo: advancement
  id: advancement
  experience: xp
  level: level
  spend: false
  levels:
    - 2 at 300: counter hp_max +6; counter hp +6; stat str +1; ability second-wind "Second Wind"
    - 3 at 900: counter hp_max +6; counter hp +6
  ---
  How characters grow, in your own words.
  \`\`\`

  \`experience\` and \`level\` name the counters (default \`xp\` and \`level\`); a character with no level counter stands one below the first level listed. Each level is one more than the last, at more experience than the last (at most 30). A level gives 1 to 12 gains, separated by \`;\`: \`counter <name> +n|-n|=n\` (counter maxima such as \`hp_max\` too), \`stat <name> +n|-n|=n\` (a number fact), and \`ability <key> "<name>"\`, kept as the fact \`ability.<key>\`. \`spend: true\` takes the threshold off the experience at each advance; without it experience is a running total.
- \`bardo xp <character> <n> --reason "<why>"\` adds experience as the rules give it. It is a counter change, so it shows as any counter does: a party character's to the party, an NPC's to you alone. \`bardo advance <character>\` applies the next level once its threshold is met, as one event, and says exactly what changed; short of it, \`NOT_ENOUGH_XP\` says how much is left, and at the top \`TOP_LEVEL\`. An NPC's experience and level are yours, and so are a secret counter's values (a counter also under \`secret:\`): then the refusal says only that it cannot advance yet, and \`--gm-reply\` gives the numbers (never show that to the player). An advance keeps a secret counter secret, as \`bardo counter\` does: every view reads only that it changed. \`bardo undo\` takes either back. A party character's experience, level and abilities are the party's; an NPC's counters (experience, level, the counters a level gives) are yours, and its stats and abilities show to those with it, as facts do. Without an advancement rule, both refuse \`NO_ADVANCEMENT_RULE\`.
- A creation rule, in \`rules/<id>.md\`:

  \`\`\`
  ---
  bardo: creation
  id: creation
  assign: true
  points: 27
  costs: 8=0, 9=1, 10=2, 11=3, 12=4, 13=5, 14=7, 15=9
  stats:
    - str: 4d6kh3
    - dex: 4d6kh3
    - cha: 8..15
  counters:
    - hp: 10
    - xp: 0
  facts:
    - role: "adventurer"
  ---
  How characters are made, in your own words.
  \`\`\`

  Each stat is rolled (\`<stat>: <dice>\`) or bought (\`<stat>: <min>..<max>\`). Bought stats share the \`points\` budget; each step above the minimum costs one point, or what \`costs\` says for each value. \`assign: true\` lets the player place the rolled values among the rolled stats. \`counters\` and \`facts\` are what every character starts with.
- \`bardo create <id> "<name>" [--by-rule <rule>] [--assign <stat>=<value>]... [--at <place>] [--text "<description>"]\` makes a party character by it: Bardo rolls each rolled stat (logged dice, which \`bardo history --rolls\` shows; a character made again after an undo is a re-roll, flagged \`REROLL\`) and checks the buy (\`BAD_POINT_BUY\`). \`--assign\` names the bought values. Show the player every roll and value. When the rule says \`assign: true\`, ask where each rolled value goes, then \`bardo create <id> --assign <stat>=<value> ...\`: together they must be exactly the values rolled (\`NOT_PLACEABLE\`). \`bardo add character\` still makes a character by hand.`;

const facts = `## Facts and things

- \`bardo record\` is for what happened, \`bardo learn\` for what one character comes to know, and \`bardo set <id> key=value...\` for a fact of a character, NPC, place or thing that changes (a mood, a role, a door now locked). \`--secret\` sets secret facts, \`--reveal <key>\` brings a secret into the open, \`--unset <key>\` removes a fact, and \`--reason\` says why. Values follow the rules of \`bardo add\`: a secret value needs at least 2 characters.
- Whoever is at the entity's place sees the change (for a thing, where it lies or where its carrier is); \`--gm\` lets nobody see it, and a secret change is seen by nobody. The others keep what they knew: a character's sheet shows the value it last saw until it sees a change or is told of it (\`bardo learn <who> "<sentence>" --secret <id>:<key>\` teaches the value now, of an open fact too). A \`set\` they see to the value the fact already holds shows it to them as a change from what they believed; one to what they believe already shows them nothing. When a \`set\` the party is there for shows them no change (it changes nothing, or only the truth or a secret, or unsets a fact none of them knows of), it answers \`Unchanged as far as the party knows\`, whatever it did: \`bardo history --gm\` shows whether the truth changed. Those who see a secret revealed learn it; a reveal nobody sees keeps it \`[hidden]\`.
- Use \`bardo give <thing> --to <character|npc|place>\` for anything that changes hands or is put down, never \`set\` or an edit of \`at:\`; \`bardo move\` moves people, not things. Giver and receiver must be at the same place (\`NOT_TOGETHER\`) unless \`--force --reason "<why>"\`. Those there learn it.
- A thing may be a stack: \`bardo add thing "Torch" --quantity 3\` (\`quantity:\` in its file; 1 when absent), and sheets show \`3 × Torch\`. \`--count <n>\` hands over part of one: the part becomes a new thing with an id made of its own and the event that split it (\`torch-e12\`), or joins the one stack just like it the receiver already has: alike in truth, and in what the party and the witnesses believe of its facts, its name and its secrets (two or more such stacks, and it becomes a new thing). A whole stack changes hands as it is.`;

const gear = `## Containers, equipment and value

- A **container** is a thing with a capacity: \`bardo add thing "Backpack" --at wren --capacity 6\` (\`capacity:\` in its file). It holds that many things, a stack counting by its count. \`bardo give <thing> --into <container>\` puts a thing in, \`bardo give <thing> --out-of <container>\` takes it out to whoever holds the container (or where it lies; \`--to\` says otherwise), and \`bardo add thing "<name>" --at <container>\` makes one inside. Things nest at most four containers deep; a thing never goes inside itself (\`CONTAINER_LOOP\`), nor into a full one (\`CONTAINER_FULL\`).
- A container is **closed** while it has the condition \`closed\`: \`bardo condition <container> add closed\`, and \`remove closed\` opens it. Nothing goes in or out of a closed one (\`CONTAINER_CLOSED\`). What a closed container holds is perceived by its carrier alone, or by nobody when it lies at a place: those beside Wren see her pack, not the letter in it, and her own sheet lists it. An open chest at a place shows what it holds to those there. Hide a thing in a closed chest to keep it out of every player view until someone opens it in front of them.
- \`bardo equip <character> <thing> [--slot <slot>]\` wears a thing they carry in hand, or holds it ready; \`bardo unequip <character> <thing>\` puts it away. Slots are free names you take from the game's rules (\`hand\`, \`body\`); there are none by default, and a slot holds one thing (\`SLOT_TAKEN\`). Giving a thing away takes it off. A character's sheet shows what they carry, what is in each container, and what is equipped.
- A thing's **value** is its fact \`value\`, a whole number of the base currency's smallest coin (the world pack's first currency): \`bardo set <thing> value=40\`. A sheet shows it only as the party knows it: \`--gm\` changes it in secret, \`--secret\` keeps it hidden until \`bardo learn <who> "<sentence>" --secret <thing>:value\`.
- \`bardo thing <id>\` lists who held a thing and where it went, as the view saw it, and where it is now if the view perceives it.
- In setup, closing or opening a container (\`bardo condition <container> add closed\`) and setting the value or rarity of a thing a party character carries are building: prepare the hidden chest and the starting gear before the first scene.
- An id Bardo makes (a split, a bought stack, a rolled item, a clock without \`--id\`) is the name and the event that made it, \`torch-e12\`; ids you type never end in \`-e<number>\`.`;

const tables = `## Tables

- When the campaign has a table that fits the moment (an encounter, a rumour, loot, the weather), roll on it instead of inventing: \`bardo table roll <id> --reason "<why>"\`. \`bardo table\` lists the tables, \`bardo table show <id>\` shows one. Narrate the entry it gives. Like any roll, never roll again for a result you like better: undo voids the roll, and \`history\` and \`check\` flag a re-roll. \`--count <n>\` rolls several at once; \`--who <character>\` names who it is rolled for.
- Write the campaign's own tables from its setting or rulebook, in your own words, never copied text: \`bardo table add <id> --name "<name>" [--dice 2d6] --entry "2-4: <text>" --entry ...\`, or write \`tables/<id>.md\` yourself and run \`bardo check --accept\`. A table file has a header (\`bardo: table\`, \`id\`, \`name\`, and optionally \`dice: 2d6\`, \`d66\` or \`1d100\`, and \`gm: true\`) and one entry per line starting with \`- \`. With \`dice:\` each entry starts with the totals it covers (\`- 2-4: <text>\`, \`- 7: <text>\`), and together they cover every total exactly once; without it, entries are picked by weight (\`- 3: <text>\` is three times as likely as an entry without one). An entry may roll dice (\`{1d4} wolves\`) and another table (\`{table:weather}\`), at most 4 tables deep and never in a loop. One event makes at most 200 rolls, its inline dice, named tables and an oracle twist included, and Bardo counts the most a roll could make before it rolls: a table one roll of which could pass that is refused, one that must keep \`--count\` low warns \`TABLE_COUNT_LIMITED\` with the largest count it takes, and the oracle refuses a question while its two inspiration tables together could pass it. \`bardo check\` reports a table that does not read, names a table that does not, or could pass the cap, and the oracle's inspiration tables when together they could.
- Bardo ships a few starter tables of its own, genre-neutral: \`starter:inspiration-action\`, \`starter:inspiration-subject\`, \`starter:npc-trait\`, \`starter:complication\` and \`starter:place-detail\`. \`bardo table add <id> --from starter:<name>\` copies one into the campaign; then edit the copy to fit the setting.
- A table for hidden material (what lies behind the door, a plot twist) is GM-only: \`gm: true\` (\`bardo table add ... --gm\`). It rolls and shows only with \`--gm\`, and no player view shows what it gives; never show that output to the player. A table the player may see never names a GM-only table. Player views call it only "a GM-only table", never by its id, but the player can see the commands you run: give a secret table an id that gives nothing away (\`cause\`, not \`mayor-poisoned-the-well\`).`;

const time = `## Time

- Advance the clock when meaningful time passes: \`bardo time advance 2h --reason "<what fills it>"\` (\`30m\`, \`2h\`, \`3d\`, \`1d4h\`). The reason is for you alone: no player view shows it, and every one reads \`Time passed: <span>, to <clock>\`, so narrate the time passing yourself. \`bardo time\` shows the time.
- Schedule what the world will act on: \`bardo time schedule "<what happens>" --in 2h --at <place>\`. When the clock passes that time, it fires: whoever is at the place then witnesses it, and learns it; the party's replies list it only when one of them is there. \`--gm\` makes it GM-only: nobody witnesses it, and when it fires the party's replies say nothing of it, not even that something fired. To see it fire, add \`--gm-reply\` to \`time advance\`, \`move\`, \`travel\` or \`fight turn\` (that reply is then the GM view: never show it to the player), or read \`bardo brief --gm\`, which lists the GM-only consequences that fired since the session began. \`bardo time schedule --list\` (\`--gm\` for all) and \`--cancel <id>\` manage them; cancelling a GM-only one takes \`--cancel <id> --gm\` (its reply is the GM view), and without \`--gm\` it is refused as an unknown id is (\`UNKNOWN_CONSEQUENCE\`). GM-only consequences are a schedule of their own, so the party's never shows a trace of them: their ids are \`g1\`, \`g2\` (the public ones \`c1\`, \`c2\`), and each schedule has its own limits. At most 1000 public and 1000 GM-only ones can be pending. Everything due fires in the same advance, in time order, each with whoever is there at its own minute: nothing waits for a later one. When more than 10 fire, the reply lists the first 10 and counts the rest; \`--json\` and \`bardo history --gm\` have every one.
- Something that happens again and again: \`bardo time schedule "<what happens>" --in 1d --every 7d [--until <date>] [--count <n>]\` fires first after \`--in\`, then every \`--every\`, until the date or the number of times, or for good until you cancel it. Each time it fires as a one-off would, with whoever is there then as witnesses, and \`--gm\` works as for a one-off. In one advance each schedule fires its recurring ones' times one by one up to 100; the rest of each one's times in that advance are summed into one firing at the last of them (\`Fired c3 40 more times, the last at …\`), which its witnesses then learn as \`<what happens> (40 times)\`. It counts as one pending consequence.
- A long jump: \`bardo time advance\` goes up to 3650 days in one event (\`bardo time advance 400d\`), or \`--until <date>\` (as the clock prints it, \`14 Sowing year 413 08:00\`, or \`day 40\`; without a year, the next such date) or \`--until <consequence id>\` (to when it next fires; a GM-only one only with \`--gm-reply\`, and without it an unknown id). Everything scheduled on the way fires in time order, and \`bardo undo\` takes the whole jump back at once.
- A condition can last a while: \`bardo condition <id> add <name> --for 10m\` (\`2h\`, \`3d\` on the clock, or \`2r\` for rounds of the running fight, which needs the combat module and a holder that takes part in the fight: a character or NPC in it, a place where someone in it stands, or a thing at such a place, lying there or carried by someone there, or carried by someone in it). Where the party's views show a fight the holder takes no part in, it refuses \`NOT_IN_FIGHT\` and says what would bring it in; where they show no fight, it refuses \`NO_FIGHT\` in the same words whether none runs or one runs out of their sight. A duration in rounds belongs to the fight: it ends with its rounds, with the fight, or in the event that takes its holder out of it (a person leaves the fight or is defeated; a thing is no longer at a place where someone in the fight stands, nor carried by someone in it: someone outside the fight carries it away or is given it elsewhere, the one carrying it leaves the fight while standing elsewhere, or the last one in the fight where it lies walks off; no one in the fight stands at a place any more), which says so to those who see the holder. A reply says why each ended: \`(its time ran out)\`, \`(out of the fight)\` or \`(the fight ended)\`. It ends by itself in the event that moves the clock past its end (\`time advance\`, \`move\`, \`travel\`, a round), which says so; \`bardo undo\` of that event brings it back. A condition added without \`--for\` lasts until it is removed. Adding it again with \`--for\` sets its duration anew. \`condition add\` without \`--for\`, like a rule's \`gains <name>\` without \`for\`, keeps the time a condition has left; a rule's \`gains <name> for 10m\` sets it anew, unless the holder has it already with no end, which it keeps. To make a timed condition last until it is removed, remove it, then add it again. \`bardo scene\` shows the time each has left. Removing one by hand still works. A defeat (\`fight settings --defeat\`) makes \`defeated\` last until it is removed, even one that had a duration. One holder has at most ${MAX_CONDITIONS} conditions, and at most ${MAX_TIMERS} conditions have a duration at once (\`TOO_LARGE\`). These limits count every condition and timer in the truth, the hidden ones a \`--gm\` change made too, so near them a refusal the player sees can come from a hidden condition.
- Move characters with \`bardo move <ids...> --to <place>\` (one exit) or \`bardo travel <ids...> --to <place> [--by <mode>]\` (the shortest route). Never edit \`at:\` by hand. \`move --force --reason "<why>"\` is for story fiat (a teleport); it is flagged in history, and a party character's forced move shows your reason to the party, as their forced \`give\` and \`fight join\` do: write only what they may know. A move or journey no party character goes on replies with only what the party saw of it (\`Hollis leaves.\`, time passing, or nothing), never where to, by what way or why; add \`--gm-reply\` for the whole reply.
- The ways between places are exits: \`bardo exit <from> <to> --minutes <n> [--both]\` adds or changes one (\`--both\` the way back too, \`--remove\` takes it away), and those where it leaves from see it. \`bardo route <ids...> --to <place> [--by <mode>]\` plans a journey without making it: its legs and how long each takes.
- When someone outside the party sets out from or arrives where a party member is, the party's views read only a \`move\` line, \`<name> leaves.\` or \`<name> arrives.\`, as they know that one, whether it was a move or a journey, and, when it ran the clock, the same \`Time passed: <span>, to <clock>\` line that \`time advance\` leaves in their history: never where they came from or went, the route and its legs, or your \`--reason\`. Only a place a party member went to counts as visited. Your \`--reason\` on anything about people outside the party (a check between NPCs, a telling, a \`fight start\` of NPCs alone, a \`fight join\` or \`fight leave\` of an NPC, a \`give\`, a \`move\`) is for you alone: no player view shows it, and a forced one reads \`[forced]\`. The forced reasons the party does read are those on an event about a party character: a forced \`move\` or \`give\` of one of them, or a forced \`fight start\` or \`fight join\` with one of them in it, shows your \`--reason\` in their views (\`[forced: <why>]\`), so write there only what they may know. Every other forced reason, and that of every forced roll or check, whoever it is about, is yours alone. What an NPC carries is theirs to see: a \`counter\`, \`condition\` or \`set\` of it reaches no one else, and no player view shows it. Moving or sending an NPC runs the one clock for everyone: where no party member sees it, the party's views read it exactly as \`bardo time advance\` of the same span (\`Time passed: 20m, to …\`), with what ended in front of them, and so does a round of a fight they do not see. To move someone off-screen without spending the party's time, use \`move --force --reason\`.`;

const people = `## People

- Give a person a profile when they first matter, and play them by it: \`bardo profile <id> --personality "<manner>" --motive "<what drives them>" --goal "<what they want>" --fear "<what they fear>" --voice "<how they sound>"\` (each field one line, up to 300 characters; \`--clear <field>\` removes one). An NPC's profile is yours alone: \`bardo profile <id> --gm\`, \`bardo scene --gm\` and \`bardo brief --gm\` show it, and no player view does. The party learns about a person through what they see and are told (facts, \`learn\`, \`tell\`), never from the profile. A party character's profile is the player's own notes on how they play them, and the party's to read. A profile has no secret form, so a change takes no \`--gm\` (\`--gm-reply\` shows your whole reply). \`bardo check --gm\` asks for a profile (\`NO_PROFILE\`) once an NPC is in 10 events without one.
- A bond is how someone feels about someone, on a fixed scale: hostile, unfriendly, wary, neutral, friendly, loyal, devoted. Change it when the fiction does, with a reason, and name the attitude: \`bardo bond <holder> <toward> wary --reason "an old debt" --note "owes her 30 coins"\`. The party reads the word you name, which tells them nothing of a secret one. A step (\`+1\`, \`-1\`) moves the bond from where it truly stands, so it would show the party a secret attitude: it is for a \`--gm\` change alone, and without \`--gm\` it is refused (\`BAD_ATTITUDE\`). A \`--gm\` step past the end of the scale records nothing. \`party\` names the whole party. A bond runs one way: Wren's toward Ide is not Ide's toward Wren. Set the bonds the party starts with during setup.
- A bond is a fact of its holder, and the party believes it as it believes any fact: whoever is with the holder sees it change; \`--gm\` changes it unseen, and every view keeps what it knew; \`learn --secret <holder>:relationship.<toward>\` and \`learn --believes\` work on it as on any fact. A change the party sees shows the attitude you name, the truth from then on. A party character's own bonds are the party's, but a \`--gm\` change. The reason shows to the party when the bond is held by or toward one of them, or toward the party; an NPC's reason is yours.
- \`bardo bond <holder>\` lists their bonds as the view knows them (\`--as <character>\`, \`--gm\` the truth); scenes show the people present with their bonds toward the party first, the sheets each character's bonds, and the brief the bonds of the people present toward the party.`;

const clocks = `## Progress clocks

- A clock counts toward something that will happen when it is full: \`bardo clock add "The ritual completes" 6 [--quest <q>] [--faction <f>] [--thread <t>]\` (2 to 12 segments). Tick it when the fiction moves it: \`bardo clock tick <id> [n] --reason "<why>"\` (\`-1\` takes one back). The tick that fills it says so, once; a full clock refuses another tick until you take it back or remove it (\`bardo clock remove <id>\`). When it fills, let what it counted toward happen.
- A countdown runs with time: \`bardo clock add "The ritual completes" 6 --every 1d\` ticks one segment for each day that passes (\`time advance\`, \`move\`, \`travel\` and fight rounds), so the ritual completes in six days whether or not the party arrives. Every clock due ticks in the advance, as many segments as spans passed. The replies list what ticked beside what fired.
- A clock without \`--gm\` is public: the party sees its name and value, as it sees a party character's counter, but a \`--gm\` tick, after which it keeps the value it last saw. The next tick it sees shows it the true value, as a counter's next change does, and that includes a tick made by time passing (\`--every\`): a \`--gm\` tick of a public countdown shows at its next tick. To speed a countdown up in secret, give it a \`--gm\` clock of its own. A \`--gm\` clock is yours alone, as a \`--gm\` thread is: no player view shows it, counts it or changes for it, and \`bardo clock --gm\` and \`bardo brief --gm\` list it. \`learn --secret <clock>:progress\` tells a character a public clock's true value.
- \`bardo clock\` lists the clocks near full first, \`bardo clock show <id>\` one; a clock attached to a quest, a faction or a thread shows with it in the views that see both. \`bardo check --gm\` warns of a clock full for seven days with nothing done (\`CLOCK_STALE\`), of one whose quest, faction or thread is gone (\`CLOCK_DETACHED\`), and of one whose id an entity holds too (\`CLOCK_ID_CLASH\`, from an older campaign or a file made by hand). A clock and an entity never share an id: \`clock add\` and \`add\` refuse one the other holds (\`ID_TAKEN\`).
- A faction's scheme is a clock attached to it: \`bardo clock add "The Red Hand takes the docks" 8 --faction red-hand --every 2d --gm\`.`;

const MODULE_GUIDES: Readonly<Record<string, ModuleGuide>> = {
  world: {
    topic: `\`bardo world\`, \`bardo world seed\`, the world pack, routines`,
    sections: [
      `## The world

- Run \`bardo world seed\` only when the player wants a generated world; a campaign without one works as it is. It fills blanks only: settlements and sites become places (\`places/<id>.md\`, with exits and their minutes), and the world map, its history and its markets go to \`rules/world/\`. Of the files already there it changes only these, and only by adding to them: this world's own places (the ones \`rules/world/geography.md\` lists) gain exits when the world grows, each \`--join\` target gains the road's exit, \`--routines\` adds a routine to each NPC that has none, \`bardo.json\` gains the seed, and the world files in \`rules/world/\` gain the new records. Any other file at a path or id it would generate is a conflict: it refuses (\`WORLD_CONFLICT\`), lists the paths and changes nothing. \`bardo undo\` removes exactly what it made. \`--regions <n>\` sets how many regions (at most 200 files per run), \`--join <place>\` links a place you made to the generated world by road, and \`--routines\` gives every NPC without one a daily routine.
- The world's words are in \`rules/world/pack.json\`: names, terrains, goods and prices, weather, festivals, eras, the moon and the calendar's names, and the world's structure (each optional, the fantasy words when left out): \`places\` (place kinds, each filling a level: region, subregion, settlement, landmark), \`routes\` (kinds of way, with the roles they fill and their pace and weather factors), \`climates\`, \`history\` (event kinds and their roles), \`moons\`, \`lands\`, \`polities\` and \`faiths\` (their words, titles and name forms). \`bardo world pack use default\`, \`neutral\` or \`starfaring\` (systems, worlds and belts, stations; burns, lanes and jumps; polities and creeds) copies a built-in pack; adapt it to the campaign's genre (any setting, from sci-fi to modern) before seeding by editing the JSON directly with your file-editing tool (never with a script), and run \`bardo check\` after editing it. Set the pack before \`bardo world seed\`: the generated files keep the words they were made with. A pack chosen after the seed keeps the goods and terrains the world already uses, but the world cannot grow under other names (\`PACK_IN_USE\`); to re-word a seeded world, \`bardo undo\` the seed, set the pack, and seed again.
- A world seeded now is a deep world (\`"version": 2\` in \`bardo.json\`'s \`world\`): continents, islands and seas; regions that border several others and are linked by sea, not a chain; terrain from latitude and height; polities (the pack's word, "kingdom" by default) with borders over regions, a seat, a ruler and relations; faiths with a deity or principle, tenets, holy places and a feast on the festival calendar; peoples with a homeland and the regions they spread to; and a history dated on the calendar, in its eras, with wars, faiths founded and migrations. They are in \`rules/world/atlas.md\`, which is the GM's alone: never show it, or read it out, to the player. \`bardo world --gm\` lists them with the chokepoints. With the factions module on, each polity is a faction (\`factions/<id>.md\`, with an id that names nothing), so reputation and clocks work; the party knows of none until a character learns of it. Their relations stay in the atlas: when one matters to the story, set it as a bond with \`bardo bond <polity> <other> <attitude> --gm\` (or without \`--gm\` when the party witnesses it), and \`bardo world --gm\` shows that bond in the atlas's place. A faith's feast shows to the party only where the faith is practised (the region's polity follows it, or a holy place the party has been to); the GM's \`world --gm\` reads every one. A world seeded before keeps the way it was made, and grows that way.
- A deep world's exits name their kind of way: \`- port: 240 way=jump\` (road, trail and river may stand bare). \`bardo exit ... --kind\` takes the pack's kinds, and \`check\` warns \`UNKNOWN_WAY_KIND\` for one the pack's routes lack.
- \`bardo world npc <polity> [--id] [--shown-as]\` makes a polity's ruler at its seat when the story needs them; \`bardo world npc <faith> [--at <place>]\` makes one of its clergy at its first holy place or \`--at\`. Each is named by the people of the region they are born in, and is an \`add\` (\`bardo undo\` takes it back).
- An NPC with a routine is where its routine says at the current time: \`bardo world routine <npc> --home <place> --slot "08:00-18:00 <place>" --slot "18:00-22:00 <place> Moonday, Restday"\`. In a slot it is at the slot's place. Outside every slot it is at its routine's \`home\`, or at its \`at:\` when that home is no place; \`pinned: true\` wins over both and keeps it at its \`at:\`. Scenes, witnesses and \`fight start\` follow it (\`fight start\` refuses \`NOT_HERE\` for a combatant who is elsewhere; \`--force --reason\` overrides). \`bardo move\` of such an NPC pins it (\`pinned: true\`) where it went; \`bardo world routine <npc> --resume\` sends it back to its day.
- \`bardo scene\` and \`bardo time\` add a world line for the party's place: today's weather, a festival, the market's prices, and who is there by routine. \`bardo world\` shows what is local to the party: the date, the weather, festival and prices here, and news from places the party has been. Use them as material for narration; Bardo computes them and never stores them.
- \`bardo world --gm\` is the full report (regions, settlements, routes, history by era, every market, a forecast and where every NPC is). Use it to prepare; never show it to the player.`,
    ],
    rows: [
      `| \`bardo world [--gm]\` | The world here and now, as the party knows it; \`--gm\` the full report (never show it to the player). |`,
      `| \`bardo world seed [--regions <n>] [--seed <hex>] [--join <place>]... [--routines]\` | Fill the world's blanks from its seed, only when the player wants a generated world. |`,
      `| \`bardo world pack use default\\|neutral\\|starfaring\` | Copy a built-in world pack into \`rules/world/pack.json\`. |`,
      `| \`bardo world npc <polity\\|faith> [--at <place>] [--id <id>] [--shown-as <text>]\` | Make a deep world's ruler or clergy, named by the people of their region. |`,
      `| \`bardo world routine <npc> --home <place> --slot "<from>-<to> <place> [weekdays]"...\` / \`--resume\` | Give an NPC a daily routine; let a pinned NPC keep to it again. |`,
    ],
    builds: "`world`, ",
    buildWith: "`bardo world`, ",
    setupNote:
      " `bardo world routine` is building too: the clock does not run in setup, so a routine only places an NPC where its day puts it, as `add --at` does.",
    setupSentence:
      " The peoples, their sounds and their name forms are in `rules/world/pack.json`; adapt them to the campaign's genre with the rest of the pack.",
  },
  calendar: {
    topic: `dates and the calendar file`,
    sections: [
      `## Calendar

- The calendar is \`rules/world/calendar.md\` (hours per day, start date, months, weekdays; see the example campaign). The clock, scenes and schedules show dates from it. Without the file, time shows as \`Day N, HH:MM\`.`,
    ],
    rows: [],
  },
  combat: {
    topic: `a fight starts: \`bardo fight\``,
    sections: [
      `## No combat rules

\`bardo.json\` \`"combat"\` names the rule fights use, \`"none"\` when the system has no combat rules, or \`null\` when nobody has decided. When it is \`null\` and a fight begins, ask the player how they want to resolve fights before you start one.`,
      `## Fights

- \`bardo fight start <ids...> --initiative <dice>\` (or \`--order a,b,c\`), then \`bardo fight turn\` after each combatant acts, \`bardo fight join <id>\` and \`bardo fight leave <id> --reason "<why>"\` for arrivals, the defeated and the fled, and \`bardo fight end\`. A newcomer joins where someone still in the fight stands, or \`fight join\` refuses \`NOT_HERE\` as \`fight start\` does: move them there first, or \`--force --reason\` for story fiat. \`bardo fight\` shows whose turn it is. \`fight turn --note "<what happened>"\` and \`fight end --note\` are not yours alone: everyone who sees the fight reads them, so write only what they saw happen. The party's views count a fight's rounds and turns from what they were shown alone: a fight they walk in on is in its first round to them, rounds that ran while none of them perceived it count for nothing, and their round goes up when what they saw tells them a new one began (they see the turn pass into a new round, or come back to find it with someone earlier in the order than the last turn they saw). After leaves and joins again that they did not see, their count can differ from the fight's own by a round, ahead or behind: that is what they saw, not a fault. A line they read keeps the count it had, after an undo too; \`bardo fight --gm\` and \`history --gm\` keep the fight's own count. A fight none of the party is in or stands at is no fight in their views: there \`bardo fight\` answers \`NO_FIGHT\`, the brief shows none, and no player view shows its start, turns or end; \`bardo fight --gm\` shows it. Only one fight runs at a time, so while one runs, \`fight start\` refuses \`FIGHT_ACTIVE\`, which only says a fight runs: that refusal and the commands you run on a fight the party does not see are yours, so never show them to the player.
- \`bardo fight start --side <name>:<id,id> --side <name>:<id,id>\` gives the fight sides (every combatant on one); without \`--side\` it has none. A newcomer joins one with \`bardo fight join <id> --side <name>\`. When only one side has anyone left in the fight, \`bardo fight\` says so and warns \`ONE_SIDE_LEFT\`: end it with \`bardo fight end\` when the story agrees; Bardo never ends it by itself.
- \`bardo fight settings --round 6s --defeat "hp<=0"\` (\`--rule <id|none>\`; \`none\` clears a part; alone it shows them) sets how fights go, in \`bardo.json\` \`"combat"\`: \`{"rule": "<rule id or none>", "round": "6s", "defeat": "hp<=0"}\`, each part optional. Set them from the game's rules, with the player, during session zero or before the first fight. With \`round\` (seconds or minutes, up to an hour) every new round runs the clock on by that much in its \`fight turn\`, so what is scheduled fires and clock conditions end on the way. A condition lasting rounds ends when the round its duration names begins (\`for 2r\` added in round 3 ends as round 5 begins), and every one ends with the fight. It belongs to the fight: when its holder stops taking part in it (a person leaves with \`fight leave\` or is defeated, a thing no longer at a place where someone in the fight stands, nor carried by anyone in it, a place no one in the fight stands at any more), every condition lasting rounds it holds ends in that same event, and \`bardo undo\` of the event brings them back. With \`defeat\`, a combatant whose counter a check's effect or \`bardo counter\` brings to that value or below is marked \`defeated\` and taken out of the fight in the same event; without it nothing happens by itself. The mark stays after the fight: one at or below that value, or still marked, cannot start or join a fight (\`ALREADY_DEFEATED\`) until healed with \`bardo counter\` and the mark removed with \`bardo condition <id> remove defeated\`. \`bardo fight end\` tallies the checks, and what their effects dealt and took for each combatant. Each of the party's views counts only what it saw: a hit as dealt and taken where it perceived both, as taken alone where it perceived only the one hit; and its \`bardo fight\` shows someone out of the fight only when it saw them leave or fall.
- Resolve each exchange with the approved combat rule (\`bardo roll --check <rule> --who <id> --target <id>\`). When the rule states its effects, Bardo applies them: never apply them again by hand. When it does not, apply the result with \`bardo counter <id> hp -3 --reason "<rule>"\` and \`bardo condition <id> add prone\`, only as the approved rule says: Bardo decides what a hit does only through the effects the player approved. Damage applied by hand to an NPC (\`bardo counter\`) is invisible to the party, so the same check made again reads as a re-roll to them: prefer a rule's effects, or \`bardo record\` what the hit did before the next check, or give the next check a \`--label\` the party sees (\`--label "second exchange"\`). A new \`--reason\` is not enough for a check between NPCs: the party never sees your reason. A \`bardo fight join\` that brings back someone a check took out is no new situation either: the same check again is flagged \`REROLL\`.`,
    ],
    rows: [
      `| \`bardo fight start <ids...> [--side <name>:<ids>]... [--order\\|--initiative]\` / \`turn [--note] [--gm-reply]\\|join [--side] [--reason] [--force --reason]\\|leave\\|end [--note]\` / \`bardo fight [--gm]\` | Track a fight's turn order, sides and rounds; the tally at the end. |`,
      `| \`bardo fight settings [--rule <id\\|none>] [--round <6s\\|none>] [--defeat <"hp<=0"\\|none>]\` | Show or set how fights go: the combat rule, a round's length on the clock, the defeat rule. |`,
    ],
    plays: "`fight`, ",
  },
  factions: {
    topic: `factions, membership, spies, reputation: \`bardo faction\``,
    sections: [
      `## Factions

- A faction is the world's: a guild, a cult, a house, a crown. Add one with \`bardo add faction "<name>"\` when it matters to the story; \`--gm\` adds one the party has not heard of, which no player view shows until they learn of it (\`bardo learn <character> "<what they heard>" --name <faction>\`). A faction stands nowhere: it has no place, is never present and witnesses nothing.
- Give it a profile as you would a person: \`bardo profile <faction> --goal "<what it works toward>" --resources "<what it has>" --methods "<how it acts>"\`. It is yours alone.
- Membership: \`bardo faction join <faction> <member> [--rank "<rank>"]\` and \`bardo faction leave <faction> <member>\`. Whoever is with the member sees it. A spy is a secret member: \`bardo faction join <faction> <member> --gm\`. Every player view reads a spy exactly as someone who is no member, until a character learns it: \`bardo learn <character> "<how they found out>" --secret <member>:relationship.<faction>.member\`. \`faction leave\` of someone who is no member refuses \`NOT_A_MEMBER\`, and whether they are can be your secret, so that refusal is yours: never show it to the player.
- Reputation is a faction's bond toward a character, or toward the whole party (\`party\`): \`bardo bond <faction> party hostile --reason "<why>"\`. A faction stands nowhere, so word gets around: a change without \`--gm\` is known to the party at once (tell them how they hear of it), and one with \`--gm\` is the faction's secret until they learn it. Bonds between factions are the same: \`bardo bond <faction> <faction> unfriendly\`.
- \`bardo faction\` lists the factions the party knows of and their reputation; \`bardo faction show <id>\` one with its members, reputation and bonds (\`--gm\`: the truth and its profile, never to the player).`,
    ],
    rows: [
      `| \`bardo add faction "<name>" [--id <id>] [--gm]\` | A faction: the world's, standing nowhere (\`--gm\`: one the party has not heard of). |`,
      `| \`bardo faction [--as <character> \\| --gm]\` / \`bardo faction show <id>\` | The factions the view knows of and their reputation; one with its members and bonds. |`,
      `| \`bardo faction join <faction> <member> [--rank "<rank>"] [--gm] [--gm-reply]\` | Someone joins a faction; whoever is with them sees it; \`--gm\` makes a secret member (a spy). |`,
      `| \`bardo faction leave <faction> <member> [--gm] [--gm-reply]\` | Someone leaves a faction; \`--gm\`: nobody sees it. |`,
    ],
    plays: "",
  },
  players: {
    topic: `more than one person plays: \`bardo player\`, \`bardo spotlight\`, \`bardo handout\``,
    sections: [
      `## Several players

- When more than one person plays, seat each of them: \`bardo player add "<name>" --plays <character>\` (a player may play several characters; a character has one player). \`bardo player\` lists them, and \`bardo player remove "<name>"\` unseats one. A player's name is table information, not a game entity: the views of the story (history, scene, the sheets, search, recaps) never print it. Only \`bardo player\`, \`bardo spotlight\`, the brief's spotlight and a handout's path name a player. History reads only that a player joined or left, playing which characters.
- Several players share one screen and one GM: speak to each through their characters, and give the quiet one room. \`bardo spotlight\` counts each player's characters' actions this session (their rolls and checks, moves, gives and tellings), as the party saw them, so nothing only you know counts; the brief shows it too. When it names someone who has had the least, give their character the next moment, and ask them directly what they do.
- A handout is for one player alone: \`bardo handout "<player>" "<text>"\` (or \`--file <path>\`) writes it to \`handouts/<player>/<n>.md\` and teaches it to that player's characters, who now know it. The file is shown as it is, so a handout that holds a secret value or a name the party has not learned is refused (\`HANDOUT_REVEALS\`): write it without them, or teach them first with \`bardo learn\`. Show that file to that player only. Every other view reads only that a handout was given, never its text, the party's view (\`search\`, \`brief\`, \`scene\` without \`--as\`) included, so never read it aloud to the table.`,
    ],
    rows: [
      `| \`bardo player\` / \`bardo player add "<name>" --plays <character>...\` / \`bardo player remove "<name>"\` | The players at the table and the characters each plays. |`,
      `| \`bardo spotlight\` | Each player's actions this session, and who has had the least. |`,
      `| \`bardo handout <player> "<text>"\` / \`--file <path>\` | A handout for one player alone; their characters learn it. |`,
    ],
    plays: "`handout`, ",
    builds: "`player`, `spotlight`, ",
  },
  items: {
    topic: `rarity, durability, \`bardo item roll\``,
    sections: [
      `## Items

- **Rarity** is a thing's fact \`rarity\`, one of: common, uncommon, rare, very rare, legendary (\`bardo set <thing> rarity=rare\`). \`bardo check --gm\` warns \`BAD_RARITY\` for any other word.
- **Durability** is a thing's counter \`durability\`, with its maximum in \`durability_max\`: \`bardo add thing "Sword" --at wren --counter durability=10 --counter durability_max=10\`. With this module on it stays between 0 and its maximum, whether \`bardo counter <thing> durability -1\` or a rule's effect (\`hit: target durability -1\`, with the thing as the check's \`--target\`) changes it. At 0 the thing is **broken**: the condition \`broken\` comes in the same event, and those who perceive the thing see it; raising it above 0 mends it. \`bardo check --gm\` warns \`BROKEN_EQUIPPED\` while a broken thing is still equipped: tell the player, and \`bardo unequip\` it when it can no longer be used. Wear things down only as the game's rules say, or as the story plainly does.
- **Generating items**: \`bardo item roll <table> --to <holder>\` or \`--at <place>\` rolls a table whose every entry describes an item, \`<name>; rarity: <word>; value: <n>; durability: <n>\` (every part but the name optional, a number as itself or as one dice placeholder such as \`{2d6}\`), and makes the thing. Its dice are logged like any table roll's; \`bardo undo\` takes the thing away. Those who see the one who gets it, or are at the place, see it come and learn its rarity and value; \`--gm\` makes a roll and a thing no player view shows. An entry that describes no item refuses the roll before any die (\`BAD_ITEM_ENTRY\`). \`bardo item\` lists the tables it can roll; Bardo's own \`starter:items-trinkets\` and \`starter:items-gear\` are a start (\`bardo table add loot --from starter:items-gear\`): adapt them to the setting.
- What an item looks like, where it was found and what it is for are yours to narrate.`,
    ],
    rows: [
      `| \`bardo item roll <table> --to <holder>\\|--at <place> [--reason] [--gm] [--gm-reply]\` | Roll an item on a table whose entries describe items, and make it (logged dice; undo takes it away). |`,
      `| \`bardo item\` | The tables that describe items, which item roll can roll. |`,
    ],
    plays: "`item roll`, ",
  },
  economy: {
    topic: `money and markets: \`bardo purse\`, \`bardo pay\`, \`bardo buy\`, \`bardo sell\`, \`bardo market\``,
    sections: [
      `## Money and markets

- The world's money is in the world pack (\`rules/world/pack.json\`), \`currencies\`: each with an id, a name, its coins smallest first (each coin's \`worth\` in the smallest, the first worth 1) and its exchange rate, \`rate: [a, b]\`: a of its smallest coins are worth b of the base currency's smallest coins. The first currency is the base (thing values are in it). Each people names its currency (\`peoples.<id>.currency\`), and \`regionCurrencies\` maps a region of the seeded world to one. A market trades in its place's people's currency (its fact \`people\`), else its region's, else the base. A pack without currencies (an older one) has one, \`coin\`. Adapt them to the setting with the rest of the pack, then \`bardo check\`. The pack is the source of every rate: an edit to it takes effect at once. A rate can move as the world does: with the simulation module, the world's ticks drift it a little each day, and \`.bardo/state.json\` keeps only how far it stands off the pack's rate (\`shifts\`, per mille), which \`bardo undo\` takes back with the event that moved it; with the module off, the pack's rates stand.
- A **purse** is a character's counters \`purse.<currency>\`, an amount of that currency's smallest coin: \`bardo counter <character> purse.mark =250\` sets a starting purse, and \`+n\` adds what they find. \`bardo purse <character>\` shows it in coins. A party character's purse is the party's; an NPC's is yours. Amounts are written as a whole number of the smallest coin (\`30\`) or by coin ids (\`2g5b\`).
- \`bardo pay <from> <to> <amount> <currency>\` moves money from one purse to another in one event; the two stand together, unless \`--force --reason "<why>"\`. A purse short of it refuses \`NOT_ENOUGH_MONEY\`: for a party character's purse it says how much is missing; an NPC's purse is yours, so its refusal says only that it does not hold enough, and \`--gm-reply\` gives you the gap (never to the player). Those who see either see it paid; one of the two they do not perceive reads \`someone\`.
- \`bardo buy <character> <good> [--qty <n>]\` and \`bardo sell <character> <good|thing> [--qty <n>]\` trade at the market where the character stands (a settlement of the seeded world, \`--at\` names it), at its price today: its size, what it produces and needs, the season, news from around it and a festival. A hamlet or a village sells only what it produces (\`NOT_SOLD_HERE\`); every market buys any good. The price is in the market's currency; \`--in <currency>\` pays or is paid in another, converted at the rate, rounded up for what a buyer pays and down for what a seller is paid, so changing money never gains. Without a market price (no seeded world, a place with no market, a thing that is no good of the pack), give one: \`--price <amount>\`, in the currency paid in; \`--price\` also sets a haggled price. Buying grows the buyer's stack of the good, or makes one (its fact \`good\`); selling takes from the seller's, and a stack sold whole lies in no place. One event moves the money and the goods, so \`bardo undo\` restores both.
- \`bardo market [<settlement>]\` lists the markets the party knows and their prices: today where it stands, as they last saw them where they have been, or were told of. \`--to <other>\` shows what each good would make carried from the one market to the other (buy here, the road's stages, sell there). \`--gm\` lists every market today.
- Haggling, describing goods and deciding what a shop stocks beyond the market's list are yours: narrate them, and give the price you settle on with \`--price\`.`,
    ],
    rows: [
      `| \`bardo purse <character> [--as <character> \\| --gm]\` | A purse by currency, as the view knows it. |`,
      `| \`bardo pay <from> <to> <amount> <currency> [--force --reason] [--gm-reply]\` | Pay from one purse to another; both in one event. |`,
      `| \`bardo buy <character> <good> [--qty <n>] [--at <market>] [--price <amount>] [--in <currency>] [--gm-reply]\` / \`bardo sell <character> <good\\|thing> [...]\` | Trade at a market's price (or \`--price\`), money and goods in one event. |`,
      `| \`bardo market [<settlement>] [--to <other>] [--as <character> \\| --gm]\` | The markets the view knows and their prices. |`,
    ],
    plays: "`pay`, `buy`, `sell`, ",
  },
  languages: {
    topic: `speech in a tongue, \`bardo lang\``,
    sections: [
      `## Languages

- Each people of the world pack has a language, with words of its own sound: one for each of a few hundred common concepts, the same in every session (they grow from a seed \`bardo.json\` keeps from the first time the module is switched on, so seeding the world later changes no word). The pack's \`common\` names a common tongue too, with the id \`common\`. A people's \`tongue\` in the pack names its language in lines (\`"tongue": "Dwarvish"\`); without one it reads "the tongue of the <people>".
- For flavour, \`bardo lang <people> "<phrase>" --gm\` renders a phrase word by word: a concept the lexicon holds takes its word, a name inside a sentence stays, and any other word takes a made-up word of its own, the same each time; the English stays beside it, for you. \`bardo lang <people> --words --gm\` lists the lexicon. There is no grammar: say a word or two in the tongue, then go on in plain words.
- Who speaks what is a fact: \`bardo set <id> languages="hill, common"\` (language ids, comma-separated), and \`languages.heard="coast"\` for tongues they know of and cannot follow. Without the fact, a person speaks their people's tongue (\`bardo set <id> people=hill\`) and the common tongue; a value that is not a list of language ids adds what it names to those. An NPC's languages and people may be your secret (\`--gm\`); a party character's never are, with the module on or off: \`set\` refuses \`--gm\` and \`--secret\` on them, and \`bardo check --gm\` notes \`SECRET_TONGUE\` for one written by hand. \`bardo check\` notes \`LANGUAGE_SEED_UNFROZEN\` when the module was switched on by editing \`bardo.json\`: switch it off and on again to freeze its words. A character learns a language when the story says so: set it then.
- Speech in a language: \`bardo record "<what was said>" --in <language>\` and \`bardo tell <teller> <listener> --about <id> --in <language>\`. Only those there who speak it follow it: the others perceive that someone spoke, in which tongue if they know of it, and not a word of it; a telling in a tongue the listener does not speak teaches them nothing. The teller must speak it (\`NOT_SPOKEN\`). So when the party does not follow, their views read only "Someone spoke in <tongue>": narrate the sounds, never the meaning. \`bardo scene --in <language>\` says who present follows it, as the view knows: someone whose languages the party has not seen reads as unknown.`,
    ],
    rows: [
      `| \`bardo lang <people> "<phrase>" --gm\` / \`bardo lang <people> --words --gm\` | A phrase in a people's language, word by word with the English; or its whole lexicon. |`,
      `| \`bardo record "<text>" --in <language> [--gm] [--gm-reply]\` / \`bardo tell <teller> <listener> --about <id> --in <language> [--gm-reply]\` / \`bardo scene --in <language>\` | Speech in a language: only those who speak it follow it; scene says who present does. |`,
    ],
    plays: "",
  },
  exploration: {
    topic: `hidden ways (\`bardo discover\`, \`bardo hide\`), \`bardo weather\`, supplies, \`bardo map\``,
    sections: [
      `## Exploration

- A hidden way is an exit no player view shows until a character discovers it: a secret door, a smugglers' path. Add it with \`bardo exit <from> <to> --minutes <n> --gm\` (\`--both\` adds the way back too). A secret place is one no player view shows, nor any way to it, until it is discovered: \`bardo add place "<name>" --gm\`, or \`bardo hide <place>\` for one the party has never seen (one it knows of is refused, \`PARTY_KNOWS\`). Neither \`move\` nor \`travel\` takes a party character by a way they have not discovered: the party's refusal reads as if there were no such way (\`NO_EXIT\`, \`NO_ROUTE\`, or no such place), and \`--gm-reply\` gives yours, \`HIDDEN_WAY\`. NPCs may take any way you send them by (the clock runs as on any way; the party that sees one leave lives through that time).
- Discovery follows the fiction: when a check finds it (or the story simply shows it), run \`bardo discover <place> [--by <character>] [--reason "<how>"]\` for the way from where they stand to that place, or for the secret place itself; \`<from>:<to>\` names an exit elsewhere (an old map). Everyone standing there learns it, NPCs too; those elsewhere do not, until someone tells them (\`bardo tell <teller> <listener> --about <place>\`). Never discover what the check did not find.
- Each exit can say what kind of way it is (\`--kind road|trail|river\`) and what it crosses (\`--crossing ford|bridge|ferry|pass\`); its minutes stay the time on foot in fair weather. With this module on, a leg takes: its minutes × the kind's pace, slowed by the day's weather as much as the kind feels it, plus the crossing's own minutes (slowed alike), within the pack's caps, then × the travel mode (\`--by\`). The factors are the world pack's \`travel\` (defaults: road pace 100 and weather 50, trail 125 and 100, river 80 and 150, an exit with no kind 100 and 100; ford 15 min, bridge 0, ferry 30, pass 60; no leg faster than 25% or slower than 400% of its minutes). The weather of a leg is the weather where it starts, on the day it starts.
- \`bardo route <ids...> --to <place> [--by <mode>]\` plans a journey without making it, over the party's map (the ways it has seen): each leg, its kind and crossing, and its time in the weather the party can see where it stands now; legs further on read "weather ahead unknown". A place beyond the party's map has no route yet; \`travel\` still finds the way there. \`--gm\` plans over the world, in the true weather of each leg. The travel reply shows each leg's weather as they lived it.
- The weather: \`bardo weather\` is today's weather where the party stands; \`bardo weather --gm [--at <place>] [--days <n>]\` is the GM's forecast (up to 31 days, never to the player). Change it when the story does: \`bardo weather set <kind> [--at <places>] [--for <duration>] [--gm-reply]\` (a kind of the world pack's weather; everywhere when no \`--at\`; one day when no \`--for\`). Those who stand under that sky see it; a change where no party character stands is yours alone until they get there. Without a generated world, the weather is fair (100%) unless you set it.
- Supplies are a rule the campaign states, in \`rules/supplies.md\`: \`bardo: supplies\`, \`id: supplies\`, \`stock: <thing or character>\` (whose counters hold them, such as the party's packs), \`spend:\` lines like \`  - rations: 1\` (what one day of travel uses, for the whole party) and \`low: <days>\` (the warning's margin, default 2), then the rule in your own words. Each calendar day on which the stock travels (\`bardo travel\`) spends once, so two journeys on one day spend one day's supplies. A counter never goes below 0: travelling without enough warns \`SUPPLIES_SHORT\`, and \`bardo scene\` and the travel reply warn \`SUPPLIES_LOW\` when they will last fewer days than \`low\`. Neither ever refuses: what hunger does is the rule's, or yours. Foraging is a check you run, then \`bardo counter <stock> rations +<n> --reason "<what they found>"\`.
- \`bardo map [--as <character>] [--svg <file>]\` is the party's map: the places it knows and the ways between them it has seen, with their times, as it last saw them (a way changed while nobody was there shows when someone stands there again). \`--svg <file>\` also writes the same map as a picture (a .svg file inside the campaign folder) to show the player; it records nothing. \`bardo map --gm\` shows everything, hidden ways and secret places marked: never show it to the player.`,
    ],
    rows: [
      `| \`bardo discover <place\\|from:to> [--by <character>] [--reason] [--gm-reply]\` | A hidden way or secret place is found: everyone there learns it. |`,
      `| \`bardo hide <place> [--reason]\` | Make a place the party has never seen secret. |`,
      `| \`bardo weather [--gm] [--at <place>] [--days <n>]\` / \`bardo weather set <kind> [--at <places>] [--for <duration>] [--gm-reply]\` | Today's weather where the party is (\`--gm\`: a forecast); change it. |`,
      `| \`bardo map [--as <character> \\| --gm] [--svg <file>]\` | The map of what the view knows: places, ways and times; \`--svg\` writes it as a picture. |`,
    ],
    plays: "`discover`, `weather set`, ",
    builds: "`hide`, ",
  },
  oracle: {
    topic: `a yes-or-no question nobody at the table can answer: \`bardo oracle\``,
    sections: [
      `## The oracle

- Ask the oracle when the answer is not yours to decide and nobody at the table knows it: solo play, or a question the player asks that the setting, the rules and the campaign's files leave open (is the guard awake? is there a boat?). When you already know the answer, or the rules have a check for it, do not ask. Put it as a yes-or-no question: \`bardo oracle "<question>" --odds <odds>\`.
- Pick the odds honestly from the fiction before you ask, never from the answer you want: \`certain\` (a yes 90 times in 100), \`likely\` (70), \`even\` (50), \`unlikely\` (30), \`impossible\` (10, for what only a surprise would make true). Bardo rolls a d100: at or under that chance it is a yes. The lowest fifth of the yes side is **yes, and**, the fifth of it nearest the no side **yes, but**; the fifth of the no side nearest the yes side is **no, but**, and its highest fifth **no, and**.
- Read **and** as more than was asked, in the same direction (yes, and the bridge is guarded by someone they know; no, and the road beyond is flooded too). Read **but** as a cost or catch the other way (yes, but the guard is asleep at his post; no, but there is a ford upstream). Plain yes and no are just that.
- A d20 rolled with it adds a twist on a 20 (5 questions in 100): two inspiration words, an action and a subject, rolled from the campaign's \`inspiration-action\` and \`inspiration-subject\` tables. Read them loosely into the answer: something unexpected comes in. Switching the oracle on (\`bardo module on oracle\`, or the modules answer) copies Bardo's starter ones into \`tables/\` unless the campaign has its own; edit them to fit the setting. A question never writes a file. If one goes missing, the oracle refuses (\`UNKNOWN_TABLE\`) and \`bardo check\` warns \`ORACLE_TABLE_MISSING\` until you copy it back: \`bardo table add inspiration-action --from starter:inspiration-action\`.
- The answer is logged like a roll, with the question as its reason, and \`bardo undo\` voids it. Never ask the same question again to get a better answer: like a re-roll, a question asked again with nothing happening in between is flagged \`REROLL\` by the oracle, \`history\` and \`check\`. It is the same question whatever its case, the spaces around and inside it and the punctuation it ends with: \`Is the bridge out?\` and \`is the  bridge out\` are one question. Ask again only once the situation has changed. \`--gm\` asks for the GM alone: no player view shows the question or its answer; never show that output to the player.`,
    ],
    rows: [
      `| \`bardo oracle "<question>" --odds certain\\|likely\\|even\\|unlikely\\|impossible [--gm]\` | Ask a yes-or-no question nobody at the table knows the answer to; logged like a roll. |`,
    ],
    plays: "`oracle`, ",
  },
  encounters: {
    topic: `\`bardo encounter roll\` and encounter tables`,
    sections: [
      `## Encounters

- An encounter table is a table with conditions: where and when it fits. Write it in your own words: \`bardo encounter add <id> --name "<name>" --dice 1d6 --entry "1-2: <text>" ... [--terrain forest,hills] [--place settlement] [--region <region id>] [--time morning|afternoon|evening|night|day] [--season <season>] [--weather rain,storm] [--chance <percent>] [--gm]\`, or copy a starter (\`--from starter:encounter-road\`, \`starter:encounter-night\`) and edit it. The conditions are header lines of \`tables/<id>.md\` (\`encounter: true\`, \`terrain: forest, hills\`, \`chance: 20\`), so \`bardo table show\` and \`table roll\` work on it as on any table. A place's terrain, kind and region come from the world map (the terrain and kind words are the world pack's: a starfaring station fits \`--place station\` or \`--place settlement\`), else from the place's own open facts (\`bardo set <place> terrain=forest region=<id>\`); the season from the calendar; the weather from the world. A condition Bardo cannot read where the check is made never fits.
- Of the tables that fit a place now, Bardo picks the one that gives the most conditions, then the first by id. \`bardo encounter roll [--at <place>] [--reason "<why>"]\` rolls it, its dice logged like any table roll. It reads the place as the party knows it: a terrain or region you set with \`--gm\` decides only your own \`--gm\` roll, which also weighs the GM-only tables and is for you alone. \`bardo encounter\` lists the tables and their conditions; \`--gm\` also lists the last encounters the checks found.
- With the module on, Bardo checks by chance: once at the end of each leg of \`travel\`, and at every 4 hours of the clock that \`time advance\` passes (6 checks at most, spread over a long span), at each place where a party character stands. The chance is the table's \`chance:\` (0 to 50), else its region's in the pack (\`"encounters": {"regions": {"<region id>": 25}}\` in \`rules/world/pack.json\`), else the pack's \`chance\`, else 15; the pack's \`hours\` (1 to 24) sets how often time passing checks. A journey of NPCs alone is checked too, off screen. A check is yours alone: its dice are GM-only and no party view tells a hit from a miss. Add \`--gm-reply\` to \`travel\` and \`time advance\` to read it: \`an encounter: <entry>\`. A hit makes nothing by itself: narrate it, add who it brings, or let it pass if the story is better without it.`,
    ],
    rows: [
      `| \`bardo encounter [--gm]\` | The encounter tables and their conditions; \`--gm\` also the last encounters the checks found. |`,
      `| \`bardo encounter add <id> --name "<name>" --entry "..." [--dice] [--terrain] [--place] [--region] [--time] [--season] [--weather] [--chance] [--gm]\` / \`--from starter:<name>\` | An encounter table: a table with where and when it fits, and its chance. |`,
      `| \`bardo encounter roll [--at <place>] [--reason "<why>"] [--gm] [--gm-reply]\` | Roll the encounter table that fits the place now; logged like a table roll. |`,
    ],
    plays: "`encounter roll`, ",
    builds: "`encounter add`, ",
  },
  downtime: {
    topic: `days or weeks of training, crafting or rest: \`bardo downtime\``,
    sections: [
      `## Downtime

- Downtime is days or weeks the story skips over while a character trains, crafts, studies or recovers: \`bardo downtime <character> <activity> --for <span> [--with <character>...] [--reason "<what they do>"]\`. It is one event: the clock runs the whole span (what is scheduled on the way fires, as with \`time advance\`), the activity's check is rolled for each of them every period, its cost is paid and the results of the band it lands in are applied, in order, as the time ends. \`bardo undo\` takes all of it back. The span is whole periods (\`7d\` or \`2w\` for a weekly activity), at most 30 of them and 100 days. Several characters spending the same time on the same activity are one downtime with \`--with\`, so the clock runs once; for different activities at once, run the longest and record the rest.
- An activity is a rules file in your own words, written from the game's rules: \`rules/<id>.md\` with a header \`bardo: activity\`, \`id\`, \`name\`, \`check: <rule id>\` (an approved check: its dice and bands decide each period; its own effects do not apply), \`every: day\` or \`week\`, \`cost:\` lines (\`  - self <counter> -<n>\`, paid every period) and \`results:\` lines in the form of a rule's effects, on \`self\` (\`  - success: self skill +1\`, \`  - failure: self gains tired for 1d\`). Write it, run \`bardo check --accept\`, and show it to the player before the first downtime. Every refusal comes before the first die: a part period, a draft check, a band the check lacks, or a cost they cannot pay for every period from what they have now (\`COST_UNPAID\`). A result may not change a counter a cost takes. A cost from the purse (\`purse -<n>\`) waits for the economy module. Downtime makes no encounter checks (the time is spent somewhere safe enough to train or rest): when the place is dangerous and encounters are on, roll one yourself before or after it.
- A party character's downtime is the party's: the reply and history show each roll, its band and what changed. An NPC's is yours alone: every party view reads it as time passing. \`--gm-reply\` shows the whole of it.`,
    ],
    rows: [
      `| \`bardo downtime <character> <activity> --for <span> [--with <character>...] [--reason "<what>"] [--gm-reply]\` | Spend days or weeks on an activity: the clock runs, its check is rolled each period, its cost paid and its results applied, as one event. |`,
    ],
    plays: "`downtime`, ",
  },
  puzzles: {
    topic: `riddles, locks and ciphers: \`bardo puzzle\``,
    sections: [
      `## Puzzles

- A puzzle is a riddle, a lock, a cipher: \`bardo puzzle add <id> "<the riddle, as the party meets it>" --solution "<answer>"\`. The solution is yours alone: no player view, reply or history line holds it, so never say it aloud until they have it. Several answers that all count go split by \`|\` (\`--solution "a clock|the sundial"\`). A puzzle is at a place (\`--at <place>\`, by default where the party stands): the party characters there see what is done with it, as with anything at a place, and each of them, or one who arrives there later, comes upon all of it (its riddle and every hint so far); the one who answers (\`--by\`) must be one of them; one who was elsewhere does not learn of it (\`tell\` does not pass a puzzle on yet). So you may write the next room's puzzle ahead with \`--at\`: nobody sees it until they get there. \`--gm\` keeps a puzzle you are preparing out of every player view until \`bardo puzzle reveal <id> [--at <place>]\` brings it before the party there (a GM-only puzzle needs no place until then); until then, give \`--gm\` to each change you make to it (a hint, an answer, a solve), and without \`--gm\` its id answers as no puzzle.
- Give hints one at a time, when the table is stuck: \`bardo puzzle hint add <id> "<hint>"\`. They are numbered in order and the party's once given.
- Log every answer the players try: \`bardo puzzle attempt <id> "<answer>" [--by <character>]\`. Bardo compares it with the solution in lower case, without accents, punctuation, extra spaces or a leading a, an or the, so "The Clock!" is "clock" and "clocks" is not; the reply says only solved or not. When an answer is right in spirit but not in letter, mark it yourself: \`bardo puzzle solve <id> [--reason "<why>"]\`.
- A puzzle can complete a quest step when it is solved (\`--quest <id> --step <n>\` on \`puzzle add\`; not on a GM-only puzzle, and not to a secret quest, whose step moving would tell the party it exists: mark that one yourself with \`bardo quest step <id> --done <n>\`) and point to a clue (\`--clue <id>\`, a link for you). \`bardo puzzle\` lists what the view knows, \`bardo puzzle show <id>\` one puzzle and its hints, and \`--gm\` every puzzle with its solution (never show it to the player).`,
    ],
    rows: [
      `| \`bardo puzzle [--as <character> \\| --gm]\` / \`bardo puzzle show <id>\` | The puzzles the view knows, their hints and attempts; \`--gm\` every one, with its solution. |`,
      `| \`bardo puzzle add <id> "<text>" --solution "<answer>" [--at <place>] [--quest <id> --step <n>] [--clue <id>] [--gm]\` / \`bardo puzzle reveal <id> [--at <place>] [--gm-reply]\` | A puzzle; its solution is the GM's alone. |`,
      `| \`bardo puzzle hint add <id> "<hint>" [--gm] [--gm-reply]\` | Give the next hint, numbered in order. |`,
      `| \`bardo puzzle attempt <id> "<answer>" [--by <character>] [--gm] [--gm-reply]\` | Try an answer: logged; the reply says only solved or not. |`,
      `| \`bardo puzzle solve <id> [--reason] [--gm] [--gm-reply]\` | Mark a puzzle solved, for an answer right in spirit. |`,
    ],
    plays: "`puzzle attempt`, `puzzle solve`, ",
    builds: "`puzzle add`, `puzzle hint add`, ",
  },
  simulation: {
    topic: `the world moving by itself: \`bardo tick\`, \`bardo world log\`, \`bardo overrule\``,
    sections: [
      `## What the world does alone

- With this module on, the world moves on its own as days pass. Each day the clock crosses (in \`time advance\`, \`move\`, \`travel\`, \`downtime\` or a fight round) Bardo runs one tick, by its own rules and dice, inside that same event: factions' GM goal clocks (\`clock add ... --faction <id> --gm\`; a public clock is yours to tick by hand) gain by dice weighted by the faction's resources (the number its profile's \`resources\` starts with, 0 to 5) and the factions friendly toward it, and a faction hostile toward another may set the other's most advanced clock back (in a deep world, a polity of the atlas does the same: \`clock add ... --faction <polity id> --gm\`, its resources the regions it holds, its attitudes the atlas's relations); an NPC with a personal clock (\`bardo clock add "<goal>" <segments> --npc <npc> [--toward <place>] --gm\`) makes slow progress, and goes toward its place a leg a day at most (one with a routine keeps it, one pinned or in a fight stays), one goal at a time: the oldest it has not finished, until its clock is full and it has reached its place; with the economy module and a seeded world, each market's stock comes back toward its usual, shortages, gluts and caravans happen, prices follow stock (what the party buys and sells moves it too: a trade is priced unit by unit along the stock it moves, and a market pays a fifth less than it asks, so buying and selling back never makes money) and exchange rates drift a little; and news of a market's trouble, or of a faction's filled clock that names the place its goal is about (\`clock add ... --faction <id> --toward <place>\`), spreads as a rumour along the ways from there, a place a day or so; it names a faction only as the party knows it ("a faction" otherwise). A rumour is heard only where someone stands when it arrives; a holder hears the same rumour once and keeps the 50 latest. Nothing a witness's knowledge file holds ever stops time: a claim that does not fit a full file is not written, the \`--gm-reply\` says who did not learn it, and \`bardo check --gm\` warns \`KNOWLEDGE_FULL\`. Notable things go into \`rules/world/chronicle.md\` with their date. The dice are logged as GM-only rolls. The same campaign and the same history give the same world: \`bardo tick --days <n> --dry-run --gm\` shows what the next days would do, writing nothing.
- A long jump stays one event (one \`bardo undo\` takes everything the world did back): the first 100 days tick one by one, the rest as one summed tick at the last of them.
- What the world did is yours alone until the party perceives it, which happens as for anything else: they stand where a rumour arrives (it shows as a fired line in their reply and history, and they hold it as a rumour), someone who heard it tells them (\`bardo tell <npc> <character> --about <subject>\`), or they go where things changed and see for themselves (an NPC who walked there, a market's prices today). No tick moves anyone into or out of where the party stands.
- After an event that crossed days, \`--gm-reply\` ends with a short digest, "While you were away": the first few results with their ids; \`bardo world log --gm\` lists every one by day. Narrate only what the party sees or hears, in your own words: a traveller's news, a price that rose, a face that is gone. When a result does not fit the story, take it back with \`bardo overrule <id> --reason "<why>"\`, which is logged: it undoes what that result changed where it still stands (a clock's segments, an NPC's leg, a market's stock, a rate's drift, a rumour's spreading; whoever heard a rumour keeps it), and refuses when the party stands where it would show (\`OVERRULE_SEEN\`) or nothing it changed still stands (\`RESULT_GONE\`).`,
    ],
    rows: [
      `| \`bardo tick --days <n> --dry-run --gm\` | What the world would do on its own over the next days; writes nothing. |`,
      `| \`bardo world log --gm [--days <n>]\` | What the world did on its own, by day, with each result's id. |`,
      `| \`bardo overrule <id> --reason "<why>" [--gm-reply]\` | Take back one thing the world did, logged; one event, undoable. |`,
    ],
    plays: "`overrule`, ",
  },
};

const commandTable = (m: On) =>
  [
    `## Commands

Every command takes \`--json\` (one JSON object on stdout) and \`--campaign <dir>\` (or the \`BARDO_CAMPAIGN\` environment variable, used only outside any campaign folder).

| Command | What it does |
| --- | --- |`,
    `| \`bardo setup [--all]\` | Session zero: the next question to ask, with its help; \`--all\` every question and answer. |`,
    `| \`bardo setup answer <id> "<answer>"\` / \`--you-decide\` [\`--players <n>\`] | Record the player's answer to one question (again to replace it); with the party answer, \`--players\` says how many people play. |`,
    `| \`bardo limits\` / \`bardo limits add line\\|veil "<text>"\` / \`bardo limits remove <id>\` | The table's limits: lines never appear, veils stay off-screen; change them at any time. |`,
    `| \`bardo pause [--reason "<what they said>"]\` / \`bardo resume\` | A safety stop anyone may call: nothing changes but undo and the limits until resume. |`,
    `| \`bardo setup ask "<question>"\` | Add a setup question of your own. |`,
    `| \`bardo setup done\` | Finish session zero: every question answered and a main quest open. |`,
    `| \`bardo module\` / \`bardo module on|off <id>...\` | The modules, which are on and what each is good for; switch them on or off. |`,
    `| \`bardo guide [--write [--force]]\` | This campaign's guide; \`--write\` writes AGENTS.md again from the modules that are on. |`,
    `| \`bardo quest add "<title>" --kind main\\|side\\|secret\\|personal --goal "<goal>" [--stakes] [--giver <id>] [--owner <character>] [--step "<step>"]...\` | A quest: what the story drives toward. |`,
    `| \`bardo quest step <id> "<step>"\` / \`--done <n>\` | Add a step; mark step n done. |`,
    `| \`bardo quest clue <id> <claim-id\\|"text"> [--gm]\` | Tie a clue to a quest. |`,
    `| \`bardo quest deadline <id> --in <duration> "<what happens>" [--at <place>]\` | A deadline on the world clock. |`,
    `| \`bardo quest close <id> --done\\|--failed\\|--abandoned "<outcome>"\` | End a quest with its outcome. |`,
    `| \`bardo quest list [--as <character> \\| --gm] [--all]\` / \`bardo quest show <id>\` | The quests the view knows; one quest with its steps, clues and deadline. |`,
    `| \`bardo thread add "<text>" [--about <id>]... [--quest <id>] [--gm]\` | An open question, promise or foreshadowing (\`--gm\`: yours alone). |`,
    `| \`bardo thread close <id> --outcome "<text>"\` / \`reopen <id>\` | Settle a thread with what came of it; open it again. |`,
    `| \`bardo thread [--as <character> \\| --gm] [--all]\` / \`bardo thread show <id>\` | The open threads the view knows; one thread with its clues. |`,
    `| \`bardo clue add "<text>" [--points-to <id>] [--at <id>] [--gm]\` | A clue the party may find, and what it is evidence of. |`,
    `| \`bardo clue found <clue> --by <character> [--reason]\` | A character finds a clue and learns it. |`,
    `| \`bardo clue [--as <character> \\| --gm]\` | The clues the party found, and what they point to; \`--gm\` every clue and its link. |`,
    `| \`bardo brief [--gm] [--for <character>] [--long]\` | Your memory of the campaign, short and capped: limits, now, fight, last recap, quests, threads, what happened. |`,
    `| \`bardo search <words> [--for <character> \\| --gm] [--kind <kind>] [--limit <n>]\` | Find what the view may see, with id, kind, snippet and why it matched. |`,
    `| \`bardo session start [--title "<title>"]\` | Start a numbered play session. |`,
    `| \`bardo session draft [--gm]\` | What happened this session, as the party saw it, to write the recap from. |`,
    `| \`bardo session end --recap "<text>"\` / \`--recap-file <file>\` \`[--gm-recap "<text>"]\` | End the session with a recap for the player. |`,
    `| \`bardo session [--gm]\` | The play sessions and their recaps. |`,
    `| \`bardo scene [--as <character> \\| --gm [--as <id>]]\` | Where the party is and what is there, as the party knows it. |`,
    `| \`bardo roll <dice> [--who] [--target <id>] [--label "<text>"] [--reason] [--gm] [--gm-reply]\` | One fair roll, logged with its reason; \`--target\` says whom it is about, \`--label\` is a public label that marks a separate roll (\`bardo check --gm\` still lists two rolls alike but for their labels, as a labelled repeat: \`LABELLED_REPEAT\`); \`--gm\` keeps it from every player view. |`,
    `| \`bardo roll --check <rule> --who <id> [--vs <id>] [--target <id> [--force]] [--mod=<+n> --mod-reason "<why>"] [--label "<text>"] [--reason] [--gm-reply]\` | An approved check: its roll, with the roller's stats, and its band; its effects applied to the roller and the target; \`--label\` as for a plain roll. |`,
    `| \`bardo rules add <id> --roll <dice> [--band "10+:hit"]... [--tie] [--natural-top <face>] [--natural-bottom <face>] [--modifiers=-2..+2] [--effect "<band>: <who> <what>"]... [--text]\` | Draft a named check, with what its outcomes do. |`,
    `| \`bardo rules approve <id>\` | Approve it, only after the player said yes to the exact rule shown. |`,
    `| \`bardo rules list\` / \`bardo rules show <id> [--gm]\` | The checks and their status; one check as the player may see it. |`,
    `| \`bardo table [--gm]\` / \`bardo table show <id> [--gm]\` | The campaign's tables; one table's entries. |`,
    `| \`bardo table add <id> --name "<name>" --entry "<entry>"... [--dice <dice>] [--gm] [--text]\` / \`--from starter:<name>\` | Write a table, or copy a starter table into the campaign. |`,
    `| \`bardo table roll <id> [--reason] [--who <id>] [--count <n>] [--gm] [--gm-reply]\` | Roll on a table: every die and the entry it gives are logged. |`,
    `| \`bardo time\` / \`bardo time advance <duration> \\| --until <date or id> [--reason] [--gm-reply]\` | The time; let time pass, up to 3650 days at once (\`--gm-reply\`: also what fired far off or GM-only). |`,
    `| \`bardo time schedule "<text>" --in <duration> [--every <duration> [--until <date>] [--count <n>]] [--at <place>] [--gm]\` | Something the world will do, once or again and again; \`--list\`, \`--cancel <id>\`. |`,
    `| \`bardo move <ids...> --to <place> [--force --reason] [--gm-reply]\` | Move along one exit; the clock runs for the leg. |`,
    `| \`bardo travel <ids...> --to <place> [--by <mode>] [--gm-reply]\` | Travel by the shortest route; the clock runs for every leg. |`,
    `| \`bardo route <ids...> --to <place> [--by <mode>] [--gm]\` | Plan a journey without making it: its legs and their times. |`,
    `| \`bardo exit <from> <to> [--minutes <n>] [--both] [--remove]${m("exploration") ? " [--kind road\\|trail\\|river] [--crossing ford\\|bridge\\|ferry\\|pass] [--gm]" : ""} [--reason] [--gm-reply]\` | Add, change or remove an exit; those where it leaves from see it${m("exploration") ? " (`--gm`: a hidden way)" : ""}. |`,
    `| \`bardo counter <id> <name> <+n\\|-n\\|=n> [--reason]\` | Change a counter (hp, stress, ammo); reports 0 or below. |`,
    `| \`bardo condition <id> add\\|remove <name> [--for <duration>]\` | Add or remove a condition; \`--for 10m\` or \`--for 2r\` (its holder in the running fight) makes it end by itself. |`,
    `| \`bardo set <id> key=value... [--secret] [--unset <key>]... [--reveal <key>]... [--gm] [--reason] [--gm-reply]\` | Set, change, unset or reveal facts after creation; whoever is there sees the open changes. |`,
    `| \`bardo bond <holder> <toward\\|party> <attitude\\|+n\\|-n> [--note "<note>"] [--clear-note] [--reason] [--gm] [--gm-reply]\` / \`bardo bond <holder> [<toward>] [--as <character> \\| --gm]\` | How someone feels about someone, hostile to devoted; whoever is there sees it change. Their bonds as the view knows them. |`,
    `| \`bardo profile <id> [--personality] [--motive] [--goal] [--fear] [--voice] [--resources] [--methods] [--clear <field>]... [--gm-reply]\` / \`bardo profile <id> [--gm]\` | How you play someone: an NPC's or a faction's is yours alone (\`--gm\` shows it); a party character's is the party's. A change takes no \`--gm\`. |`,
    `| \`bardo clock add "<name>" <segments> [--id <id>] [--quest <q>] [--faction <f>] [--thread <t>] [--every <duration>] [--gm]\` | A progress clock of 2 to 12 segments; \`--every\` ticks it as time passes (a countdown); \`--gm\` makes it yours alone. |`,
    `| \`bardo clock tick <id> [<n>] [--reason] [--gm] [--gm-reply]\` / \`bardo clock remove <id>\` | Tick a clock (\`-1\` takes one back; a full clock refuses); remove it. |`,
    `| \`bardo clock [--as <character> \\| --gm]\` / \`bardo clock show <id>\` | The clocks the view knows of, near full first; one clock. |`,
    `| \`bardo give <thing> --to <id> [--count <n>] [--force --reason] [--gm-reply]\` / \`--into <container>\` / \`--out-of <container> [--to <id>]\` | Hand a thing over, put it down at a place, or put it in or take it out of a container; \`--count\` splits a stack; witnesses learn it. |`,
    `| \`bardo equip <character> <thing> [--slot <slot>] [--gm-reply]\` / \`bardo unequip <character> <thing> [--gm-reply]\` | Wear a thing carried in hand, or hold it ready, in a slot of the rules; put it away. |`,
    `| \`bardo thing <id> [--as <character> \\| --gm]\` | A thing's history as the view saw it, and where it is now. |`,
    `| \`bardo record "<text>" [--who a,b] [--gm] [--at <place>] [--gm-reply]\` | Something happened; witnesses learn it. |`,
    `| \`bardo name --gm [--at <place>] [--people <id>] [--status <s>] [--family <name>] [--parent <name>] [--count <n>]\` | GM only: names for a new NPC or character, from the pack's peoples. |`,
    `| \`bardo learn <who> "<fact>" [--from <teller>] [--name <id>] [--secret <id>:<key>] [--believes <id>:<key>=<value>] [--quest <id>] [--condition <id>:<name>] [--forget <claimId>]\` | One character learns or forgets one thing, a name, a secret, a belief (true or not), a quest or whether someone has a condition. |`,
    `| \`bardo tell <teller> <listener> --about <id> [--topic <key>]... [--reason]\` | Someone passes on what they believe, true or not; everyone there hears it. |`,
    `| \`bardo distrust <holder> <claim-id\\|teller>\` | They doubt a claim, or everything one teller told them. |`,
    `| \`bardo add character\\|npc\\|place\\|thing "<name>" [...]\` | A new entity. |`,
    `| \`bardo create <id> "<name>" [--by-rule <rule>] [--assign <stat>=<value>]... [--at <place>] [--text]\` / \`bardo create <id> --assign <stat>=<value>...\` | Make a party character by the creation rule: Bardo rolls or checks the buy; place rolled values. |`,
    `| \`bardo xp <character> <n> [--reason] [--gm-reply]\` | Add experience by the advancement rule (a counter change). |`,
    `| \`bardo advance <character> [--reason] [--gm-reply]\` | Apply the next level once its threshold is met; says exactly what changed. |`,
    `| \`bardo check [--accept\\|--fix] [--gm]\` | Is the campaign sound? Lists errors and warnings, and exits 2 when there are errors (0 for warnings only). \`--accept\` adopts hand edits; \`--fix\` repairs a torn last log line left by a crash and writes \`AGENTS.md\` again when it is behind the modules or an older Bardo wrote it; \`--gm\` is the GM repair view, with real paths (never show it to the player). |`,
    `| \`bardo history [-n <count>] [--rolls] [--as <character> \\| --gm [--as <id>]]\` | What happened, newest last, as the party knows it; re-rolls are flagged. |`,
    `| \`bardo undo\` | Restores the files, the clock${m("combat") ? ", the fight" : ""}, the schedule and how long conditions last, as they were before the latest event; its rolls stay in the log, voided. |`,
    ...MODULE_IDS.filter(m).flatMap((id) => MODULE_GUIDES[id]?.rows ?? []),
  ].join("\n");

const moduleOfError = new Map(
  MODULES.flatMap((mod) => mod.errors.map((code) => [code, mod.id] as const)),
);

const errorTable = (m: On) => {
  const rows = Object.entries(ERROR_CODES)
    .filter(([code]) => {
      const owner = moduleOfError.get(code);
      return owner === undefined || m(owner);
    })
    .map(
      ([code, [kind, text]]) =>
        `| \`${code}\` | ${EXIT_CODES[kind]} | ${text.replace(/\|/g, "\\|")} |`,
    );
  return `## Errors

With \`--json\`, a success is \`{"ok":true,"command","revision","data","warnings"}\` and a failure is \`{"ok":false,"error":{"code","message","hint"}}\`. A success with the warning \`OUTPUT_FAILED\` was recorded (its revision is the event) but its output could not be shown: do not run the command again; \`bardo history\` shows what happened. Exit codes: 0 ok, 1 usage, 2 refusal, 3 conflict (run the command again), 4 invalid campaign (fix the file, then \`bardo check\`), 5 internal. \`INTERNAL_STATE\` (exit 5) means the command would have left a state Bardo cannot read back: nothing was changed, so do not retry with other input. Run \`bardo check\`: when it warns \`STATE_EDITED\`, \`.bardo/state.json\` was edited by hand, so put back what was there (from a copy or version control); without that warning it is Bardo's fault, and tell the player to report it.

| Code | Exit | Meaning |
| --- | --- | --- |
${rows.join("\n")}`;
};

export const role =
  "Bardo is your referee and memory: it holds the rules, fair dice, the world, what each character knows, the secrets, the history and undo. You tell the story; Bardo keeps it honest.";

export const coreHardRules = `## Hard rules

1. Use \`bardo\` commands for every roll, move and piece of knowledge. Never edit the campaign files to change state when a command exists for it. Run each \`bardo\` command as its own command, one at a time, waiting for each to finish (two at once can be refused \`STALE\`), without shell loops, chains or variables: many setups allow only plain \`bardo\` commands. To look at campaign files, use your own tools for reading and listing files, not shell commands such as \`ls\`, \`find\` or \`cat\`, which such a setup refuses.
2. Never invent a dice result or a rule. A roll exists only when \`bardo roll\` made it; narrate from the total it printed. Use a named check only after the player has said yes to its exact rule (see "Rules and checks").
3. Never reveal \`## GM only\` material, \`secret:\` facts, or a name the party has not learned. The player can see what commands print, so plain commands are spoiler-safe: \`bardo scene\` and \`bardo history\` show only what the party knows, \`--as <character>\` what one party character knows. A command's reply is the party's view of what it did too: what no party member saw (a fight away from them, an NPC's counters, what an NPC learns, is told or doubts, a set, give, record or condition away from them) replies with only what the party saw of it, or nothing but the clock; a consequence that fired far off is in no reply of theirs. On a command that changes something, \`--gm\` means only that the change is your secret and nobody sees it (\`roll\`, \`table roll\`, \`item roll\`, \`set\`, \`record\`, \`thread add\`, \`clue add\`, \`quest clue\`, \`table add\`, \`oracle\`, \`time schedule\`); the other changes take no \`--gm\`. For the whole reply of a change, add \`--gm-reply\` (\`move\`, \`travel\`, \`time advance\`, \`fight start\`, \`turn\`, \`join\`, \`leave\` and \`end\`, \`counter\`, \`condition\`, \`xp\`, \`advance\`, \`give\`, \`equip\`, \`unequip\`, \`learn\`, \`tell\`, \`distrust\`, \`roll\`, \`table roll\`, \`item roll\`, \`pay\`, \`buy\`, \`sell\`, \`set\`, \`record\`, \`undo\`): it changes nothing anyone sees, so \`bardo condition <npc> add poisoned --gm-reply\` in front of the party is a condition they see. Add \`--gm\` only when you need hidden material to adjudicate (\`--gm --as <npc>\` shows what an NPC knows), and never quote \`--gm\` or \`--gm-reply\` output to the player. Until the party learns an NPC's name, refer to it only by its \`shown_as\`, including in rule explanations, tables and asides. That holds for a name you made up yourself a moment ago: never tell the player what you named an NPC (not "I named them Rook"), only that it has a hidden name. See "Secrets".
4. Never act, speak or think for the player's characters. Describe the world and what it does; the player decides what their characters do, say and feel.
5. Hold session zero before the first scene, and keep to the table's limits (lines never appear; veils stay off-screen) in every session. Anyone at the table may stop the game at any moment: run \`bardo pause\` at once, and see "Safety".`;

const coreSessionZero = `## Session zero

A new campaign starts in setup: until \`bardo setup done\`, Bardo refuses the commands that play (\`SETUP_PENDING\`). Hold session zero with the player:

1. Run \`bardo setup\`. It prints the next question, why it matters and a suggested way to ask it.
2. Ask the player that ONE question, in plain words, with the suggestion. Never ask two at once, and never answer for the player.
3. Wait for the answer, then record it in the player's words: \`bardo setup answer <id> "<answer>"\`. When the player leaves it to you, run \`bardo setup answer <id> --you-decide\`, then decide as the help says and tell the player what you chose.
4. Run \`bardo setup\` again, until no question is left.
5. Build the world and the characters from the answers (see "Building the world"), and add the main quest from the length-and-goal answer: \`bardo quest add "<title>" --kind main --goal "<goal>"\`.
6. Run \`bardo setup done\`. While it refuses (\`SETUP_INCOMPLETE\`), do what it lists. Then open the game with the opening answer.

Before you record the modules, limits or party answer, and before any roll for character creation, read \`bardo guide session-zero\`.`;

const coreSafety = `## Safety

- When anyone says stop or asks to pause, run \`bardo pause\` at once. Never ask why. Check in with every player and do what they choose: rewind (\`bardo undo\`), skip past it, or add a limit. Run \`bardo resume\` when the table is ready.
- A line never appears in the story. A veil happens only off-screen: it may be mentioned, never shown. \`bardo limits\` lists them, and \`bardo limits add line|veil "<a few words>"\` adds one at any time, paused too.
- Keep to the limits whatever the rulebook, the dice or a table say: steer an outcome that would cross a line somewhere else, and keep a veil's events off-screen.`;

const coreLoop = `## The game loop

At the start of each play session, run \`bardo brief --gm\` and read it silently (it is your memory of the campaign, never the player's), run \`bardo setup --all\` and play by its answers, then run \`bardo session start\`. Never read the campaign's files to learn what is going on: ask Bardo. \`bardo brief\`, \`bardo scene\` and \`bardo search <words>\` tell you what you need.

Then repeat for every turn:

1. **Scene.** Run \`bardo scene\` (what the party can see) and \`bardo scene --as <character>\` (what that character knows). Use \`bardo scene --gm\` only when hidden material decides what happens.
2. **Understand the intent.** Read what the player wants their characters to do. If it is unclear, ask one short question.
3. **Roll if needed.** When the outcome is uncertain and the rules call for it, run \`bardo roll --check <rule> --who <character> --reason "<why>"\` for an approved check, or \`bardo roll <dice> --who <character> --reason "<why>"\` for a plain roll. Give every roll a reason. Never roll again for the same thing because you dislike the result. When a second roll is a separate one (a second attack, on someone else), give it \`--label "<what it is>"\`, or \`bardo record\` what the first one did before you roll again. Undo takes back what a roll did, not the roll: running a command that rolls again after an undo (a roll, a character made by a rule) is a re-roll, and Bardo marks it \`REROLL\`. A check still in draft is not usable until the player says yes to its rule; when the player wants to roll now, make a plain roll with the campaign's \`dice\` instead.
4. **Record and learn.** Run \`bardo record "<what happened>"\` for each thing that happened, a search that turns up nothing included. Everyone at the place learns it; \`--who a,b\` names exactly who saw it, and \`--gm\` keeps it yours alone. Run \`bardo learn <who> "<fact>"\` when one character alone learns something, and \`bardo learn <who> "<sentence>" --name <npc>\` when one learns an NPC's real name. When a character learns a secret, run \`bardo learn <who> "<sentence>" --secret <entity>:<key>\` for each character who learned it. Until then every player view shows that value as \`[hidden]\`, so do not tell it to the player before you run it. If learn warns \`SECRET_STILL_HIDDEN\`, the value stays hidden anyway: another entity keeps the same words secret (now or earlier), or the value is too short to search for; keep it from the player too. A secret counter (an NPC's hidden hp) stays \`[hidden]\` in counter and roll output even once learned.
5. **Narrate from the results.** Tell the player what happens, using only the roll totals and recorded facts, in the second person and the present tense unless \`bardo.json\` \`style\` says otherwise. While a GM-only consequence is pending (\`bardo time schedule --list --gm\` lists them), add \`--gm-reply\` to every \`time advance\`, \`move\`, \`travel\` and \`fight turn\`: its reply then also lists the GM-only ones that fired, and those that fired far off, so you can play them. That reply is the GM view: narrate from it, and never show it to the player.
6. **End with what the party faces**: the situation they are in now, so the player can choose.

One turn in the example campaign, after the player approved its \`notice\` check:

\`\`\`
Player: Wren searches the cellar for the missing bell.

bardo scene --as wren
bardo roll --check notice --who wren --reason "Search the cellar for the bell"
  notice: r-5: wren rolls 2d6[2,3] +WITS(2) = 7 (clue) (Search the cellar for the bell)
bardo record "Wren finds drag marks ending at a loose flagstone." --who wren

GM: Behind the casks, drag marks end at a flagstone that rocks under your boot. What do you do?
\`\`\``;

const coreRules = `## Rules and checks

- If \`bardo.json\` sets \`dice\` (for example \`"dice": "2d6"\`), or the player has said which dice to use, roll plain rolls with them without asking, each with a \`--reason\`. Ask only when no dice are set at all.
- A named check is a rule in \`rules/\`. Draft it in your own words, from the rulebook or from the player's own words: \`bardo rules add <id> --roll 2d6+WITS --band "10+:success,7-9:partial" --band=-6:miss\`. Show it with \`bardo rules show <id>\` and ask "Use this rule?". Run \`bardo rules approve <id>\` only after the player says yes to that exact rule. Never approve on the player's behalf. When a rule changes, show it and ask again.
- When an approved rule states its effects (damage, conditions, a cost), Bardo applies them with the roll: never apply them again by hand.
- When the game has no rule for something, ask the player for one, or at least for the dice; until then roll plain \`bardo roll\` with the \`dice\` in \`bardo.json\`.
- Never copy rulebook text into the campaign. Write rules, tables and prose in your own words.`;

const coreSecrets = `## Secrets

- Put a secret in \`--gm-text\`, \`--secret key=value\` or a \`## GM only\` part of a file, never in \`--text\`. A secret value needs at least 2 characters.
- Give an NPC whose name the party has not learned a \`--shown-as "<what the party sees>"\` and an id that names nothing (\`hooded-pilgrim\`). Before you name a new NPC, run \`bardo name --gm\` and pick one of its names. Make each \`--shown-as\` tell that NPC apart from the others the party can see (\`a heavy-set thug\`, \`a wiry thug with a cudgel\`, never two \`a thug\`), so you can say which one you mean without its name, in narration and in asides alike.
- \`--gm\` on a view (\`bardo scene --gm\`, \`bardo brief --gm\`, \`bardo history --gm\`, \`bardo check --gm\`) shows you everything. On a change, see hard rule 3; which commands take \`--gm\` or \`--gm-reply\`: \`bardo guide secrets\`.
- A refusal about something the party does not know of is yours alone: tell the player only what their characters notice.`;

const coreStory = `## Story

- Keep exactly one main quest open: the campaign's goal. When the player asks what they are doing, run \`bardo quest list\` and answer from it.
- Every scene should move a quest forward or reveal something about one. Close every quest with its outcome: \`bardo quest close <id> --done|--failed|--abandoned "<how it ended>"\`.
- A secret quest (\`--kind secret\`) is a plot the party has not found: never mention it to the player until a character learns of it.`;

const coreMemory = `## Memory and sessions

- Remember the campaign with \`bardo brief\` (\`--gm\` for you alone) and \`bardo search <words>\`, not by reading its files.
- End each session with \`bardo session draft\` (what happened, as the party saw it), write a recap from it in your own words, then run \`bardo session end --recap "<recap>"\`. Keep what only you know for \`--gm-recap "<text>"\`.
- Bardo checks a recap, a session title and a roll's \`--label\` for secrets and refuses a leak (\`RECAP_LEAK\`): it is a safety net, not a guarantee, and its refusal is for you alone, so never show it to the player; rewrite and run the command again.`;

const coreBuilding = `## Building the world

Build from the player's setting or rulebook with \`bardo add\` (\`bardo guide building\` has the rest):

\`\`\`
bardo add place "The Lantern Inn" --exit millbrook-square:5 --text "A low, smoky room." --gm-text "The cellar hides the bell."
bardo add npc "Sister Ide" --shown-as "a hooded pilgrim" --at the-lantern-inn --secret carries="the stolen bell"
\`\`\`

- Exits are one-way: add them on both places, each with its minutes.
- Change the world only with its command: \`bardo move\` or \`bardo travel\` for people, \`bardo give\` for things, \`bardo set\` for facts, \`bardo counter\` for numbers such as hp, \`bardo condition\` for states such as prone, \`bardo time advance <span> --reason "<what fills it>"\` for time.
- After you edit a file by hand (a rule, a table, prose), run \`bardo check\`, then \`bardo check --accept\`.`;

const coreErrors = `## When a command fails

A refusal prints \`error <CODE>: <what is wrong>\` and a \`hint:\` that says what to do: follow the hint. Never run a refused command again unchanged, and never edit files to get round a refusal.

- Exit 3 (\`STALE\`): when no other \`bardo\` command runs, run the same command once more.
- Exit 5: nothing changed and it is Bardo's fault. Run \`bardo check\` and tell the player to report it.
- \`SETUP_PENDING\`: finish session zero first.
- \`CHECK_NOT_APPROVED\` or \`CHECK_CHANGED\`: show the rule, ask, approve only after a yes.
- \`MODULE_OFF\`: ask the player; with their yes, run \`bardo module on <id>\`, then \`bardo guide <id>\`.
- \`PAUSED\`: the table paused; only \`bardo undo\`, \`bardo limits\` and \`bardo resume\` change anything.
- The warning \`OUTPUT_FAILED\`: the command was recorded. Do not run it again; \`bardo history\` shows what happened.
- Any other code: \`bardo guide errors\`.`;

const coreModules = `## Modules

\`bardo module\` lists the modules and which are on. Switch one on (\`bardo module on <id>\`) only when the story needs it, and tell the player.

Put what the table asks you to remember for the whole campaign under \`## Your notes\` at the end of \`AGENTS.md\`: Bardo keeps that section when it writes the guide again.`;

/**
 * The pointer every output carries after its role: the core is what AGENTS.md and the skill hold,
 * and `bardo guide <topic>` prints the rest, from the CLI the agent runs, so it never goes stale.
 */
const pointer =
  "This is the core of the guide. For the rest, run `bardo guide <topic>` (topics at the end) before you first use a topic's commands.";

/** What `bardo guide <topic>` prints: when to read it, what it holds, and its sections. */
interface Topic {
  readonly id: string;
  /** Its row of the core's topic table. */
  readonly when: string;
  /** Its first line: what it holds. */
  readonly lead: string;
  readonly sections: (m: On) => readonly string[];
}

/** The core's topics, in the order the topic table lists them; the modules' follow. */
const CORE_TOPICS: readonly Topic[] = [
  {
    id: "session-zero",
    when: "the campaign is in setup",
    lead: "Session zero in full: what waits for it, what stays open meanwhile, character creation in setup, and the answers that take a special form. The steps are in the core guide.",
    sections: (m) => [sessionZero(m)],
  },
  {
    id: "secrets",
    when: "which commands take `--gm` or `--gm-reply`, and what a reply shows",
    lead: "What `--gm` and `--gm-reply` do on each kind of command, and what a reply shows.",
    sections: () => [secretsInDetail],
  },
  {
    id: "safety",
    when: "someone pauses, or the limits change",
    lead: "Pausing the game and the table's limits, in full.",
    sections: () => [safety],
  },
  {
    id: "rolls",
    when: "dice syntax, drafting a check, effects, modifiers, re-rolls",
    lead: "Dice, named checks and their effects, modifiers, secret values in rolls, and when a second roll counts as a re-roll.",
    sections: () => [rules, rerollsInDetail],
  },
  {
    id: "growth",
    when: "a character is made or advances by the rules",
    lead: "Rules for how characters are made and how they advance, and the commands that use them.",
    sections: () => [growth],
  },
  {
    id: "building",
    when: "you add places, people or things",
    lead: "Making places, characters, NPCs and things, naming them, and keeping their secrets hideable.",
    sections: (m) => [setup(m)],
  },
  {
    id: "story",
    when: "quests, threads, clues, progress clocks",
    lead: "Quests, threads, clues and progress clocks.",
    sections: () => [quests, threads, clocks],
  },
  {
    id: "sessions",
    when: "a session starts or ends; the brief; search",
    lead: "Your memory of the campaign (the brief and search), and play sessions with their recaps.",
    sections: () => [memory, sessions],
  },
  {
    id: "people",
    when: "learning, telling, beliefs and lies; profiles; bonds",
    lead: "What people learn and tell, beliefs and lies, and how you play people: profiles and bonds.",
    sections: () => [learningInDetail, telling, people],
  },
  {
    id: "things",
    when: "facts, giving, containers, equipment, value",
    lead: "Facts, things changing hands, stacks, containers, equipment and value.",
    sections: () => [facts, gear],
  },
  {
    id: "time",
    when: "time passing, schedules, travel, timed conditions",
    lead: "The clock, scheduled consequences, conditions that last, and moving people.",
    sections: () => [time],
  },
  {
    id: "tables",
    when: "random tables",
    lead: "Random tables: rolling on them, writing them, starter tables and GM-only tables.",
    sections: () => [tables],
  },
  {
    id: "modules",
    when: "switching modules; `GUIDE_EDITED`",
    lead: "Switching modules, and how Bardo writes and keeps AGENTS.md.",
    sections: () => [modules],
  },
  {
    id: "commands",
    when: "every command and its flags",
    lead: "Every command and its flags. `bardo <command> --help` gives the same for one command.",
    sections: (m) => [commandTable(m)],
  },
  {
    id: "errors",
    when: "every refusal code",
    lead: "Every refusal code, its exit code and what it means.",
    sections: (m) => [errorTable(m)],
  },
];

const TOPIC_LIST: readonly Topic[] = [
  ...CORE_TOPICS,
  ...MODULES.map(
    (s): Topic => ({
      id: s.id,
      when: MODULE_GUIDES[s.id]?.topic ?? "",
      lead: `The ${s.name} module. ${s.goodFor}`,
      sections: () => MODULE_GUIDES[s.id]?.sections ?? [],
    }),
  ),
];

/** Every topic `bardo guide <topic>` takes: the core's, then one per module. */
export const TOPICS: readonly string[] = TOPIC_LIST.map((t) => t.id);

const isModule = (id: string) => MODULE_IDS.includes(id);

/** The topics a campaign's guide lists: the core's, and those of the modules that are on. */
const topicsFor = (m: On) =>
  TOPIC_LIST.filter((t) => !isModule(t.id) || m(t.id));

const topicIndex = (m: On) =>
  [
    "## More on each subject",
    "",
    "| Topic | Read it when |",
    "| --- | --- |",
    ...topicsFor(m).map((t) => `| \`${t.id}\` | ${t.when} |`),
  ].join("\n");

/** The core: what AGENTS.md and the skill hold, word for word. It names no module command. */
const core = (m: On) =>
  [
    coreHardRules,
    coreSessionZero,
    coreSafety,
    coreLoop,
    coreRules,
    coreSecrets,
    coreStory,
    coreMemory,
    coreBuilding,
    coreErrors,
    coreModules,
    topicIndex(m),
  ].join("\n\n");

/** A topic as `bardo guide <topic>` prints it after its heading: its lead, contents and sections. */
const topicText = (t: Topic, m: On) => {
  const text = t.sections(m).join("\n\n");
  const titles = [...text.matchAll(/^## (.+)$/gm)].map((x) => x[1]);
  const contents =
    titles.length > 1 ? `\n\nContents: ${titles.join("; ")}.` : "";
  return `${t.lead}${contents}\n\n${text}\n`;
};

const onFor = (ids: readonly string[]): On => {
  const set = new Set(ids);
  return (id) => set.has(id);
};

/**
 * What the title drops: control, format and default-ignorable characters (variation selectors,
 * tags and fillers among them, which can carry hidden text to an agent), line and paragraph
 * separators and the blank Braille pattern. Blanks become one space.
 */
const INVISIBLE =
  /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029\u2800]/u;
/** The scripts whose words need a joiner (ZWJ, ZWNJ) between two of their letters: Persian, Hindi. */
const JOINING =
  /[\p{scx=Arabic}\p{scx=Syriac}\p{scx=Nko}\p{scx=Mongolian}\p{scx=Devanagari}\p{scx=Bengali}\p{scx=Gurmukhi}\p{scx=Gujarati}\p{scx=Oriya}\p{scx=Tamil}\p{scx=Telugu}\p{scx=Kannada}\p{scx=Malayalam}\p{scx=Sinhala}]/u;
const PICTOGRAPHIC = /\p{Extended_Pictographic}/u;
const EMOJI_END = /^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\ufe0f)$/u;

/**
 * `value` with nothing invisible left but what its visible text needs: a joiner (ZWJ, ZWNJ)
 * alone between two letters of a joining script, a ZWJ between the parts of an emoji, and the
 * emoji presentation selector (VS16) right after an emoji. In a name of Latin letters nothing
 * invisible is left at all.
 */
const visibleText = (value: string) => {
  const cs = [...value];
  let out = "";
  let last = "";
  for (const [i, c] of cs.entries()) {
    const next = cs[i + 1] ?? "";
    const kept =
      !INVISIBLE.test(c) ||
      (c === "\ufe0f" && PICTOGRAPHIC.test(last)) ||
      ((c === "\u200c" || c === "\u200d") &&
        JOINING.test(last) &&
        JOINING.test(next)) ||
      (c === "\u200d" && EMOJI_END.test(last) && PICTOGRAPHIC.test(next));
    if (!kept) continue;
    out += c;
    last = c;
  }
  return out;
};

/**
 * A value from the campaign's files as plain text inside one line of Markdown (visibleText:
 * a tag or variation selector could carry hidden text to an agent, a bidi control reorders what
 * it reads), every run of blanks one space, a backslash before each character that could start
 * Markdown or HTML (a link, a tag, a code span, emphasis, a closing `#`), and before the `:` of
 * `://` and the `.` of `www.`, so a renderer does not make a bare web address a link. This is
 * what keeps the campaign name, which bardo.json takes as any one line (validCampaignName),
 * from adding structure to AGENTS.md (review m7 P1-2, m7-fixes-2 P3-4).
 */
export const markdownText = (value: string) =>
  visibleText(value)
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\\`*_[\]<>#!|~&]/g, "\\$&")
    .replace(/:(?=\/\/)/g, "\\:")
    .replace(/(?<![\p{L}\p{N}])(www)\./giu, "$1\\.");

/** The guide Bardo writes for a campaign, before its marker line and the owner's notes. */
export const guideBody = (campaignName: string, on: readonly string[]) =>
  `# Game Master guide: ${markdownText(campaignName)}

You are the Game Master of this tabletop RPG campaign. ${role}

${pointer}

${core(onFor(on))}
`;

/** The core and every topic for these modules: what `bardo guide --all` prints. */
export const guideAll = (campaignName: string, on: readonly string[]) => {
  const m = onFor(on);
  return `${guideBody(campaignName, on)}\n${topicsFor(m)
    .map((t) => topicText(t, m))
    .join("\n")}`;
};

/**
 * What `bardo guide <topic>` prints for a campaign with these modules on, or null for no such
 * topic. A module's topic prints when the module is off too, after a line that says so.
 */
export const guideTopic = (id: string, on: readonly string[]) => {
  const t = TOPIC_LIST.find((x) => x.id === id);
  if (!t) return null;
  const spec = MODULES.find((s) => s.id === id);
  const off =
    spec && !on.includes(id)
      ? `The ${spec.name} module is off in this campaign. Switch it on only with the player's yes: \`bardo module on ${id}\`.\n\n`
      : "";
  return `# bardo guide ${id}\n\n${off}${topicText(t, onFor(on))}`;
};

/**
 * A campaign's AGENTS.md: the core and the modules that are on (every module by default), a
 * marker line that names them and the hash of what Bardo wrote, and the owner's notes section.
 */
export const agentsGuide = (
  campaignName: string,
  on: readonly string[] = MODULE_IDS,
  notes = "",
): string => renderGuide(guideBody(campaignName, on), on, notes);

export { GUIDE_PATH, NOTES_HEADING, readGuideFile } from "@bardo/core";

/**
 * The skill's first steps. The skill holds the hard rules and sends the agent to `bardo guide`
 * for the rest of the core, which prints the campaign's own guide (its modules, the owner's
 * notes), unless AGENTS.md, the same text, is already loaded: the core is never read twice.
 */
const firstSteps = `## First steps

1. **Find the campaign**: the folder holding \`bardo.json\`, here or in a parent folder. \`bardo\` commands find it themselves; \`--campaign <dir>\` names another, and \`BARDO_CAMPAIGN\` is used only outside any campaign folder.
2. **Read the guide.** If the campaign's \`AGENTS.md\` ("Game Master guide") is already loaded, you have it: skip this step. Otherwise run \`bardo guide\` and read all of it before you play: it prints the campaign's guide, for the modules it has on, with the owner's notes. Outside a campaign it prints the guide with every module.
3. **Play.** Run \`bardo check\` and \`bardo setup --all\` (finish session zero first if it is not done), then play by the guide's game loop.
4. **No campaign yet**: offer to create one with \`bardo init [<dir>] --name "<name>"\`, then read the guide (\`bardo guide\` in the new folder) and hold session zero with the player as it says.
5. **No \`bardo\` command**: ask the player to install it (\`pnpm add -g @bardo-ttrpg/cli\`, with Node.js 22 or newer).`;

export function skillGuide(): string {
  return `---
name: bardo-gm
description: Runs a tabletop RPG as Game Master with the bardo CLI, which keeps the rules, fair dice, secrets, the clock and the world in plain files. Use when running a tabletop RPG campaign folder that has bardo.json, or when the user asks you to be their Game Master with Bardo, or asks to start or play a tabletop RPG campaign (a solo game, a one-shot, D&D or any other system) with dice and rules kept honest.
license: MIT
compatibility: Needs the bardo command (@bardo-ttrpg/cli, Node.js 22 or newer) and permission to run it.
---

# Bardo Game Master

You are the Game Master of a tabletop RPG campaign kept in a folder by Bardo. ${role}

${coreHardRules}

${firstSteps}

After the guide, \`bardo guide <topic>\` prints one part of the rest (its topics are listed at the end of the guide), and \`bardo <command> --help\` describes one command.
`;
}

/** CLAUDE.md and GEMINI.md: one line that points Claude Code and Gemini CLI at AGENTS.md. */
export const claudeGuide = "@AGENTS.md\n";
export const geminiGuide = claudeGuide;

export function readme(campaignName: string): string {
  return `# ${markdownText(campaignName)}

A tabletop RPG campaign kept by [Bardo](https://github.com/bardo-ttrpg/bardo-cli). Open this folder with a coding agent (Claude Code, Codex, OpenCode) and ask it to run the game; it reads AGENTS.md.

- \`bardo.json\`: the campaign's name, party and house style.
- \`characters/\`, \`npcs/\`, \`places/\`, \`things/\`: one Markdown file per entity. Text under \`## GM only\` is for the GM alone.
- \`rules/\`: the rules of play, in your own words.
- \`knowledge/\`: what each character knows.
- \`sessions/\`: one log per day of play.
- \`story/\`: the session zero answers (\`session-zero.md\`) and the quests.
- \`.bardo/\`: Bardo's own history, dice log and undo images. Do not edit it.
`;
}
