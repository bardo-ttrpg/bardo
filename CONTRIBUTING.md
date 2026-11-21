# Contributing to Bardo

Bardo is an MIT-licensed, local, file-based CLI that turns coding agents into tabletop RPG Game Masters. The agent narrates; Bardo calls no AI.

## Set up

You need Node.js 22.18 or newer (the scripts run TypeScript files directly) and pnpm. Use pnpm and pnpx only, never npm or npx.

```sh
pnpm install
pnpm check
```

`pnpm check` runs Biome, the type check, the build and the tests. It must pass before any merge.

## Layout

- `packages/core` (`@bardo/core`, private, bundled into the CLI): pure game logic. It has no filesystem, clock, randomness or CLI access, and Biome enforces this. The CLI passes those in.
- `packages/cli` (`@bardo-ttrpg/cli`, command `bardo`): the `effect/cli` commands, the campaign store, and text and `--json` output. tsdown bundles everything into `dist/bardo.mjs`.
- `tools/playtest` (`@bardo/playtest`, unpublished): drives Claude Code, Codex, OpenCode or a scripted player through a game and checks the result structurally. Its README says how.
- `packages/cli/src/templates/guide.ts` is the single source of the campaign guide (`AGENTS.md`) and of `skills/bardo-gm/SKILL.md`. After editing it, run `pnpm gen:skill`.

## Rules

- Pin dependencies exactly. A new version must be at least three days old (`minimumReleaseAge`).
- Every change comes with tests, and property tests (fast-check) where an invariant matters. Write a failing test first.
- Keep commands thin: load, decide in core, commit.
- A comment that only restates the code goes. A comment that guards an invariant (secrecy, undo, locking, rulebook text) is turned into a test before it is deleted.
- Never commit rulebook text, private test material (`private/`) or secrets. Write rules in your own words. The playtest `no-book-text` check looks for copied rulebook text in tracked files.
- The test seams in the built bin (`BARDO_TEST_FAULT`, `BARDO_LOCK_WAIT_MS`) work only with `BARDO_TESTING=1`. They are for the process tests.

## Files for agents

- `AGENTS.md` is the working guide for any coding agent in this repo: layout and rules.
- `CLAUDE.md` imports `AGENTS.md`, so Claude Code reads the same text.
- `.claude/skills/` holds project skills, copied unchanged from Matt Pocock's skills and pstack. Sources and licences are in `.claude/THIRD_PARTY.md`. Keep only skills this repo uses.

Claude uses these skills on its own when they fit: `tdd`, `code-review`, `codebase-design`, `diagnosing-bugs`, `domain-modeling`, `grilling`, `prototype`, `research` and `writing-for-agents`.

You type these on purpose:

- `/grill-with-docs`: for a product decision. Decisions land in `GLOSSARY.md` and in ADRs.
- `/improve-codebase-architecture`: finds refactors worth doing.
- `/refactoring`: same behaviour, simpler code.
- `/no-comments`: removes comments that restate the code.
- `/typescript-best-practices`: discriminated unions, no `as`, `unknown` at boundaries.
- `/retro`: after a session, turns repeated mistakes into automatic checks.

## Test tiers

| Command                                | What it runs                                                           | Use it                                                                       |
| -------------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `pnpm check`                           | Biome, types, build, unit tests and the scripted games. No real agent. | Before every commit and merge.                                               |
| `pnpm coverage`                        | The tests with coverage.                                               | When you add code and want to see what the tests miss.                       |
| `pnpm mutate`                          | Stryker mutation tests.                                                | When an invariant matters and you want proof the tests would catch a change. |
| `pnpm playtest --regrade <run-dir>...` | Every assertion again on saved playtest runs. No agent.                | After changing an assertion or the leak check.                               |
| `pnpm playtest:quick`                  | Every agent on your PATH, one script, 3 turns.                         | After a change to the guide, the shim or the sandbox.                        |
| `pnpm playtest:full`                   | Every agent on your PATH × three scripts, two passes in a row.         | The gate at the end of a milestone and before a release.                     |

The real-agent tiers need the agents installed and logged in, and run inside bubblewrap on Linux. `tools/playtest/README.md` has the details. Real agents never run in `pnpm check`.

A playtest run is `pass`, `agent-fail` or `fail`. Every assertion is either a `bardo` assertion (a failure points at Bardo's own output or files) or an `agent` assertion (it measures how well the agent played). Only a failed `bardo` assertion is a `fail` and makes `pnpm playtest:full` exit 1. A run that fails only `agent` assertions is an `agent-fail`: it prints as a warning and the exit code stays 0. Read the warnings, since a weak agent can still show that the guide is unclear. The split fails closed: a narration leak is the agent's only when it is proven absent from everything Bardo printed for the player in the run, and a Bardo leak in any run fails its matrix cell even when later runs pass.

## Reviews

Each milestone is reviewed by a different model than the one that wrote it. The reviewer runs every finding and reports the command, the output and the expected output.

## Commits and branches

Use a branch per change and small commits that name their files (never `git add -A`). Never force-push, and never rewrite shared history.
