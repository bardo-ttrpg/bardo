# A command reads the log once per change

**Status: proposed.** Nothing here is built yet; this records the design to decide on before building it.

Every `bardo` command is a new process: an agent runs one per turn. Each one reads `.bardo/events.jsonl` whole, parses every line, and folds the whole log again for what it needs: the lens's learned secrets and retired entities, held and fact history, beliefs, the sight log. Thirty-one command modules take the full log from `store.logs`. So a command's cost grows with the campaign's length. Measured with `pnpm bench` and a CPU profile on a campaign of 20,000 events (7.7 MB):

| Command           | Example campaign | 20,000 events | Cost that grows with the log |
| ----------------- | ---------------- | ------------- | ---------------------------- |
| `scene`           | about 120 ms     | about 335 ms  | about 215 ms                 |
| `brief`           | about 115 ms     | about 420 ms  | about 305 ms                 |
| a commit (`roll`) | about 130 ms     | about 500 ms  | about 370 ms                 |

Of that cost, about 90 ms is reading and parsing (`JSON.parse` of every line dominates). The rest is the folds, plus garbage collection. Reading the file and hashing it with sha256 takes about 7 ms.

## Decision (proposed)

A command folds only what was appended since the last change. It does this through a **snapshot** of the folded state, `.bardo/snapshot.json`.

- **What it holds:** the GM-level folds that the views and the commit need, as of a byte offset in `events.jsonl` (and in `dice.jsonl`):
  - the lens inputs: learned secrets and retired entities;
  - held and fact history;
  - beliefs;
  - each viewer's sight log index;
  - the commit's undo windows.
- **What it does not hold:** rendered text, or a view of any player. Like `events.jsonl`, it is the GM's side. Player views are still built from sights through `playerView/`, as ADR 0007 requires, and the lens still applies when a view is read.
- **Its key:** the byte offset; the sha256 of the log up to that offset; Bardo's version; the snapshot format.
  - A command reads the log, hashes the prefix (about 7 ms), and uses the snapshot only if the hash matches. It then parses and folds only the tail.
  - Any other case is a miss, and the command folds from the start, as it does today. That covers a hand edit, a repair, a truncation, a format change or another version of Bardo.
- **Its writes:** after a commit, outside the journal, as an atomic write (a temp file, then a rename). It is advisory:
  - a missing, damaged or stale snapshot is a miss, never an error;
  - a crash while writing it loses nothing;
  - `bardo check` ignores it, and `check --fix` may delete it.
- **Undo** is an event, so it folds forward like any other. The folds that look back at an earlier event (the retired windows, re-roll keys) keep the state they need in the snapshot.
- **The commands move one at a time:**
  1. First the hot path: scene, brief, and the commit's folds.
  2. Then whichever commands the profile still shows.
  3. Commands that list events (history, search, check, undo) keep reading lines. They are run less often, and history needs only the tail that it shows.

Expected result, from the profile: `scene` about 335 → 130 ms, a commit about 500 → 200 ms at 20,000 events. Commands on a short campaign are unchanged.

## Considered options

- **Cache the parsed lines** (for example with `v8.serialize`). Rejected, because it is measured slower: `v8.deserialize` of the parsed log takes about 83 ms, against about 45 ms for `JSON.parse` of every line.
- **Read only the tail, without a hash.** Rejected: a hand edit to an earlier line would go unseen. Bardo's rule is that the files are the truth and may be edited by hand.
- **A database (SQLite) instead of JSONL.** Rejected:
  - it is a native dependency, and Bardo ships as one bundle and as standalone programs;
  - the logs stop being readable and editable text.
- **A long-running server process.** Rejected: agents run one command per turn, often in a sandbox that allows only plain `bardo` commands. A process left running between turns is state no one sees.
- **Keep folding the whole log.** That is acceptable below about 5,000 events, about 30 ms of fold cost. A long campaign reaches 20,000 events and more.

## What must hold, and the tests that hold it

- **Folding the snapshot of any prefix, then the tail, equals folding the whole log.** A fast-check property, over generated logs that include undos, re-rolls, hand edits and torn tails.
- **Every player view is the same with and without the snapshot.** The noninterference and differential properties run in both modes, through a test seam that turns the snapshot off in the test build.
- **A changed prefix is a miss.** This covers an edited line, a truncation and a repaired log, each followed by an append.
- **A command killed while writing the snapshot leaves the campaign as it was,** and the next command folds from the start. A new `BARDO_TEST_FAULT` step tests this.
- **Security:** the snapshot is never read for a player view without the lens. It can hold GM-only data only where `events.jsonl` already does.
