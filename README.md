# Bardo

Bardo turns a coding agent (Claude Code, Codex or OpenCode) into a tabletop RPG Game Master.

The agent tells the story. Bardo is the referee and the memory: it rolls the dice fairly, keeps the rules you agreed, remembers what each character knows, hides what the GM keeps secret, runs the clock and lets you undo. Bardo calls no AI of its own, so it needs no API key and no account. Everything lives in plain files in a folder on your computer.

> Status: early development, not released yet.

## What Bardo does

Your agent tells the story. Bardo takes care of basically everything else:

- **Session zero.** Before the first scene, the agent asks how you want to play, one question at a time: the game, the setting, the tone, your limits, the party, the danger, how long and what it's about. Play waits until you've answered.
- **A story with a purpose.** One main quest at a time, plus side, secret and personal quests, each with its goal, stakes, steps, clues and deadlines. Bardo warns the agent when a quest stalls or has no next step.
- **Any game.** Bardo plays by the rules you give it, in your own words, or the agent drafts them from your rulebook and you approve them.
- **Fair dice.** Bardo makes every roll and logs it with its reason. A check rolls only after you approve its rule, and re-rolls are flagged.
- **Kept secrets.** GM notes, hidden names and secret facts stay out of your view until a character finds them out. Each character knows only what they have seen.
- **A living world.** A clock that runs as the party travels, places with travel times, planned events that happen on time, and each day's weather, festivals, market prices and news.
- **NPCs that fit the world.** Names drawn from the setting's own peoples, by place, standing and family, daily routines, and what each of them knows.
- **Fights.** Initiative, turns, hit points and conditions.
- **Undo.** Take back the latest move; its dice stay in the log, marked void, so undo is never a free re-roll.
- **Your files.** Everything is saved as plain text in a folder on your computer: read it, edit it, back it up, and pick up next week.
- **Free and private.** No account, no API key, and Bardo itself sends nothing anywhere. It works with the agent you already have.

## What you need

