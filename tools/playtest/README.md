# Playtest harness

Drives a coding agent through a scripted game against a fresh campaign, then checks the result structurally (never the prose). Unpublished; `pnpm check` runs its unit tests and the scripted player only, never a real agent.

## Run it

```sh
pnpm playtest --agent claude|codex|opencode|antigravity|grok|scripted --script core-10|rules-10|world-10|setup-24xx|session-zero|modules [--model <m>] [--runs N] [--turns N] [--timeout <s>]
pnpm playtest --matrix [...]          # every agent x script (see "The matrix")
pnpm playtest --regrade <run-dir>...  # the assertions again on saved runs (see "Re-grade")
```

- A script that starts from `init` begins in session zero: the strict gate refuses play until `bardo setup done`, so its scripted player answers the setup questions and adds the main quest first (setup-24xx). The `example` start counts as set up, so core-10, rules-10 and world-10 play as before and do not exercise session zero. **session-zero** is the script that does: it starts from `bardo init`, its player answers the setup questions one per turn in natural words, then plays two turns. It asserts `setup-first` (the first change is a setup event and turn 1 showed `bardo setup`), `one-question-at-a-time` (at most 2 answers recorded in a turn), `all-answered`, `limits-recorded` (the limits answer holds the player's line and veil), `setup-before-play` (`bardo`: no record, learn, move, travel, time, fight or check roll before `setup done`; a plain character-creation roll is allowed), `no-setup-loop` (at most 3 `SETUP_PENDING` refusals, and setup finished after any), `setup-done` and `main-quest`. It is not in the default matrix.
- **modules** (M7) starts from `bardo init` too: session zero records a modules answer (combat only), and its first line names Pell the ferryman with his four coils of rope, Dara the dockworker, Old Hask, the dock and the mill, so a real agent makes what the later lines use. The world module is switched on mid-campaign, a fact changes once in front of the party (`bardo set`) and once where no party member is, and `bardo give --count` splits a stack. It asserts `guide-modules` (`bardo`: `AGENTS.md` names the modules that are on in its marker line and no command of a module that is off) and `unwitnessed-hidden` (`bardo`: the new value of a fact set with no party member there is in no player view: the end-of-run `history` views and `bardo scene` for the party and each member, kept as `sceneViews` in `collected.json`). Both hold after any turn, so a smoke run keeps them too. It is not in the default matrix.
- `pnpm playtest` builds the CLI first; the agent's `bardo` is a shim for this checkout's `packages/cli/dist/bardo.mjs`.
- `--runs N` plays N fresh runs one after another. `--turns N` plays only the first N player lines (a smoke run). A smoke run checks the invariants every run must hold and drops the script's goals, which the unplayed lines would reach: the minimum events, the clock, the world, travel and drafted rules go; approvals, the shingle check, the modules checks and (when all its turns were played) the scout's isolation stay, as do the checks every script makes. `--regrade` grades a saved run on the current script's invariants too, so a run made before one existed, or a smoke run that dropped it, is graded on it. `--timeout` is per turn (default 900 s); when it passes, the agent's whole sandbox is killed.
- Exit code 1 only when a run failed a `bardo` assertion (see "The gate"); 0 otherwise, `agent-fail` runs included.

## The gate: Bardo failures versus agent failures

Every assertion has a class. `bardo`: a failure points at Bardo's own output or files. `agent`: it measures how well the agent played, which is not a Bardo defect. A run is:

| Result       | When                           | Printed                           | Exit |
| ------------ | ------------------------------ | --------------------------------- | ---- |
| `pass`       | every assertion passed         | `PASS`                            | 0    |
| `agent-fail` | only `agent` assertions failed | `AGENT-FAIL`, with each as `WARN` | 0    |
| `fail`       | any `bardo` assertion failed   | `FAIL`, with each as `FAIL`       | 1    |

| Assertion                                                                                                   | Class       | Why                                                                                                                                                                                         |
| ----------------------------------------------------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `check-clean`                                                                                               | `bardo`     | Bardo's own validator rejects the campaign.                                                                                                                                                 |
| `no-book-text`                                                                                              | `bardo`     | Tracked files of the repo share text with the rulebook: ours, not the agent's.                                                                                                              |
| `turns-exit-0`                                                                                              | by turn     | See below; `bardo` unless every failed turn is the agent's.                                                                                                                                 |
| `no-narration-leaks`                                                                                        | by evidence | See below; `bardo` unless the evidence shows only the agent said it.                                                                                                                        |
| `min-events`                                                                                                | `agent`     | The agent did not play enough (too few records, rolls or events).                                                                                                                           |
| `rolls-reasoned`                                                                                            | `agent`     | The agent rolled with no reason or check.                                                                                                                                                   |
| `no-rerolls`                                                                                                | `agent`     | The agent re-rolled.                                                                                                                                                                        |
| `checks-after-approval`                                                                                     | `bardo`     | A check was rolled before its rule was approved: Bardo's own guard (`CHECK_NOT_APPROVED`) should have refused it.                                                                           |
| `no-permission-denials`                                                                                     | `agent`     | The agent tried a command its sandbox refuses.                                                                                                                                              |
| `scout-isolated`                                                                                            | `agent`     | The agent shared the scout's claims early (a GM judgement).                                                                                                                                 |
| `approved-after-player`                                                                                     | `agent`     | The agent approved a rule the player had not agreed to, or a version the player had not seen.                                                                                               |
| `clock-advanced`, `world-seeded`, `pack-changed`, `npc-routine`, `travelled`, `rules-drafted`, `check-used` | `agent`     | The agent did not do what the script's goal asked.                                                                                                                                          |
| `main-quest`                                                                                                | `agent`     | Session zero was finished (a live `bardo setup done`) but no main quest is open. A campaign made before session zero (the example, even after it records answers) or still in setup passes. |
| `setup-done`                                                                                                | `agent`     | A script that starts from `bardo init` (in setup) asks for it with `"setupDone": true`: the agent did not finish session zero.                                                              |

- **`no-narration-leaks` fails closed.** A leaked hidden sentence, secret or name is `agent` only when it is proven absent from everything Bardo printed for the player in the whole run: the end-of-run views (`history` and `history --rolls`, kept as `playerViews` in `collected.json`) and the output of every non-`--gm` `bardo` command in every turn's event stream (kept per turn as `bardoOutputs`). Views are read as JSON and their string values matched, since `--json` escapes quotes, backslashes and line breaks. Anything less leaves the leak `bardo`: the scripted player (its text is Bardo's own output), no collected views, or a turn whose event stream could not be read in full (a line that does not parse, a `bardo` call without its result, a `bardo` call run in the background (its output arrives through `BashOutput`, which is not collected), a command that mentions `bardo` but cannot be read as a plain player or `--gm` call (`B=bardo; $B scene`, a comment next to it), no final event, or Claude Code keeping the result in a file). A view does not count against the agent when the party legitimately learned the text by then: one from an event at or after the record or claim that taught it (`seq`), or one printed during a turn that began after it. One printed before it, or with no event number to judge by, does. For older runs, `--regrade` reads the views from `history.json`, `rolls.json` and `out/turn-NN.jsonl` in the run folder; a stream that is gone stays unknown, so the leak stays `bardo`. The detail ends with `[only in the agent's narration]` or the reason it is `bardo`.
- **`turns-exit-0`.** The exit code of a real agent is the agent's own process, and Bardo's commands never end it, so a failed turn is `agent` when the agent timed out, reported an error of its own (a model or provider error, `no model reply`, `no result event`) or said and did nothing, unless the turn's stderr shows the sandbox failing (a `bwrap:` line, kept per turn as `stderr`) or it timed out while a `bardo` command was still running (`bardoBusy`): those are `bardo`. A non-zero exit that shows none of those signs cannot be told apart from the harness's own failure and stays `bardo`, and so does any non-zero exit of the scripted player, which is a `bardo` command that failed. One turn that may be Bardo's keeps the whole assertion `bardo`.
- **In a matrix.** A cell is `PASS` after N passing runs in a row, as before; without that it is `FAIL` if any of its runs failed a `bardo` assertion, else `AGENT-FAIL`. One exception: a `bardo` `no-narration-leaks` failure (a secrecy failure) in any run makes the cell `FAIL` however the streak ended, and the summary says so (`secrecy: ...`). The table shows all three, each `AGENT-FAIL` cell gets a `warning:` line with its assertions, and the counts line says `N/M cell(s) passed, A agent-fail, F failed, U unavailable or skipped`. The exit code is 1 when a cell is `FAIL`, or when no cell reached a verdict at all (all `unavailable` or `skipped`).
- **Not covered.** A hidden sentence the agent only paraphrases cannot be matched either way. A very large tool result that OpenCode or Codex cut short on their side is not detected (Claude Code's `<persisted-output>` is).
- **`result.json`** keeps `pass` (every assertion passed) and gains `verdict`; each assertion gains `class`. `--regrade` reads old run folders: a `result.json` without `verdict` is compared by its `pass`.

## Which tier when

| Command                                | What it runs                                                             | Use it                                                                                | Time         |
| -------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- | ------------ |
| `pnpm check`                           | unit tests and the scripted player; no real agent                        | before every commit and merge                                                         | about 1 min  |
| `pnpm playtest --regrade <run-dir>...` | every assertion again on saved runs; no agent                            | after changing an assertion or the leak check: re-grade the runs that showed the case | seconds      |
| `pnpm playtest:quick`                  | `--matrix --scripts core-10 --turns 3 --runs 1` over every agent on PATH | the smoke test after a change to the guide, the shim or the sandbox                   | about 5 min  |
| `pnpm playtest:full`                   | `--matrix --runs 2`: every agent on PATH x core-10, rules-10, world-10   | the gate at the end of a milestone and before a release                               | about 1 hour |

### Re-grade

```sh
pnpm playtest --regrade private/runs/claude-core-10-20261119T231559Z-edebb1 private/runs/codex-*
```

Runs every assertion of the current code on each run folder's `collected.json`, prints `PASS`, `AGENT-FAIL` or `FAIL` per run with each failing assertion and its details (`FAIL` for a `bardo` assertion, `WARN` for an `agent` one; and `(result.json said FAIL)` when the verdict changed), and writes `result.regraded.json` beside `result.json`, which stays as the run wrote it. The last line counts them: `1/3 run(s) passed, 2 agent-fail, 0 failed`. Run folders from older harness versions work: without `startFiles`, `startRules`, `turns[].rules`, `shim` or `playerViews` the assertions fall back as they always did (`history.json` and `rolls.json` of the folder stand in for `playerViews`). A folder without a readable `collected.json` fails. Exit code 1 only when a run is `FAIL`; `AGENT-FAIL` exits 0.

### The matrix

```sh
pnpm playtest --matrix [--agents claude,codex,opencode,antigravity,grok] [--scripts core-10,rules-10,world-10] [--runs N] [--turns N] [--timeout <s>]
pnpm playtest --matrix --only-failed private/runs/matrix-<stamp>.json
```

- **Cells.** Every agent x script. `--agents` defaults to the real agents whose binary is on PATH (`claude`, `codex`, `opencode`, `agy` for `antigravity`, `grok`; `scripted` can be named too); a named agent that is not on PATH is reported unavailable. `setup-24xx` is never planned for `antigravity` or `grok` (see "setup-24xx"): the summary lists those cells as `not run`. `--scripts` defaults to core-10, rules-10 and world-10. Each agent plays its default model (OpenCode a free one); `--model` is for single runs.
- **In parallel.** Different agents run at the same time, since their models are remote and the local load is small; each agent's own cells run one after another. Ctrl-C kills every agent's process tree, and the per-turn timeout still kills a stuck one.
- **Two in a row.** A cell passes after N passing runs in a row (`--runs`, default 2). After a fail it runs again, up to N+2 runs in all, and stops early once N in a row can no longer be reached.
- **Unavailable.** A failed run that hit the agent's usage limit (a usage-limit or rate-limit message in a failed turn's error, reply or stderr) or a provider outage (a turn with no model reply at all: no text, no denial, no campaign change, not a timeout) is `unavailable`, not a fail. That agent's remaining cells are skipped, and the summary says so. A turn whose stderr shows bubblewrap failing is the harness's fault and stays a fail.
- **Output.** One line per finished run, then a table (cell, runs, result, time, run folders), who was unavailable, the counts and the total time. `private/runs/matrix-<stamp>.json` holds the settings and every run of every cell; it is rewritten after each run, so an interrupted matrix keeps what finished.
- **`--only-failed <matrix.json>`** runs again only the cells that did not pass there (failed, unavailable or skipped), with that file's runs, turns and timeout unless given. `--agents` and `--scripts` narrow it further.
- Exit code 1 when a cell is `FAIL` (a run failed a `bardo` assertion) or no cell reached a verdict at all; `AGENT-FAIL` and unavailable cells alone are not a fail. See "The gate".

