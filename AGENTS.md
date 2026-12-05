# Working on Bardo

Bardo is an MIT-licensed, local, file-based CLI that turns coding agents into tabletop RPG Game Masters. The agent narrates; Bardo calls no AI.

## Layout

- `packages/core` (`@bardo/core`, private, bundled into the CLI): pure game logic. It has no filesystem, clock, randomness or CLI access, and Biome enforces this. Pass those in from the CLI.
- `packages/cli` (`@bardo-ttrpg/cli`, bin `bardo`): `effect/cli` commands, the campaign store, text and `--json` output. tsdown bundles everything into `dist/main.mjs`; the bin, `dist/bardo.mjs`, turns on Node's compile cache and imports it. `src/templates/guide.ts` is the single source of the campaign guide (AGENTS.md) and of `skills/bardo-gm/SKILL.md`: run `pnpm gen:skill` after editing it.
- `packages/mcp` (`@bardo-ttrpg/mcp`, bin `bardo-mcp`): Bardo as an MCP server, for chat apps without a terminal. Two tools over the CLI, which runs as a child process per command; its instructions reuse the guide's role and hard rules. `pnpm --filter @bardo-ttrpg/mcp run pack:mcpb` builds `bardo.mcpb`, the Claude Desktop extension. It is released with the CLI, same version, by `publish-mcp.yml`.
- `tools/playtest` (`@bardo/playtest`, unpublished): `pnpm playtest` drives Claude Code, OpenCode or a scripted player through a game and checks the result structurally. Its README says how; real agents never run in `pnpm check`.

## Rules

- Use pnpm and pnpx only, never npm or npx. Pin dependencies exactly. New versions must be at least three days old (`minimumReleaseAge`).
- `pnpm check` must pass before any merge: Biome, types, build, tests.
- Every change comes with tests, and property tests (fast-check) where an invariant matters.
- Test seams exist only in the test build (`packages/cli/dist-test/`, made by `pnpm build`, never published; the process tests run it) and work only when `BARDO_TESTING=1` is also set: `BARDO_TEST_FAULT=<step>` exits the process after that commit step (`lock-temp`, after a lock file's temp file is written and before it is linked into place; `lock`, `journal`, `undo`, `files`, `index`, `state`, `events`, `dice`, `clear`; `upgrade-<step>` for the same step of a format-1 campaign's upgrade), `BARDO_TEST_FAULT=render` makes a command's text output fail after its commit, `BARDO_LOCK_WAIT_MS=<ms>` sets the 5 s lock wait (shorter, or longer where a test queues many commands), and `BARDO_INDEX_SETTLE_MS=<ms>` shortens the 2 s a file must stand unchanged before the entity index trusts its stamp. They are for the process tests only and are not mentioned in the campaign guide.
- Keep commands thin: load, decide in core, commit.
- Each milestone is code-reviewed in a fresh session, with no memory of writing it, before it is merged.
- Never commit rulebook text, private test material (`private/`) or secrets.
- Comments that only restate the code go. A comment that guards an invariant (secrecy, undo, locking, rulebook text) is turned into a test before it is deleted, never just deleted.

## Writing code

Take the first option that works: skip what nobody asked for, then reuse what the repo already has, then Node's standard library or `effect`, then an installed dependency. A new dependency must replace real code, never a few lines.

- No option, wrapper, config or "for later" code the task does not need. Keep values in the form the platform gives them.
- Fix a bug once, in the shared code, after finding every caller.
- Moved or merged code keeps its validation and error handling. Never trimmed to save lines: secrecy, undo, locking, validation of campaign files and player input.
- The shortest diff that reads at a glance wins; between equals, take the one that is right at the edges.

## Agent skills

Project skills live in `.claude/skills/`, copied unchanged from Matt Pocock's skills and pstack (sources and licences in `.claude/THIRD_PARTY.md`). Keep only skills this repo uses. Claude calls `tdd`, `code-review`, `codebase-design`, `diagnosing-bugs`, `domain-modeling`, `grilling`, `prototype`, `research` and `writing-for-agents` when they fit. People type the heavier workflows: `/grill-with-docs` (decisions into `GLOSSARY.md` and ADRs), `/improve-codebase-architecture`, `/retro` (after a session), `/refactoring`, `/no-comments` and `/typescript-best-practices`.

### Issue tracker

GitHub Issues in `bardo-ttrpg/bardo-cli`, through `gh`. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: a root `GLOSSARY.md` plus `docs/adr/`. See `docs/agents/domain.md`.
