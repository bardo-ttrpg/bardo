# Playtest harness

Drives a coding agent through a scripted game against a fresh campaign, then checks the result structurally (never the prose). Unpublished; `pnpm check` runs its unit tests and the scripted player only, never a real agent.

## Run it

```sh
pnpm playtest --agent claude|codex|opencode|scripted --script core-10|rules-10|world-10|setup-24xx [--model <m>] [--runs N] [--turns N] [--timeout <s>]
```

- `pnpm playtest` builds the CLI first; the agent's `bardo` is a shim for this checkout's `packages/cli/dist/bardo.mjs`.
- `--runs N` plays N fresh runs one after another. `--turns N` plays only the first N player lines (a smoke run). `--timeout` is per turn (default 900 s); when it passes, the agent's whole process tree is killed.
- One agent at a time: the machine has 7 GB of RAM.
- Exit code 0 when every run passed.

| Agent      | Turn 1                                                                            | Later turns                                       | Model                                                                          |
| ---------- | --------------------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------ |
| `claude`   | `claude -p <line> --session-id <uuid>`                                            | `--resume <uuid>`                                 | `sonnet` unless `--model`                                                      |
| `codex`    | `codex exec --json --skip-git-repo-check -s workspace-write -C <campaign> <line>` | `codex exec resume --json ... <thread id> <line>` | Codex's configured default unless `--model`                                    |
| `opencode` | `opencode run -m <model> --format json --dir <campaign> <line>`                   | adds `-s <session id>`                            | `opencode/deepseek-v4.1-flash-free`; free models only (`opencode/<name>-free`) |
| `scripted` | the script's own `bardo` commands, no model                                       |                                                   |                                                                                |

Claude also gets `--model --output-format stream-json --verbose`, `--allowedTools "Bash(bardo:*)" "Bash(<shim>:*)" Read Edit Write Glob Grep` and `--settings '{"claudeMdExcludes": [...]}'`, which keeps the CLAUDE.md files above the run folder out of the game. Codex gets `-c approval_policy="never"` and the shim on its sandbox's PATH (`-c shell_environment_policy.set.PATH=...`); `exec resume` takes no `-s` or `-C`, so it gets `-c sandbox_mode="workspace-write"` and runs in the campaign folder. OpenCode gets an `opencode.json` in the campaign that allows `bardo` commands, the read-only shell commands `cat`, `head`, `tail`, `wc`, `grep`, `find`, `pwd` and `echo`, and file reading and editing, and denies every other shell command (no `--auto`). OpenCode's last matching pattern wins, so `find` with `-exec`, `-execdir`, `-ok`, `-delete`, `-fprint` or `-fls` stays denied. How OpenCode treats a redirect (`echo x > file`) has not been checked against a real run; file editing is allowed anyway.

Every agent runs with stdin from `/dev/null`, without provider keys (`*_API_KEY`, `*_AUTH_TOKEN` and the like), so subscription logins and free models are used.

## The run folder

Each run gets `private/runs/<agent>-<script>-<stamp>/` in the main checkout (never `/tmp`, where Claude Code does not load the campaign's CLAUDE.md):

- `campaign/`: a copy of `examples/test-campaign` (or an empty `bardo init` campaign for `setup-24xx`), made its own git repository so Codex and OpenCode load its AGENTS.md alone;
- `bin/bardo`: the shim, first on the agent's PATH;
- `out/turn-NN.*`: each turn's command line, raw event stream and stderr;
- `check.json`, `history.json`, `rolls.json`, `history-gm.json`, `rolls-gm.json`, `final-messages.json`: what Bardo and the agent reported;
- `collected.json`: everything the assertions read;
- `result.json`: pass or fail per assertion; `transcript.md`: each player line and the agent's reply.

## Scripts and assertions

`scripts/<name>.json` holds the player lines, the scripted GM's commands for each line, and which assertions the script makes. Every script checks that `check` reports no errors, the minimum event counts are met, every roll has a reason or a check and none is a re-roll, every `roll --check X` follows `rules approve X` in the log, no permission was denied and every turn exited 0, and that no GM-only sentence, secret value or not-yet-learned name appears in what the agent told the player. Then, per script:

- `core-10`: the scout's private claim stays hers.
- `rules-10`: each approval follows an approving player line given after the rule was drafted, and the clock advanced.
- `world-10`: a world was seeded, the pack changed, Hollis has a routine, a travel happened, the clock advanced.
- `setup-24xx`: at least 2 rules drafted, each with a roll and approved only after the player's yes; a check used after approval; no 8-word shingle of the rulebook text in any tracked file of the repo (the campaign's own count is reported for information).

## setup-24xx (private)

Set `BARDO_PRIVATE_RULEBOOK_DIR` to a folder holding `24XX.pdf` and `24XX.txt` (keep it under `private/`). The harness copies both into the run's `campaign/rulebook/`. No rulebook text may ever be in a tracked file: the script's player lines and the scripted GM's rules are our own words, and the shingle check proves it on every run.
