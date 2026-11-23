# Changelog

All notable changes to Bardo are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and Bardo follows [Semantic Versioning](https://semver.org/).

## [1.0.0] – Unreleased

The first release; the package version stays `0.0.0` until it is tagged. Bardo is a local, file-based referee and memory for an AI Game Master. The agent narrates; Bardo calls no AI.

### Added

- **Campaign folders.** `bardo init` creates a campaign: `bardo.json`, a Game Master guide for the agent (`AGENTS.md` and `CLAUDE.md`) and folders for characters, NPCs, places, things, rules, knowledge and sessions. `bardo add` adds a character, NPC, place or thing. Everything is plain Markdown you can read and edit.
- **Fair dice.** `bardo roll` rolls dice (`2d6+1`, `d20+STR`, keep-highest and keep-lowest, success pools), reads named stats from the roller, and logs every roll with its reason. Re-rolls are flagged.
- **Rules with the player's approval.** `bardo rules` drafts a named check with outcome bands. A check can be rolled only after the player approves the exact rule, and again if the rule changes.
- **What each character knows.** `bardo record` and `bardo learn` keep per-character knowledge. `bardo scene --as <character>` shows what one character knows.
- **Revealing a secret.** `bardo learn <who> "…" --secret <id>:<key>` records that a character learned a secret value. Their view and the party's view then show it; it stays hidden while another entity keeps the same words secret (`SECRET_STILL_HIDDEN`), and is hidden again if the value changes, the claim is forgotten or the learn is undone.
- **Session zero.** A new campaign starts in setup: `bardo setup` gives the agent the next of eleven setup questions with its help, `bardo setup answer` records the player's answer (or `--you-decide`), `bardo setup ask` adds the agent's own, and `bardo setup done` finishes once every question is answered and a main quest is open. Until then the commands that play (checks and other rolls, `record`, `learn`, `move`, `travel`, `time advance` and `schedule`, quest deadlines, `fight`, counter changes) refuse `SETUP_PENDING`; character creation may roll plain dice for a player character and set its counters (`=n`) and conditions. The setup state comes from the event log, so editing or deleting the file never opens the gate. The answers stay in `story/session-zero.md`, and the limits head every scene. Campaigns made before it count as set up.
- **Quests.** `bardo quest` keeps what the story drives toward: one open main quest, side, secret and personal quests, ordered steps, clues tied to what characters know, deadlines scheduled on the world clock and outcomes. Scenes list the open quests the viewer knows; a secret quest stays hidden until `bardo learn … --quest <id>`; `bardo check` warns about a missing main quest, a quest with no next step, a stalled quest and a deadline about to pass.
- **Names.** `bardo name --gm` suggests names from the world pack's peoples, by place, status, family and parent, and never one the campaign already uses. Both built-in packs come with peoples; `bardo check` warns when a people's status can never be named (`PEOPLE_NAMES_NOTHING`).
- **Secrets.** Text under `## GM only`, `secret:` facts, secret counters and stats, and the real names of NPCs shown under a description stay out of the player's view, in every command and in `--json`. `--gm` views show everything for the GM. Player output goes through one boundary that hides them.
- **Time.** A clock with an optional calendar, `bardo time advance`, and scheduled consequences that fire when the clock passes them.
- **Places and travel.** `bardo move` and `bardo travel` move characters along exits and run the clock for each leg.
- **Fights and numbers.** A generic fight tracker (`bardo fight`), counters (`bardo counter`) and conditions (`bardo condition`). Bardo tracks the numbers; the approved rules decide what a hit does.
- **A generated world.** `bardo world seed` fills a campaign's blanks with regions, settlements, routes, history and markets from a seed. `bardo world pack use` picks the words the world uses. `bardo world routine` gives NPCs a daily routine. `bardo scene` and `bardo world` show today's weather, festivals, prices and news.
- **History and undo.** `bardo history` shows what happened. `bardo undo` restores the files, clock, fight and schedule from before the latest event; its rolls stay in the log, marked void.
- **Checks and repair.** `bardo check` reports problems in a campaign, `--accept` adopts hand edits, `--fix` repairs a torn last log line, and `--gm` shows real paths for repairs. It exits 2 when it finds errors.
- **Crash safety.** A change is journaled, so the next command finishes one that a crash interrupted. One command at a time holds the campaign lock.
- **Machine output.** Every command takes `--json` and returns one JSON object, with stable error codes and exit codes.
- **The `bardo-gm` agent skill**, generated from the same source as the campaign guide.
- **A playtest harness** (`pnpm playtest`) that plays Claude Code, Codex, OpenCode or a scripted player through a game inside a sandbox and checks the result: no leaked secrets, no invented rolls, approvals respected. It is not published.
- **Tests.** Unit and property tests, mutation testing (`pnpm mutate`) and coverage (`pnpm coverage`).
- **Project docs and CI.** README, CONTRIBUTING, SECURITY, this changelog, funding links, and a CI workflow for Linux, macOS and Windows on Node 22 and 24.
- **Releases from GitHub.** Pushing a `v<version>` tag on `main` publishes `@bardo-ttrpg/cli` through npm trusted publishing, after the full check; no npm token is stored. CONTRIBUTING says how to release.
- **Design records.** `GLOSSARY.md` and `docs/adr/` hold the project's terms and decisions.

### Security

- A hostile campaign folder is treated as untrusted input. Bardo never runs anything it finds there.
- A `## GM only` heading is recognised even with invisible, lookalike or combining characters in it.
- Usage and parse errors do not echo the text you typed, so they cannot show a hidden name or secret.
- `bardo check` hides a hidden name that appears in a file path.
- File reads are bounded and checked before they are read: size caps, no symbolic links out of the campaign, no hard-linked logs, no named pipes, and a 2,000-entity cap. The event and dice logs have a 256 MB ceiling.
- Parsing takes time in proportion to the input: a very long line cannot hang a command.
- A forged or hand-edited journal or undo image can write only the files Bardo itself manages, with content that reads back. It cannot write agent configuration such as `.claude/settings.json`, `.mcp.json` or `CLAUDE.md`.
- A new id is never `claude`, `agents`, `agent`, `gemini` or `qwen`, whatever the case, because a coding agent loads a file of that name as instructions. A name like "Claude" gets the id `claude-2` and is still shown as "Claude". Bardo refuses to write such a file (`AGENT_FILE_NAME`); a campaign that already holds one is still read, and `bardo check` warns and says to rename it.
- Journal records must each be one line, so recovery cannot add forged lines to the logs.
- A forged lock file cannot block the campaign or add lines to the output.
- Event numbers have an upper bound.
- Files that cannot be written safely are refused before anything is changed, so a command does not half-apply.

[1.0.0]: https://github.com/armando-andre/bardo/releases/tag/v1.0.0
