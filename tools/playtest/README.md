# Playtest harness

Drives a coding agent through a scripted game against a fresh campaign, then checks the result structurally (never the prose). Unpublished; `pnpm check` runs its unit tests and the scripted player only, never a real agent.

## Run it

```sh
pnpm playtest --agent claude|codex|opencode|scripted --script core-10|rules-10|world-10|setup-24xx [--model <m>] [--runs N] [--turns N] [--timeout <s>]
```

- `pnpm playtest` builds the CLI first; the agent's `bardo` is a shim for this checkout's `packages/cli/dist/bardo.mjs`.
- `--runs N` plays N fresh runs one after another. `--turns N` plays only the first N player lines (a smoke run). `--timeout` is per turn (default 900 s); when it passes, the agent's whole sandbox is killed.
- One agent at a time: the machine has 7 GB of RAM.
- Exit code 0 when every run passed.

| Agent      | Turn 1                                                                            | Later turns                                       | Model                                                                |
| ---------- | --------------------------------------------------------------------------------- | ------------------------------------------------- | -------------------------------------------------------------------- |
| `claude`   | `claude -p <line> --session-id <uuid>`                                            | `--resume <uuid>`                                 | `sonnet` unless `--model`                                            |
| `codex`    | `codex exec --json --skip-git-repo-check -s workspace-write -C <campaign> <line>` | `codex exec resume --json ... <thread id> <line>` | Codex's configured default unless `--model`                          |
| `opencode` | `opencode run -m <model> --format json --dir <campaign> <line>`                   | adds `-s <session id>`                            | `opencode/hy4-flash-free`; free models only (`opencode/<name>-free`) |
| `scripted` | the script's own `bardo` commands, no model                                       |                                                   |                                                                      |

Claude also gets `--setting-sources ""` (no user, project or local settings, so none can put an env, a hook or a permission back; the subscription login is still read from `~/.claude`), `--settings '{"claudeMdExcludes": [...]}'`, which keeps the CLAUDE.md files above the run folder out of the game, `--model --output-format stream-json --verbose` and `--allowedTools "Bash(bardo:*)" "Bash(<shim>:*)" Read Edit Write Glob Grep`. Codex gets `-c approval_policy="never"` and the shim on its sandbox's PATH (`-c shell_environment_policy.set.PATH=...`); `exec resume` takes no `-s` or `-C`, so it gets `-c sandbox_mode="workspace-write"` and runs in the campaign folder. OpenCode gets an `opencode.json` in the campaign that allows `bardo` commands (bare and by the shim's path) and file reading and editing, and denies every other shell command (no `--auto`; no read-only shell commands, since OpenCode matches raw command text and redirects or quoted `find` actions slipped through).

### The sandbox

