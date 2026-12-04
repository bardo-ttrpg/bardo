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
- `packages/cli` (`@bardo-ttrpg/cli`, command `bardo`): the `effect/cli` commands, the campaign store, and text and `--json` output. tsdown bundles everything into `dist/main.mjs`; the bin, `dist/bardo.mjs`, turns on Node's compile cache and imports it.
- `packages/mcp` (`@bardo-ttrpg/mcp`, command `bardo-mcp`): Bardo as an MCP server, for chat apps without a terminal. Two tools over the CLI, which runs as a child process per command. `pnpm --filter @bardo-ttrpg/mcp run pack:mcpb` builds `bardo.mcpb`, the Claude Desktop extension. It is released with the CLI, on the same version, by `publish-mcp.yml`.
- `tools/playtest` (`@bardo/playtest`, unpublished): drives Claude Code, OpenCode or a scripted player through a game and checks the result structurally. Its README says how.
- `packages/cli/src/templates/guide.ts` is the single source of the campaign guide (`AGENTS.md`) and of `skills/bardo-gm/SKILL.md`. After editing it, run `pnpm gen:skill`.

## Rules

- Pin dependencies exactly. A new version must be at least three days old (`minimumReleaseAge`).
- Every change comes with tests, and property tests (fast-check) where an invariant matters. Write a failing test first.
- Keep commands thin: load, decide in core, commit.
- A comment that only restates the code goes. A comment that guards an invariant (secrecy, undo, locking, rulebook text) is turned into a test before it is deleted.
- Never commit rulebook text, private test material (`private/`) or secrets. Write rules in your own words. The playtest `no-book-text` check looks for copied rulebook text in tracked files.
- The test seams (`BARDO_TEST_FAULT`, `BARDO_LOCK_WAIT_MS`, `BARDO_INDEX_SETTLE_MS`) exist only in the test build, `packages/cli/dist-test/`, which `pnpm build` makes beside `dist/` and which is never published, and work only with `BARDO_TESTING=1`. They are for the process tests.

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
| `NONINTERFERENCE_RUNS=40 pnpm test`    | The tests, with 40 random plays per noninterference property, not 2.   | After a change to what a player view shows, and before a release.            |
| `pnpm mutate`                          | Stryker mutation tests.                                                | When an invariant matters and you want proof the tests would catch a change. |
| `pnpm bench`                           | The published bin, timed on campaigns of 100 to 20,000 events.         | Before and after a change to the store, the log or what every command loads. |
| `pnpm playtest --regrade <run-dir>...` | Every assertion again on saved playtest runs. No agent.                | After changing an assertion or the leak check.                               |
| `pnpm playtest:quick`                  | Every agent on your PATH, one script, 3 turns.                         | After a change to the guide, the shim or the sandbox.                        |
| `pnpm playtest:full`                   | Every agent on your PATH × three scripts, two passes in a row.         | The gate at the end of a milestone and before a release.                     |

The real-agent tiers need the agents installed and logged in, and run inside bubblewrap on Linux. `tools/playtest/README.md` has the details. Real agents never run in `pnpm check`.

A playtest run is `pass`, `agent-fail` or `fail`. Every assertion is either a `bardo` assertion (a failure points at Bardo's own output or files) or an `agent` assertion (it measures how well the agent played). Only a failed `bardo` assertion is a `fail` and makes `pnpm playtest:full` exit 1. A run that fails only `agent` assertions is an `agent-fail`: it prints as a warning and the exit code stays 0. Read the warnings, since a weak agent can still show that the guide is unclear. The split fails closed: a narration leak is the agent's only when it is proven absent from everything Bardo printed for the player in the run, and a Bardo leak in any run fails its matrix cell even when later runs pass.

## Reviews

Each milestone is code-reviewed in a fresh session, with no memory of writing it, before it is merged. The reviewer runs every finding and reports the command, the output and the expected output.

## Commits and branches

Use a branch per change and small commits that name their files (never `git add -A`). Never force-push, and never rewrite shared history.

## Releasing

`.github/workflows/publish.yml` publishes `@bardo-ttrpg/cli` when a tag `v<version>` is pushed. It refuses a tag that is not the version in `packages/cli/package.json`, runs `pnpm check`, then runs `pnpm publish`. It holds no npm token: npm trusted publishing gives it a short-lived one, and npm adds provenance, which needs the repository to be public.

1. Set the version in `packages/cli/package.json`, in the agent plugin manifests (`plugin.json`, `.claude-plugin/plugin.json`, `gemini-extension.json`; `distribution.test.ts` fails until they match) and in the MCP server's four files (`packages/mcp/package.json`, `server.json` twice, `mcpb/manifest.json`; `release.test.ts` fails until they match), move the CHANGELOG's notes under it, and merge to `main`.
2. Tag that commit `v<version>` and push the tag. The workflow refuses a tag whose commit is not on `main`.

The same tag runs `.github/workflows/standalone.yml`, which builds `bardo` as one program with Node.js inside (a Node single executable application, `packages/cli/scripts/standalone.ts`) on each system it is for, plays it there (`scripts/smoke.ts`), and attaches the five archives and `SHA256SUMS` to the tag's GitHub release, making the release if there is none yet. The install scripts on bardo.gg download them from the latest release when a player has no Node.js. CI builds and plays it on Linux, Windows and macOS for every change. It needs Node 26, the exact version pinned in both workflows; that Node is what the programs carry, so bump it for Node security releases.

The same tag runs `.github/workflows/publish-mcp.yml`, a workflow of its own so that it never holds back the CLI: it publishes `@bardo-ttrpg/mcp` to npm (trusted publishing, as above, with `publish-mcp.yml` as the trusted workflow), then to the official MCP Registry as `io.github.bardo-ttrpg/bardo` (GitHub OIDC, no secret), and attaches `bardo.mcpb` to the tag's GitHub release, making the release if there is none yet.

If the workflow fails before its publish step, nothing was published: fix the cause and re-run the job. A tag is never moved or reused once pushed; if the fix needs a new commit, release it as the next version.

npm can only trust a workflow for a package that already exists, so the very first version is published by hand by a package owner, from a clean checkout of the tagged commit: `pnpm install --frozen-lockfile`, `pnpm check`, then `pnpm publish --access public --no-git-checks` in `packages/cli` (a tag checkout is on no branch, which pnpm otherwise refuses). Then, on npmjs.com, under the package's Settings, Trusted publishing, GitHub Actions, enter the repository owner and name and the workflow file name `publish.yml`, and allow `npm publish`. npm drops a trusted publisher that has not published within 2 days of being added, so add it shortly before the next release.