- [Node.js](https://nodejs.org/en/download) 22 or newer
- [pnpm](https://pnpm.io/installation)
- One coding agent: Claude Code, Codex or OpenCode

## Install

```sh
pnpm add -g @bardo-ttrpg/cli
```

To try it without installing:

```sh
pnpx @bardo-ttrpg/cli --help
```

The command is `bardo`.

## Quick start

Make a campaign folder:

```sh
bardo init the-lost-bell --name "The Lost Bell"
cd the-lost-bell
```

This creates the folder with `bardo.json`, a short `README.md`, a guide for the agent (`AGENTS.md` and `CLAUDE.md`), `story/session-zero.md` and empty folders for your characters, places and rules. The commands below run from inside that folder; from anywhere else, add `--campaign <folder>` to a command.

A new campaign starts in session zero, and play waits until it is done. Your agent asks you the questions one at a time; to try Bardo on your own, leave every question to the GM and give the story its main quest:

```sh
for q in game setting tone limits party characters danger dice goal narration opening; do bardo setup answer $q --you-decide; done
bardo quest add "The lost bell" --kind main --goal "Find the chapel bell and ring it again." --step "Search the inn"
bardo setup done
```

Add a place, a character and someone for them to meet. Your agent can do this for you from a setting you describe, but this is what it runs:

```sh
bardo add place "The Lantern Inn" --text "A low, smoky room." --gm-text "The cellar hides the bell."
bardo add character "Wren" --at the-lantern-inn --fact wits=2 --counter hp=10
bardo add npc "Sister Ide" --shown-as "a hooded pilgrim" --at the-lantern-inn --secret carries="the stolen bell"
```

Play a scene:

```sh
bardo scene
bardo roll 2d6+WITS --who wren --reason "Wren looks for the bell"
bardo record "Wren searches the cellar and finds only dust."
```

`scene` shows what the party can see. `roll` makes one fair roll and logs it with its reason. `record` writes down what happened, and everyone present learns it.

Run these from inside the campaign folder, or add `--campaign <folder>` to any command.

## Play with an agent

Open the campaign folder with your agent and ask it to run the game.

- **Claude Code:** start `claude` in the campaign folder. It reads `CLAUDE.md`, which points to `AGENTS.md`.
- **Codex:** start `codex` in the campaign folder. It reads `AGENTS.md`.
- **OpenCode:** start `opencode` in the campaign folder. It reads `AGENTS.md`.

`AGENTS.md` is the Game Master guide Bardo wrote into your campaign. It tells the agent to use `bardo` for every roll, move and fact, and never to reveal secrets. The agent needs permission to run `bardo` commands.

The same guide also exists as an agent skill, `bardo-gm`, in [`skills/bardo-gm`](https://github.com/bardo-ttrpg/bardo/tree/main/skills/bardo-gm) in the repository. Copy that folder into your agent's skills folder (for Claude Code, `~/.claude/skills/`) if you want to start a game from a folder that has no campaign yet. The skill then offers to run `bardo init` for you.

## Session zero and quests

A new campaign starts with a session zero. `bardo setup` hands the agent the next of eleven questions (the game, setting, tone, limits, party, character creation, danger, dice, length and goal, narration, the opening scene), and the agent asks you one at a time and records your answers (`bardo setup answer`, or `--you-decide` to leave one to the GM). Until `bardo setup done`, Bardo refuses the commands that play (checks and other rolls, records, learning, moves and travel, letting time pass and scheduling, fights, and counter changes); building the world stays open, and so does character creation: a plain roll of dice for a player character (`bardo roll 3d6 --who wren --reason "Character creation: strength"`), setting a player character's counter (`=n`) or a condition. Whether setup is done comes from Bardo's own event log, so deleting or editing the file does not finish it. Your answers stay in `story/session-zero.md`, and your limits (lines and veils) head every `bardo scene`. A campaign made before session zero counts as set up (see [`docs/adr/0002`](docs/adr/0002-play-waits-for-session-zero.md)).

Quests give the story its purpose: one main quest at a time, plus side, secret and personal quests, each with a goal, stakes, steps, clues, an optional deadline on the world clock and, in the end, an outcome (`bardo quest add`, `step`, `clue`, `deadline`, `close`). `bardo quest list` answers "what are we doing?", `bardo scene` shows each open quest's next step, and a secret quest stays out of your view until a character learns of it (`bardo learn … --quest <id>`; see [`docs/adr/0003`](docs/adr/0003-quests-give-the-story-a-purpose.md)).

## What stays secret

The player sees only what the party knows.

- **GM-only text.** Every character, NPC, place and thing has its own file. Everything in one of those files under a `## GM only` heading stays out of the player's view. Use `--gm-text` when adding one, or write the heading by hand.
- **Secret facts.** `--secret key=value` hides that fact, and the value is hidden wherever it appears, except very short or common values (such as `true`, `no` or a single character). Bardo refuses a one-character value and warns about the others (`SECRET_NOT_HIDEABLE`), so put those under `## GM only` instead.
- **Hidden names.** An NPC added with `--shown-as "a hooded pilgrim"` appears under that description until a character learns the real name (`bardo learn wren "…" --name hooded-pilgrim`).
- **Secrets the party learns.** When an NPC confides a secret, `bardo learn wren "…" --secret hooded-pilgrim:carries` tells Bardo that Wren knows it. From then on Wren's view and the party's view show that value instead of `[hidden]`. If another NPC keeps the same words secret, they stay hidden, and Bardo warns `SECRET_STILL_HIDDEN`.
- **Per-character knowledge.** `bardo scene --as wren` shows what Wren alone knows.

The plain commands (`scene`, `history`, `world`) are safe to show to the player. The GM views add `--gm` (for example `bardo scene --gm`) and show everything, so the agent keeps those to itself.

## Names that fit the world

`bardo name --gm` suggests names for a new NPC or character, so the agent does not reuse the same few names in every game. They come from the peoples in the campaign's world pack (`rules/world/pack.json`): each people has its own sound and its own name forms by standing. `--people`, `--at <place>`, `--status`, `--family` and `--parent` shape the result. A place's people is its `people` fact.

```
$ bardo name --gm --people hill --status noble --count 3
GM VIEW (spoilers)
Names (hill, noble): Elder Borur of Clan Korum · Thane Dunur of Clan Drora · Thane Dura of Clan Dubaka.
```

It never offers a name, or a given name, that the campaign already uses. Its output is for the GM, since it suggests names for NPCs whose real name is hidden. The built-in packs (`bardo world pack use default` or `neutral`) come with peoples. Adapt them to your campaign's genre like the rest of the pack. Names follow a people's culture, family and standing, never appearance (see [`docs/adr/0001`](docs/adr/0001-names-come-from-the-campaigns-peoples.md)).

## Files are the truth

A campaign is a folder of Markdown files you can open and read:

- `bardo.json`: the name, party and house style.
- `characters/`, `npcs/`, `places/`, `things/`: one Markdown file for each character, NPC (a character the GM plays), place and thing.
- `rules/`: the rules of play, in your own words.
- `knowledge/`: what each character knows.
- `sessions/`: one log per day of play.
- `story/`: the session zero answers (`session-zero.md`) and the quests (`quests.md`).
- `.bardo/`: Bardo's own history, dice log and undo images. Do not edit it.

Put the folder in git or a backup tool and it is your save game. After you edit a file by hand, run `bardo check`. It lists problems, and `bardo check --accept` adopts your edit.

## Undo

```sh
bardo undo
```

This undoes the latest event: its files, the clock, the fight and the schedule. Its dice rolls stay in the log, marked void, so no one can quietly re-roll a bad result. `bardo history` shows what happened.

## Contributing and security

See [CONTRIBUTING.md](https://github.com/bardo-ttrpg/bardo/blob/main/CONTRIBUTING.md) to work on Bardo, and [SECURITY.md](https://github.com/bardo-ttrpg/bardo/blob/main/SECURITY.md) to report a vulnerability. Changes are listed in [CHANGELOG.md](https://github.com/bardo-ttrpg/bardo/blob/main/CHANGELOG.md).

## Licence

MIT
