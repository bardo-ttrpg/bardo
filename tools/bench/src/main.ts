// `pnpm bench`: times the published bin (packages/cli/dist/bardo.mjs), each command a fresh
// process as an agent runs it, on three campaigns: the test example, the example after a few
// hundred real commands of mixed kinds, and one grown to thousands of entities and events.
// Prints wall time and peak memory per scenario, with the machine it ran on. See docs/benchmarks.md.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { availableParallelism, cpus, platform, release, tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { grown } from "../../../packages/cli/test/grown.ts";
import { cleanup, copyExample } from "../../../packages/cli/test/helpers.ts";
import { summarize } from "./stats.ts";

const { values: opts } = parseArgs({
  options: {
    runs: { type: "string", default: "15" },
    played: { type: "string", default: "300" },
    events: { type: "string", default: "20000" },
    only: { type: "string" },
    json: { type: "boolean", default: false },
  },
});
const RUNS = Number(opts.runs);
const BIN = new URL("../../../packages/cli/dist/bardo.mjs", import.meta.url)
  .pathname;
const CHILD = new URL("./child.mjs", import.meta.url).pathname;
const scratch = mkdtempSync(join(tmpdir(), "bardo-bench-"));
const rssFile = join(scratch, "rss");

interface Sample {
  readonly ms: number;
  readonly rssKiB: number;
}

/** One bardo process in `cwd`; fails the run if bardo fails. */
const run = (cwd: string, args: readonly string[], env = {}): Sample => {
  const t0 = performance.now();
  const r = spawnSync(process.execPath, [CHILD, BIN, rssFile, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...env },
    maxBuffer: 64 * 1024 * 1024,
  });
  const ms = performance.now() - t0;
  if (r.status !== 0)
    throw new Error(
      `bardo ${args.join(" ")} exited ${r.status}: ${r.stderr || r.stdout}`,
    );
  return { ms, rssKiB: Number(readFileSync(rssFile, "utf8")) };
};

const settle = () =>
  // the entity index trusts a file only once it has stood unchanged for 2 s
  new Promise((r) => setTimeout(r, 2100));

/** The example after `n` real commands of the kinds a session makes. */
const played = (n: number) => {
  const dir = copyExample();
  const turns: string[][] = [
    ["roll", "2d6", "--reason", "bench"],
    ["record", "A cart passes", "--at", "square"],
    ["set", "hollis", "mood=wary"],
    ["move", "wren", "--to", "square"],
    ["move", "wren", "--to", "lantern-inn"],
    ["time", "advance", "10m"],
  ];
  for (let i = 0; i < n; i++) run(dir, turns[i % turns.length] ?? []);
  return dir;
};

/** `--only grown` measures only the campaigns whose name starts with it. */
const wanted = (campaign: string) =>
  opts.only === undefined || campaign.startsWith(opts.only);

const results: Record<string, unknown>[] = [];
const scenario = (
  campaign: string,
  name: string,
  cwd: string,
  args: readonly string[],
  fresh?: () => Record<string, string>,
) => {
  const label = `${campaign} / ${name}`;
  run(cwd, args, fresh?.()); // warm-up: the compile cache, the page cache, the index
  const samples = Array.from({ length: RUNS }, () => run(cwd, args, fresh?.()));
  const ms = summarize(samples.map((s) => s.ms));
  const rss = summarize(samples.map((s) => s.rssKiB / 1024));
  results.push({ campaign, name, args, ms, rssMiB: rss });
  if (!opts.json)
    console.log(
      `${label.padEnd(34)} ${ms.median.toFixed(0).padStart(6)} ms median ${ms.p90.toFixed(0).padStart(6)} p90 ${ms.min.toFixed(0).padStart(6)}–${ms.max.toFixed(0).padEnd(6)} ${rss.median.toFixed(0).padStart(4)} MiB`,
    );
};

const machine = {
  node: process.version,
  os: `${platform()} ${release()}`,
  cpu: cpus()[0]?.model ?? "unknown",
  cores: availableParallelism(),
  runs: RUNS,
};
if (!opts.json) console.log(machine);

const dirs: string[] = [];
try {
  let cache = 0;
  if (wanted("startup")) {
    scenario("startup", "--version cold", scratch, ["--version"], () => ({
      NODE_COMPILE_CACHE: join(scratch, `cache-${cache++}`),
    }));
    scenario("startup", "--version", scratch, ["--version"]);
    scenario("startup", "--help", scratch, ["--help"]);
  }

  const campaigns: [string, () => string][] = [
    ["example", copyExample],
    [`played ${opts.played}`, () => played(Number(opts.played))],
    [`grown ${opts.events}`, () => grown(2000, Number(opts.events))],
  ];
  for (const [name, make] of campaigns) {
    if (!wanted(name)) continue;
    const dir = make();
    dirs.push(dir);
    await settle();
    scenario(name, "scene", dir, ["scene", "--json"]);
    scenario(name, "brief", dir, ["brief", "--json"]);
    scenario(name, "roll (a commit)", dir, ["roll", "1d20", "--json"]);
    scenario(name, "check", dir, ["check", "--json"]);
  }
} finally {
  for (const d of dirs) cleanup(join(d, ".."));
  rmSync(scratch, { recursive: true, force: true });
}
if (opts.json) console.log(JSON.stringify({ machine, results }, null, 2));
