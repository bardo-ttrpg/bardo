# Benchmarks

`pnpm bench` builds Bardo and times the published bin, `packages/cli/dist/bardo.mjs`, the way an agent runs it: each command in a new process. It is not part of `pnpm check`, because shared CI runners are too noisy to gate on.

## What it measures

- **Startup:** `--version` with a fresh compile cache (cold) and with a warm one, and `--help`.
- **Commands on three campaigns:**
  - **example:** the test example, about 10 entities and 0 events.
  - **played 300:** the example after 300 real commands (rolls, records, `set`, moves and time advances), each one a separate process.
  - **grown 20000:** 2,000 entity files and 20,000 events, written directly by the generator that `m15-scale.test.ts` uses.

  On each campaign it runs `scene`, `brief`, `roll` (a commit) and `check`.

Each scenario runs once to warm up (the compile cache, the page cache and the entity index), then `--runs` times (15 by default). The output gives the median, the p90 (nearest rank), the min and max wall time, and the median peak RSS, along with the Node version, OS and CPU it ran on.

```sh
pnpm bench                        # everything
pnpm bench --only grown --runs 20 # one campaign
pnpm bench --json                 # machine-readable
```

## Results

The machine:

- AMD Ryzen 7 9800X3D (12 threads), WSL2 Linux 6.18, Node 24.18.0;
- 15 runs per scenario, nothing else running.

All times are median wall time per process. The grown 20000 rows average the medians of three runs: one of 15 and two of 20, alternating builds. The medians of the three runs agreed within 3%.

| Scenario                | 1.1.0   | After the bench PR | Change |
| ----------------------- | ------- | ------------------ | ------ |
| `--version`, cold cache | 104 ms  | 100 ms             | noise  |
| `--version`             | 71 ms   | 70 ms              | noise  |
| example: `scene`        | 92 ms   | 93 ms              | noise  |
| example: `roll`         | 108 ms  | 111 ms             | noise  |
| played 300: `roll`      | 123 ms  | 127 ms             | noise  |
| grown 20000: `scene`    | 279 ms  | 276 ms             | noise  |
| grown 20000: `brief`    | 347 ms  | 348 ms             | noise  |
| grown 20000: `roll`     | 415 ms  | 397 ms             | −4%    |
| grown 20000: `check`    | 1356 ms | 443 ms             | −67%   |

**The two changes:**

- **`check`:** it worked out, for every file, whether Bardo wrote it, and each time it copied and sorted the whole event log. That costs files × events. It now builds the set of Bardo's files in one pass (`bardoWritten`).
- **A commit:** it rebuilt the full event context once per viewer and kept only that viewer's beliefs. It now computes only the beliefs per viewer.

**What the numbers say:**

- **Startup dominates small campaigns.** Node and the 2.8 MB bundle take about 70 ms before any command runs.
- **Cost grows with the event log.** Every command reads and parses the whole `events.jsonl` and freezes each event, because nothing is cached between processes. At 20,000 events that is about 120 ms of a commit's CPU time: parsing (`parseEventLine`) about 10%, `deepFreeze` about 7%, reading about 5% (CPU profile, `node --cpu-prof`).
- **The next step is structural.** Making commands independent of log length would mean a cache that persists between processes. That needs its own design; it is not done here.