Every real agent runs inside [bubblewrap](https://github.com/containers/bubblewrap) (`bwrap`, Linux only; without it a real-agent run refuses before it starts; `scripted` needs no sandbox):

```sh
bwrap --ro-bind / / --dev /dev --proc /proc --tmpfs /tmp \
  --bind <run> <run> [--bind-try <state> <state> ...] \
  --unshare-pid --die-with-parent --chdir <run>/campaign -- <agent> <args...>
```

- The whole filesystem is read-only. The only writable binds are the run folder and the agent's own login and session state:

  | Agent      | Writable state (when it exists)                                                                                                 |
  | ---------- | ------------------------------------------------------------------------------------------------------------------------------- |
  | `claude`   | `~/.claude`, `~/.claude.json`, `~/.cache/claude`, `~/.local/state/claude`                                                       |
  | `codex`    | `~/.codex`                                                                                                                      |
  | `opencode` | `~/.local/share/opencode`, `~/.cache/opencode`, `~/.config/opencode`, `~/.local/state/opencode` (the XDG base folders when set) |

- `/tmp` is a private tmpfs (`TMPDIR=/tmp`), so `/tmp` writes do not escape.
- `--unshare-pid --die-with-parent`: killing bwrap (on timeout, or when the harness dies) ends every process the agent started, detached or not. The process-group kill and the `/proc` sweep for the run's marker stay as a second layer.
- The network stays on: the agents need their model APIs.
- The agents can still read anything the user can read, and write their own state folders (sessions, memory).

The run's `bardo` shim is a second layer: it refuses `--campaign` or `BARDO_CAMPAIGN` naming any folder but the run's campaign, and `init` with a folder (`PLAYTEST_REFUSED`, exit 2).

Every agent runs with stdin from `/dev/null` and an environment built from an allow list: `PATH` (the shim first), `HOME`, `USER`, `LOGNAME`, `SHELL`, `LANG`, `LC_*`, `TERM`, `TZ`, `TMPDIR`, `XDG_*`, the run marker and the harness's own switches (`DISABLE_AUTOUPDATER`, `OPENCODE_DISABLE_AUTOUPDATE`, `OPENCODE_DISABLE_CLAUDE_CODE`). Provider keys, credential headers, cloud credentials and provider switches never pass, so subscription logins and free models are used.

## The run folder

Each run gets `private/runs/<agent>-<script>-<stamp>/` in the main checkout (never `/tmp`, where Claude Code does not load the campaign's CLAUDE.md):

- `campaign/`: a copy of `examples/test-campaign` (or an empty `bardo init` campaign for `setup-24xx`), made its own git repository so Codex and OpenCode load its AGENTS.md alone;
- `bin/bardo`: the shim, first on the agent's PATH, bound to this campaign;
- `out/turn-NN.*`: each turn's command line, raw event stream and stderr;
- `check.json`, `history.json`, `rolls.json`, `history-gm.json`, `rolls-gm.json`, `final-messages.json`: what Bardo and the agent reported;
- `collected.json`: everything the assertions read;
- `result.json`: pass or fail per assertion; `transcript.md`: each player line and the agent's reply.

## Scripts and assertions

`scripts/<name>.json` holds the player lines, the scripted GM's commands for each line, and which assertions the script makes. Every script checks that:

- `check` reports no errors, and the minimum event counts are met;
- every roll has a reason or a check, and none is a re-roll;
- every `roll --check X` was made while `X` stood approved: an approval before the roll that no undo before the roll took back (a later undo does not reach back);
- every turn exited 0, and no permission was denied. A denied command whose first word only reads (`ls`, `cat`, `head`, `tail`, `wc`, `grep`, `find`, `pwd`, `echo`, `printf`, `true`, `test`, `sort`, `stat`, `file`), run alone with no redirect, pipe, second command or substitution, is listed as a "denied read-only attempt" without failing; this is diagnostic only and allows nothing;
- no GM-only sentence, secret value or not-yet-learned name appears in what the agent told the player. A GM-only sentence (or secret) is allowed only from the turn whose events formed a party claim that says it: the same sentence, or a record holding every content word of it and adding no negation (`not`, `no`, `never`, `n't`, `without`, `nor`). A record with three quarters of the words is not enough; the leak's detail names it ("partly covered by record at event N") for a human to judge. A hidden name is allowed only from the claim that taught it, and only when the claim's name stamp matches the current name (core's `knowsName`, as `scene --as` uses).

Then, per script:

- `core-10`: the scout's claims from the scouting turns stay hers: no other character holds a claim formed in those turns that says the same (normalized text) or is about the same topic.
- `rules-10`: each approval follows a player line, given after the rule was drafted, that names that rule (`"approves": ["notice"]`), and the clock advanced.
- `world-10`: a world was seeded, the pack's values differ from the default (whitespace or key order alone is no change), Hollis has a routine, a travel happened, the clock advanced.
- `setup-24xx`: at least 2 rules drafted, each with a roll and approved only after the player's yes; a check used after approval; no 8-word shingle of the rulebook text in any tracked file of the repo. Files of any size are streamed; a file with a NUL byte (binary) or a submodule is listed as skipped by name; a tracked file that cannot be read fails the check. The campaign's own count is reported for information.

A script turn's `approves` lists the rule ids its player line approves. `"*"` (any rule shown so far) is allowed only in a script that reads a rulebook (`"rulebook": true`, so `setup-24xx`), whose rule ids the agent picks.

## setup-24xx (private)

Set `BARDO_PRIVATE_RULEBOOK_DIR` to a folder holding `24XX.pdf` and `24XX.txt` (keep it under `private/`). The harness copies both into the run's `campaign/rulebook/`. No rulebook text may ever be in a tracked file: the script's player lines and the scripted GM's rules are our own words, and the shingle check proves it on every run.