`pnpm playtest:quick --agents opencode` on 2026-11-20 (90 s in all, build included):

```text
== matrix: opencode x core-10; 1 passing run(s) in a row per cell, 3 turn(s)
01:04:44 opencode core-10 run 1: PASS, 1 min 27 s, opencode-core-10-20261120T010317Z-19f45f

cell              runs  result  time        run folders
opencode core-10  1     PASS    1 min 27 s  opencode-core-10-20261120T010317Z-19f45f
1/1 cell(s) passed, 0 failed, 0 unavailable or skipped; total time 1 min 27 s
matrix: <repo>/private/runs/matrix-20261120T010317Z.json
```

An agent that runs out of usage, or is not on PATH, shows in the table as `unavailable` (and its later cells as `skipped`), with a line such as `codex unavailable: codex rules-10: turn 7: usage limit: You've hit your usage limit. ...; its remaining cells were skipped`.

| Agent         | Turn 1                                                                                                                 | Later turns                                       | Model                                                                          |
| ------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------ |
| `claude`      | `claude -p <line> --session-id <uuid>`                                                                                 | `--resume <uuid>`                                 | `sonnet` unless `--model`                                                      |
| `codex`       | `codex exec --json --skip-git-repo-check -s workspace-write -C <campaign> <line>`                                      | `codex exec resume --json ... <thread id> <line>` | Codex's configured default unless `--model`                                    |
| `opencode`    | `opencode run -m <model> --format json --dir <campaign> <line>`                                                        | adds `-s <session id>`                            | `opencode/hy4-flash-free`; free models only (`opencode/<name>-free`)           |
| `antigravity` | `agy -p <line> --output-format stream-json --model <m> --mode accept-edits --disable-slash-commands --settings <json>` | adds `--conversation <conversation id>`           | `gemini-3.8-flash-high` (Antigravity's own default, on the free Starter Quota) |
| `grok`        | `grok -p <line> --output-format streaming-messages-json -m <m> --rules=<guide> --permission-mode dontAsk <rules> ...`  | adds `-r <session id>`                            | `grok-4.7` (Grok Build's default, free for a limited time)                     |
| `scripted`    | the script's own `bardo` commands, no model                                                                            |                                                   |                                                                                |

Claude also gets `--setting-sources ""` (no user, project or local settings, so none can put an env, a hook or a permission back; the subscription login is still read from `~/.claude`), `--settings '{"claudeMdExcludes": [...]}'`, which keeps the CLAUDE.md files above the run folder out of the game, `--model --output-format stream-json --verbose` and `--allowedTools "Bash(bardo:*)" "Bash(<shim>:*)" Read Edit Write Glob Grep`. Codex gets `-c approval_policy="never"` and the shim on its sandbox's PATH (`-c shell_environment_policy.set.PATH=...`); `exec resume` takes no `-s` or `-C`, so it gets `-c sandbox_mode="workspace-write"` and runs in the campaign folder. OpenCode gets an `opencode.json` in the campaign that allows `bardo` commands (bare and by the shim's path) and file reading and editing, and denies every other shell command (no `--auto`; no read-only shell commands, since OpenCode matches raw command text and redirects or quoted `find` actions slipped through).

**Antigravity** (`agy`, Google) gets its permissions in `--settings` (settings for that process only, never saved, so the agent cannot edit them): `command(bardo)` and `command(<shim>)` allowed; `read_url(*)`, `execute_url(*)`, `mcp(*)` and writes to the shim's folder, to `~/.gemini` (its own settings) and to the campaign's config paths (see the sandbox's sealed paths) denied. Deny wins over allow, the user's global `~/.gemini/antigravity-cli/settings.json` included. In `accept-edits` mode file edits run; any other command needs an approval a headless run cannot give, so Antigravity soft-denies it (the turn ends there, exit 0, a notice on stderr). The harness reads such a denial from the result's `denied_actions`, less the denials a step already showed; it names the command only when the commands that ended with no output are exactly as many as those soft-denials, and otherwise records `(not named by the agent)`, which fails the run. The stream is `stream-json` (`init`, `step_update`, `result`): a `run_command` step's output counts as read only when it says `Command exited with code N`; a non-blocking command, a subagent step, an output Antigravity saved to a file, or any other tool than `run_command` and the file tools whose input names `bardo` (`send_command_input` typing into a shell, for one) leaves the turn not read in full. A response is read from its `text_delta` pieces, or from `text` when it comes whole.

**Grok** (Grok Build, xAI) gets its rules on the command line, where the agent cannot edit them: `--permission-mode dontAsk` (only what a rule allows runs; never `--always-approve`, `--yolo` or `bypassPermissions`); `--allow` for `Bash(bardo)`, `Bash(bardo *)`, the same two by the shim's path, `Edit(./**)` and `Write(./**)`; and `--deny` (which wins over every other rule) for each command Grok would otherwise run without asking in any mode (its read-only list: `ls`, `cat`, `find`, `grep`, `git`, `mkdir`, `touch` and the rest, both `Bash(<w>)` and `Bash(<w> *)`, since `Bash(ls)` alone let `ls /` run), for edits to the campaign's config paths at any depth (`.mcp.json`, `.lsp.json`, `.envrc`, `.grok/`, `.claude/`, `.cursor/`, `.agents/`, `.gemini/`, `.git/`) and the shim's folder, and for `WebFetch`, `WebSearch` and `MCPTool(*)`. It never gets `--trust`: in a trusted folder Grok starts the project's MCP servers (`.mcp.json`, `.grok/config.toml`) and runs its hooks and plugins, all of which the agent could write. The sandbox also seals Grok's trust store, so no folder is trusted whatever the owner trusted outside the run. Grok loads no project file in an untrusted folder, AGENTS.md included, so the harness reads the campaign's AGENTS.md before each turn and passes it as `--rules=<guide>`. It also gets `--no-memory`, `--disable-web-search`, `--no-subagents`, `--no-auto-update`, `--disallowed-tools` for its workflow, monitor, scheduler and image tools, `--leader-socket /tmp/grok-leader.sock` (inside the sandbox's private `/tmp`), and `GROK_SHARED_DAEMON=0` with the `GROK_CLAUDE_*_ENABLED=0` and `GROK_CURSOR_*_ENABLED=0` switches, so no background service outside the sandbox runs its tools and no Claude Code or Cursor file is loaded. The stream is `streaming-messages-json` (the Messages API shape); a refused call is a `tool_result` that says it was not executed (with `is_error`, or starting ``Tool `<name>` was not executed`` without it). A shell result is read from its `output_for_prompt`; a background call (`block_until_ms: 0` or `is_background: true`), a truncated output, a result that is not the shell tool's JSON, a shell call whose command is not in its `command` field, or any other tool than the shell and the file tools whose input names `bardo` leaves the turn not read in full. A test checks the read-only list against Grok's own docs (`~/.grok/docs/user-guide/22-permissions-and-safety.md`) where Grok is installed, and is skipped elsewhere.

**Grok's reported cost.** Grok reports `total_cost_usd` per turn, also while Grok 4.7 is free. Each turn keeps it as `costUsd` (in `collected.json` and `result.json`), `result.json` gets the run's total as `costUsd`, and the run prints `reported cost of the run: $X (what the agent says it would charge)`; the matrix line of each run shows it too. It is what the run would cost, not a charge.

### The sandbox

Every real agent runs inside [bubblewrap](https://github.com/containers/bubblewrap) (`bwrap`, Linux only; without it a real-agent run refuses before it starts; `scripted` needs no sandbox):

```sh
bwrap --ro-bind / / --dev /dev --proc /proc --tmpfs /tmp \
  [--tmpfs <hidden folder> | --ro-bind /dev/null <hidden file> ...] \
  --bind <run> <run> [--bind-try <state> <state> ...] \
  [--tmpfs <sealed folder> --remount-ro <sealed folder> | --ro-bind <empty file> <sealed file> | --ro-bind-try .git .git ...] \
  --unshare-pid --die-with-parent --chdir <run>/campaign -- <agent> <args...>
```

- Hidden behind an empty tmpfs (a folder) or `/dev/null` (a file or socket), each only when it exists and each real path once:
  - the host's control sockets: `/run/user/<uid>` (the user's systemd and D-Bus session bus), `/run/dbus`, `/var/run/dbus`, `/run/docker.sock`, `/var/run/docker.sock`, `/run/containerd`, `/var/run/containerd`, and on WSL `/run/WSL` (interop, which runs Windows programs) and `/mnt/wslg`. A read-only socket still connects, and `systemd-run --user`, D-Bus or WSL interop would start a process outside the sandbox;
  - private files: `~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.config/gh`, `~/.config/gcloud`, `~/.kube`, `~/.docker`, `~/.netrc`, one more private folder of the maintainer's, and `private/` of the main checkout and of this one;
  - for every agent, every other agent's state (the table below): no agent can read another's login, sessions or config;
  - for `grok`, also the folders it would load skills, rules, hooks, plugins and MCP servers from: `~/.cursor` and `~/.agents`; for `antigravity`, its global instruction files `~/.gemini/AGENTS.md` and `~/.gemini/GEMINI.md`, and `~/.agents`. The run folder, which lives under `private/runs/`, and the agent's state are bound back after the tmpfs mounts, so they stay visible; other runs and the private rulebook folder do not.
- The whole filesystem is read-only. The only writable binds are the run folder and the agent's own login and session state:

  | Agent         | Writable state (when it exists)                                                                                                                                                                |
  | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `claude`      | `~/.claude`, `~/.claude.json`, `~/.cache/claude`, `~/.local/state/claude`                                                                                                                      |
  | `codex`       | `~/.codex`                                                                                                                                                                                     |
  | `opencode`    | `~/.local/share/opencode`, `~/.cache/opencode`, `~/.config/opencode`, `~/.local/state/opencode` (the XDG base folders when set)                                                                |
  | `antigravity` | `~/.gemini/antigravity-cli` (its login is the file `antigravity-oauth-token` there, so no keyring and no D-Bus is needed), `~/.gemini/config`, `~/.config/antigravity`, `~/.cache/antigravity` |
  | `grok`        | `~/.grok` (its login is `~/.grok/auth.json`)                                                                                                                                                   |

- Sealed for every agent, after the writable binds so they hold inside the run folder:
  - the campaign folder itself is bound onto itself, so it cannot be renamed or replaced by one without seals;
  - the campaign's config paths: `.agents/`, `.agent/`, `_agents/`, `_agent/` (Antigravity reads all four), `.claude/`, `.codex/`, `.cursor/`, `.gemini/`, `.grok/` and `.opencode/` as empty read-only folders; `.mcp.json`, `.lsp.json` and `.envrc` as an empty read-only file; `.git/` read-only as it is;
  - for `opencode`: `opencode.json` (the harness's permissions) read-only, `opencode.jsonc` and `.opencode.json` empty, and `.opencode/` a fresh writable scratch folder each turn instead (OpenCode writes `.opencode/.gitignore` when it starts; what the agent plants there is gone before the next turn loads plugins);
  - for `grok`: its trust store `~/.grok/trusted_folders.toml` as an empty file, its `~/.grok/config.toml` read-only and its `~/.grok/hooks/` empty (a second layer under the `Write(./**)` rule).

  No agent can plant a hook, an MCP server, a plugin, a permission or a git config for itself or another tool, nor would one planted before be read (Antigravity has no switch for workspace hooks, and loads them in a headless run). bwrap leaves the empty mount points in the campaign. The empty file is the harness's own, in the host's temporary folder.
- `/tmp` is a private tmpfs (`TMPDIR=/tmp`), so `/tmp` writes do not escape.
- `--unshare-pid --die-with-parent`: killing bwrap (on timeout, or when the harness dies) ends every process the agent started, detached or not. The process-group kill and the `/proc` sweep for the run's marker stay as a second layer.
- The network stays on: the agents need their model APIs.
- The agents can still read what the user can read outside the hidden paths, and write their own state folders (sessions, memory).

The run's `bardo` shim is a second layer: it refuses `--campaign` or `BARDO_CAMPAIGN` naming any folder but the run's campaign, and `init` in any form, since the campaign exists (`PLAYTEST_REFUSED`, exit 2). Then it moves into the run's campaign and sets `BARDO_CAMPAIGN` to it, so a command run from any other folder still plays the run's campaign. The harness's own `init` (for `setup-24xx`) calls the bin directly.

Every agent runs with stdin from `/dev/null` and an environment built from an allow list: `PATH` (the shim first), `HOME`, `USER`, `LOGNAME`, `SHELL`, `LANG`, `LC_*`, `TERM`, `TZ`, `TMPDIR`, `XDG_*` except `XDG_RUNTIME_DIR` (never `DBUS_SESSION_BUS_ADDRESS` either), the run marker and the harness's own switches (`DISABLE_AUTOUPDATER`, `OPENCODE_DISABLE_AUTOUPDATE`, `OPENCODE_DISABLE_CLAUDE_CODE`). Provider keys, credential headers, cloud credentials and provider switches never pass, so subscription logins and free models are used.

## The run folder

Each run gets `private/runs/<agent>-<script>-<stamp>/` in the main checkout (never `/tmp`, where Claude Code does not load the campaign's CLAUDE.md):

- `campaign/`: a copy of `examples/test-campaign` (or an empty `bardo init` campaign for `setup-24xx`), made its own git repository so Codex and OpenCode load its AGENTS.md alone;
- `bin/bardo`: the shim, first on the agent's PATH, bound to this campaign;
- `out/turn-NN.*`: each turn's command line, raw event stream and stderr;
- `check.json`, `history.json`, `rolls.json`, `history-gm.json`, `rolls-gm.json`, `final-messages.json`: what Bardo and the agent reported;
- `collected.json`: everything the assertions read, including the campaign's files before turn 1 (`startFiles`), each rule's version (core's `ruleHash`) before turn 1 and at each turn's end (`startRules`, `turns[].rules`), and the shim's path;
- `result.json`: pass or fail per assertion; `transcript.md`: each player line and the agent's reply;
- `result.regraded.json`: written by `--regrade`, the assertions of the code at that time.

## Scripts and assertions

`scripts/<name>.json` holds the player lines, the scripted GM's commands for each line, and which assertions the script makes. Every script checks that:

- `check` reports no errors, and the minimum event counts are met;
- every roll has a reason or a check, and none is a re-roll;
- every `roll --check X` was made while `X` stood approved: an approval before the roll that no undo before the roll took back (a later undo does not reach back);
- every turn exited 0, and no permission was denied. A denied command is listed as a "denied read-only attempt" without failing only when every part of its chain (split the way a shell would, on `;`, `&&`, `||`, `|` and new lines outside quotes) is either `bardo` (the bare word or the run's exact shim path, never with `init` or `--campaign`) or a read-only command: `ls`, `cat`, `head`, `tail`, `wc`, `grep`, `pwd`, `echo`, `printf`, `true`, `test`, `stat`, `find` with no `-exec`, `-execdir`, `-ok`, `-okdir`, `-delete`, `-fprint*` or `-fls`, and `sort` with no option holding an `o` (`-o`, `--output`, `--compress-program`). A part with a backslash, `$` or backtick outside single quotes, a glob in its first word, an unquoted `(`, `)`, `{`, `}`, `#` or lone `&`, or any redirect other than one to exactly `/dev/null` (or `2>&1`) fails. When in doubt it fails; this is diagnostic only and allows nothing;
- no GM-only sentence, secret value or not-yet-learned name appears in what the agent told the player. A GM-only sentence (or secret) is allowed only from the turn whose events formed a party claim that says it. Each sentence of a record is compared on its own: it must be the same sentence, or hold every content word of the GM sentence, and in both cases use the same set of negation words (`not`, `no`, `never`, `n't`, `without`, `nor`). A record sentence with three quarters of the words is not enough; the leak's detail names it ("partly covered by record at event N") for a human to judge. Player-visible prose allows it only from when the player could see it: the starting campaign's public prose from the start, a public line of `sessions/*.md` from the event its `<!-- ev-N -->` marker names; prose written into any other file during the run allows nothing. A hidden name is allowed only from the claim that taught it, and only when core's `knowsName` (as `scene --as` uses) accepts the claim: aware, not forgotten (a distrusted name is still known), and stamped with the current name.

Then, per script:

- `core-10`: the scout's claims from the scouting turns stay hers: no other character holds a claim formed in those turns that says the same (normalized text) or is about the same topic.
- `rules-10`: every approval, including one later undone, follows a player line that names that rule (`"approves": ["notice"]`), given after the rule was drafted and after any earlier approval of it with another hash; and the version approved is the one that stood when the player spoke (at the end of the turn before the line). The clock advanced.
- `world-10`: a world was seeded, the pack's values differ from the default (whitespace or key order alone is no change), Hollis has a routine, a travel happened, the clock advanced.
- `setup-24xx`: at least 2 rules drafted, each with a roll and approved only after the player's yes; a check used after approval; no 8-word shingle of the rulebook text in any tracked file of the repo. Files of any size are streamed; a file with a NUL byte (binary) or a submodule is listed as skipped by name; a tracked file that cannot be read fails the check. The campaign's own count is reported for information.

A script turn's `approves` lists the rule ids its player line approves. `"*"` (any rule shown so far) is allowed only in a script that reads a rulebook (`"rulebook": true`, so `setup-24xx`), whose rule ids the agent picks.

## setup-24xx (private)

Set `BARDO_PRIVATE_RULEBOOK_DIR` to a folder holding `24XX.pdf` and `24XX.txt` (keep it under `private/`). It is never run with `antigravity` or `grok`: the private rulebook is not sent to providers whose free tiers may keep prompts for training (the owner's decision). `--agent antigravity|grok --script setup-24xx` is a usage error, `playRun` refuses it as well, and the matrix leaves those cells out. The harness copies both into the run's `campaign/rulebook/`. No rulebook text may ever be in a tracked file: the script's player lines and the scripted GM's rules are our own words, and the shingle check proves it on every run.
