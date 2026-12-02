# Security

## Supported versions

Only the latest release of `@bardo-ttrpg/cli` gets security fixes.

## Report a vulnerability

Use GitHub private vulnerability reporting: open the repository's **Security** tab and choose **Report a vulnerability**. Please do not open a public issue for a security problem.

Say what you ran, what happened and what you expected. A campaign folder or a short script that reproduces it helps most.

You can expect a first answer within a week. If the report is valid, a fix and a note in `CHANGELOG.md` follow, and you are credited if you wish. Bardo is a small project run by one person, so there is no bug bounty and no fixed deadline.

## Threat model

Bardo runs on your computer, reads and writes a campaign folder, and calls no AI and no network service.

- **The campaign folder is untrusted input.** A folder you downloaded, or one an agent edited, may hold hostile files: oversized, malformed, linked outside the folder, or forged. Bardo reads them defensively and refuses what it cannot read safely. It never runs campaign content: no scripts, no commands, no code from a file.
- **Player views keep secrets.** `## GM only` text, secret facts and hidden names stay out of everything the player can see, in text and in `--json`, including error messages. `--gm` is the explicit GM view.
- **Bardo writes only its own files.** Journal recovery and undo write only the files Bardo manages (entity files, rules, knowledge, session logs, its world files and `.bardo/`), with content that reads back. They never write agent configuration such as `.claude/settings.json`, `.mcp.json` or `CLAUDE.md`.
- **Bardo rewrites the campaign's `AGENTS.md`.** It is the agent's guide, so it is never one of an event's files: no journal or undo image writes it. Bardo renders it again itself, under the commit lock, after an event that changes `bardo.json` (switching modules, the modules answer, adding a character, the undo of one of those), after `bardo guide --write`, on `bardo check --fix`, and when a command finishes the journal of one that stopped after its event. What goes in is Bardo's own text for the modules that are on, the campaign name and the owner's notes under `## Your notes`. Three things protect it:
  - the campaign name in `bardo.json` must be one line (no line break, no control character, no HTML comment mark, at most 200 characters), as `init --name` has always had it, and the title (and init's README) renders it as plain text. Control, format and default-ignorable characters (variation selectors, tag characters and fillers among them), line and paragraph separators and the blank Braille pattern are dropped. Three are kept where the visible text needs them: one joiner (ZWJ or ZWNJ) between two letters of a joining script such as Persian or Hindi, a ZWJ between the parts of an emoji, and the emoji presentation selector right after an emoji. A name in Latin letters therefore keeps nothing invisible, and no run of hidden characters survives anywhere. Blanks become one space. Markdown and HTML punctuation is escaped, and so are the `:` of `://` and the `.` of `www.`. A forged or hand-edited name therefore cannot make a heading, list, table, emphasis, code span, HTML tag or entity, Markdown link or web-address link. An email address in it can still show as a mail link in a renderer such as GitHub, which links one whatever is escaped. The name can still be words, which the agent reads in the title as it reads any other text in the campaign;
  - a marker line under the title holds the modules and the hash of what Bardo wrote, so Bardo can tell its own text from hand edits;
  - Bardo never writes over hand edits outside `## Your notes`: commands that switch modules refuse with `GUIDE_EDITED` and the others leave the file with a warning, unless the owner passes `--force`, which keeps a copy of the old file in `.bardo/`.
- **Out of scope:** another process on your computer that changes the campaign while Bardo runs and races it on purpose, and a coding agent that you have allowed to run any command. Bardo cannot stop an agent from reading a file it is allowed to read. Keep secrets out of the campaign folder if the agent must not see them: Bardo's secrecy applies to what Bardo prints, not to what an agent reads from the files directly.

## Known limits

These are known and accepted.

- **No `openat` on macOS and Windows.** On Linux, an atomic write creates and renames its temp file through a checked folder descriptor. Elsewhere it checks the path before and after. A hostile process that swaps a folder for a link in between can leave an empty temp file outside the campaign.
- **A folder moved out of the campaign, on Linux.** The checked folder descriptor follows the folder, not its name. If another process moves a folder that is inside the campaign (such as `sessions`) to somewhere outside while a command runs, that command's file still lands in the moved folder. This needs another process acting on purpose, like the other races here.
- **The lock is created by path.** The lock file in `.bardo/` is created by path, so a hostile process that swaps `.bardo` for a link at that moment can leave a `lock` file (pid, host, process-id namespace, time and token, no campaign text) outside the campaign.
- **Case-insensitive file systems.** On macOS and Windows, `npcs/claude.md` is the same file as `npcs/CLAUDE.md`. A coding agent loads such a file as instructions (Claude Code reads `CLAUDE.md`, Codex and OpenCode `AGENTS.md`, Amp `AGENT.md`, Gemini CLI `GEMINI.md`, Qwen Code `QWEN.md`), so an entity or rule file named `claude.md`, `agents.md`, `agent.md`, `gemini.md` or `qwen.md` could put GM-only text in front of the agent. Bardo therefore gives no new id one of those words, on any platform. An explicit `--id claude` is refused. An id Bardo derives from a name steers around them (a character called "Claude" is stored as `npcs/claude-2.md` and still shown as "Claude"). The file gate refuses to write such a file name, in any case, in every folder, with its own code (`AGENT_FILE_NAME`). A campaign that already holds such a file keeps working: Bardo reads it like any other file, a command that would write to it is refused with `AGENT_FILE_NAME`, and `bardo check` warns and says to rename the id and file by hand (Bardo never renames your files). Until then the file is still in front of an agent that opens that folder. CI runs the tests on macOS and Windows as well as Linux.
- **An old unfinished command that names such a file.** A `.bardo/pending.json` left by an earlier build, or by hand, that writes `npcs/claude.md` or a similar file is refused with `BAD_JOURNAL`. Nothing is changed. Check the files, then remove it by hand.
- **The lookalike-character table is partial.** A `## GM only` heading is recognised after control and format characters are stripped, compatibility forms are folded, combining marks and default-ignorable characters are dropped, and common lookalike letters are mapped. A lookalike character not in the table can still defeat the heading.
- **An unreadable header keeps a hidden name in its file name.** If an entity file's header cannot be read at all (no `shown_as` line, no `name` line, an empty file or no header), `bardo check` cannot know which name to hide and shows the file's path as it is. Bardo names its own files by id, so this arises only from a file named by hand. `bardo check --gm` shows real paths anyway.
- **The log ceiling is 256 MB.** `.bardo/events.jsonl` and `.bardo/dice.jsonl` are read whole, so a log under the ceiling can still be slow and use a lot of memory (a log of about 190 MB takes several seconds to read). Over the ceiling, Bardo refuses the log. A session file under its 16 MB cap can exhaust a very small heap.
- **`bardo check` reads every tracked file.** Each file is size-capped, but a campaign with tens of thousands of session or entity files makes `check` slow. Other commands refuse a campaign over the 10,000-entity cap.
- **Player views can over-hide.** To stay safe, a view may hide a harmless word that matches a secret.
- **Some secret values cannot be hidden everywhere.** A value that is one character, `true`, `false`, a word Bardo's own output uses (such as `order` or `name`) or only punctuation cannot be found in prose safely. A one-character value is refused. For the others, Bardo hides the secret field itself and warns `SECRET_NOT_HIDEABLE`, but the same word elsewhere in prose is shown.
- **Small accepted leaks.** Three things reveal limited information to the player, and are accepted for 1.0: the order of a fight's initiative can hint at a hidden stat; the outcome band a check reports gives a range for a hidden total; and when a time advance fires GM-only consequences, the player's view says how many fired (not what they were).
- **Paraphrased leaks.** Bardo hides exact secrets. It cannot stop the agent from paraphrasing a secret it was told with `--gm`. The playtest leak check matches words, so it does not catch a paraphrase either.

## Playtests

The playtest harness (`tools/playtest`) runs real agents inside bubblewrap on Linux: the filesystem is read-only except the run folder and the agent's own state, and host sockets and private folders are hidden. The network stays open because the agents need their model APIs, and agents can still read most files outside the hidden list, such as other projects and most of `~/.config`. Do not run a playtest on a machine with files you cannot let an agent read. See `tools/playtest/README.md`.
