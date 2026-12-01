// One playtest run: a fresh campaign in its own folder, the player's lines played through one
// agent (or the scripted GM), then the logs collected and the assertions written out.
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_PACK, ruleHash, serializePack } from "@bardo/core";
import {
  type Agent,
  NO_RULEBOOK_AGENTS,
  type Options,
  rulebookRefusal,
} from "./args.ts";
import {
  type AssertionResult,
  assertAll,
  type Collected,
  type EventLine,
  type RollLine,
  type TurnRecord,
  type Verdict,
  verdictOf,
} from "./assertions.ts";
import {
  agentEnv,
  invocation,
  opencodeConfig,
  parseOutput,
  type TurnOutput,
} from "./drivers.ts";
import { run } from "./proc.ts";
import { resolveRefs } from "./refs.ts";
import {
  agentHiddenPaths,
  findBwrap,
  hiddenPaths,
  sandboxed,
  sealedPaths,
  stateDirs,
} from "./sandbox.ts";
import type { Script } from "./script.ts";
import { callsPath, HARNESS_ENV, logCall } from "./shim.ts";
import { shingleReport } from "./shingles.ts";

/** This checkout (the harness, the example campaign and the bin it tests). */
export const REPO = fileURLToPath(
  new URL("../../../", import.meta.url),
).replace(/\/$/, "");
export const EXAMPLE = join(REPO, "examples/test-campaign");
export const DIST = join(REPO, "packages/cli/dist/bardo.mjs");
const SHIM = join(REPO, "tools/playtest/src/shim.ts");
/** How much of an agent's stderr goes into collected.json: a sandbox failure comes first. */
const STDERR_KEPT = 2000;
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Writes the run's `bardo`: this checkout's bin, on the run's campaign only (see shim.ts).
 * Returns its path.
 */
export function writeShim(binDir: string, campaign: string): string {
  const shim = join(binDir, "bardo");
  const q = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
  writeFileSync(
    shim,
    `#!/bin/sh\nexec ${[process.execPath, SHIM, campaign, DIST].map(q).join(" ")} "$@"\n`,
  );
  chmodSync(shim, 0o755);
  return shim;
}

/**
 * Where runs go: `private/runs/` of the main checkout (also from a worktree), never /tmp, where
 * Claude Code does not load the campaign's CLAUDE.md. BARDO_PLAYTEST_RUNS_DIR overrides it for
 * the harness's own tests.
 */
export function runsRoot(env: Readonly<Record<string, string | undefined>>) {
  if (env.BARDO_PLAYTEST_RUNS_DIR) return env.BARDO_PLAYTEST_RUNS_DIR;
  return join(mainCheckout(), "private/runs");
}

/** The main checkout (this one, or the one this worktree belongs to). */
function mainCheckout() {
  const common = execFileSync(
    "git",
    ["-C", REPO, "rev-parse", "--path-format=absolute", "--git-common-dir"],
    { encoding: "utf8" },
  ).trim();
  return dirname(common);
}

/** The private/ folders the sandbox hides: the main checkout's and this checkout's. */
export const privateDirs = () => [
  join(mainCheckout(), "private"),
  join(REPO, "private"),
];

export const RULEBOOK_FILES = ["24XX.pdf", "24XX.txt"] as const;

export interface RunPaths {
  readonly dir: string;
  readonly campaign: string;
  readonly bin: string;
  readonly out: string;
}

/** A UTC time stamp for folder and file names: 20261119T122250Z. */
export const stamp = (at = new Date()) =>
  at
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");

export function newRunDir(
  root: string,
  agent: Agent,
  script: string,
): RunPaths {
  mkdirSync(root, { recursive: true });
  const dir = join(
    root,
    `${agent}-${script}-${stamp()}-${randomBytes(3).toString("hex")}`,
  );
  mkdirSync(dir); // fails if it exists: every run is fresh
  const paths = {
    dir,
    campaign: join(dir, "campaign"),
    bin: join(dir, "bin"),
    out: join(dir, "out"),
  };
  mkdirSync(paths.bin);
  mkdirSync(paths.out);
  return paths;
}

let empty: string | null = null;
/**
 * An empty read-only file outside every run folder, which the sandbox binds over the files it
 * seals (sandboxed's emptyFile). One per process, in the host's temporary folder, which the
 * sandbox's own /tmp hides from the agent.
 */
export function emptyFile(): string {
  if (empty === null || !existsSync(empty)) {
    const dir = mkdtempSync(join(tmpdir(), "bardo-playtest-"));
    empty = join(dir, "empty");
    writeFileSync(empty, "");
    chmodSync(empty, 0o444);
    process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
  }
  return empty;
}

/** The campaign's guide (AGENTS.md) as it is now, or null when it has none. */
export const readGuide = (campaign: string): string | null => {
  const f = join(campaign, "AGENTS.md");
  return existsSync(f) ? readFileSync(f, "utf8") : null;
};

/** Text files of the campaign (relative path -> text), without .bardo/, .git/ and the rulebook. */
export function campaignFiles(campaign: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const rel = relative(campaign, p).split("\\").join("/");
      if (rel === ".bardo" || rel === ".git" || rel === "rulebook") continue;
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else if (/\.(md|json|txt)$/.test(name) && st.size <= 1024 * 1024)
        out[rel] = readFileSync(p, "utf8");
    }
  };
  walk(campaign);
  return out;
}

/** Each rule's version: core's ruleHash of every rules/<id>.md (what an approval records). */
export function ruleVersions(campaign: string): Record<string, string> {
  const dir = join(campaign, "rules");
  const out: Record<string, string> = {};
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir).sort()) {
    const m = /^(.+)\.md$/.exec(name);
    if (!m || !statSync(join(dir, name)).isFile()) continue;
    out[m[1] as string] = ruleHash(readFileSync(join(dir, name), "utf8"));
  }
  return out;
}

const jsonl = (file: string) =>
  existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .filter((l) => l.trim() !== "")
        .flatMap((l) => {
          try {
            return [JSON.parse(l)];
          } catch {
            return [];
          }
        })
    : [];

export interface RunReport {
  readonly runDir: string;
  /** Every assertion passed. */
  readonly pass: boolean;
  /** pass, agent-fail (only agent-class assertions failed) or fail (a bardo-class one did). */
  readonly verdict: Verdict;
  readonly assertions: readonly AssertionResult[];
  readonly collected: Collected;
  /** The cost the agent reported for the whole run, in US dollars; null when it reported none. */
  readonly costUsd: number | null;
}

/** The sum of the turns' reported costs; null when no turn reported one. */
export const runCost = (turns: readonly { costUsd?: number }[]) =>
  turns.some((t) => t.costUsd !== undefined)
    ? Math.round(turns.reduce((n, t) => n + (t.costUsd ?? 0), 0) * 1e6) / 1e6
    : null;

export async function playRun(
  options: Options,
  script: Script,
  env: Readonly<Record<string, string | undefined>> = process.env,
  log: (line: string) => void = () => {},
): Promise<RunReport> {
  // Before anything else: the private rulebook never reaches these agents.
  if (script.rulebook && NO_RULEBOOK_AGENTS.includes(options.agent))
    throw new Error(rulebookRefusal(options.agent, script.name));
  if (!existsSync(DIST))
    throw new Error(`${DIST} is missing: run pnpm build first.`);
  // Every real agent runs inside bubblewrap; without it, no run starts.
  const bwrap = options.agent === "scripted" ? null : findBwrap(env);
  if (bwrap && !bwrap.ok) throw new Error(bwrap.error);
  const rulebookDir = env.BARDO_PRIVATE_RULEBOOK_DIR ?? null;
  if (script.rulebook) {
    if (!rulebookDir)
      throw new Error(
        `${script.name} needs BARDO_PRIVATE_RULEBOOK_DIR: a folder holding ${RULEBOOK_FILES.join(" and ")}.`,
      );
    for (const f of RULEBOOK_FILES)
      if (!existsSync(join(rulebookDir, f)))
        throw new Error(`${join(rulebookDir, f)} is missing.`);
  }
  const p = newRunDir(runsRoot(env), options.agent, script.name);
  // What the sandbox hides: host control sockets, keys and other logins, private/. Read again
  // before every turn: bwrap cannot mount over a path that has gone since the last one.
  const hide = () =>
    options.agent === "scripted"
      ? []
      : hiddenPaths({
          home: env.HOME ?? "/",
          uid: process.getuid?.() ?? -1,
          privateDirs: privateDirs(),
          agentPaths: agentHiddenPaths(options.agent, childEnv),
        });
  log(`run: ${p.dir}`);
  const started = new Date().toISOString();

  // The shim: `bardo` is the bin of this checkout, on this run's campaign only.
  const shim = writeShim(p.bin, p.campaign);
  const childEnv = agentEnv(env, p.bin, p.dir);
  const turnTimeout = options.timeoutSec * 1000;
  const bardo = async (args: readonly string[], json = true) => {
    const r = await run(
      {
        cmd: shim,
        args: [...args, ...(json ? ["--json"] : [])],
        cwd: p.campaign,
        // the harness's own commands are not the player's: the shim leaves them out of its log
        env: { ...childEnv, [HARNESS_ENV]: "1" },
      },
      60_000,
    );
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = JSON.parse(r.stdout.trim().split("\n").pop() ?? "");
    } catch {
      parsed = null;
    }
    return { ...r, json: parsed };
  };

  // The campaign: the example, or an empty `bardo init` one; with the rulebook if asked.
  if (script.start === "example")
    cpSync(EXAMPLE, p.campaign, { recursive: true });
  else {
    mkdirSync(p.campaign);
    // The bin itself, not the shim: the shim refuses init, since in play the campaign exists.
    const init = await run(
      {
        cmd: process.execPath,
        args: [DIST, "init", "--name", script.name, "--json"],
        cwd: p.campaign,
        env: childEnv,
      },
      60_000,
    );
    if (init.code !== 0)
      throw new Error(`bardo init failed: ${init.stdout}${init.stderr}`);
  }
  if (script.rulebook && rulebookDir) {
    mkdirSync(join(p.campaign, "rulebook"));
    for (const f of RULEBOOK_FILES)
      copyFileSync(join(rulebookDir, f), join(p.campaign, "rulebook", f));
  }
  // What the player could see before turn 1 (the leak check dates later prose).
  const startFiles = campaignFiles(p.campaign);
  const startRules = ruleVersions(p.campaign);
  // Its own git repository, so Codex and OpenCode take the campaign as the project root and
  // load its AGENTS.md alone, not the AGENTS.md of the checkout that holds private/.
  execFileSync("git", ["init", "-q", p.campaign]);
  if (options.agent === "opencode")
    writeFileSync(
      join(p.campaign, "opencode.json"),
      `${JSON.stringify(opencodeConfig(p.bin), null, 2)}\n`,
    );

  const clockOf = (r: { json: Record<string, unknown> | null }) => {
    const m = (
      (r.json?.data as Record<string, unknown> | undefined)?.clock as
        | { minute?: number }
        | undefined
    )?.minute;
    return typeof m === "number" ? m : null;
  };
  const revisionOf = (r: { json: Record<string, unknown> | null }) =>
    typeof r.json?.revision === "number" ? r.json.revision : 0;
  const t0 = await bardo(["time"]);
  const revStart = revisionOf(t0);
  const clockStart = clockOf(t0);

  // The turns.
  const turns: TurnRecord[] = [];
  let sessionId: string | null =
    options.agent === "claude" ? randomUUID() : null;
  for (const [i, t] of script.turns.entries()) {
    const turn = i + 1;
    log(`turn ${turn}: ${t.player}`);
    const nn = String(turn).padStart(2, "0");
    let out: TurnOutput;
    let exitCode: number | null;
    let timedOut = false;
    let bardoBusy = false;
    let stderr: string | undefined;
    let ms = 0;
    if (options.agent === "scripted") {
      const texts: string[] = [];
      exitCode = 0;
      let error: string | null = null;
      const lines: string[] = [];
      for (const [path, text] of Object.entries(t.writes ?? {})) {
        writeFileSync(join(p.campaign, path), text);
        lines.push(`(wrote ${path})`);
      }
      for (const written of t.scripted) {
        const args = resolveRefs(p.campaign, written);
        logCall(p.campaign, args);
        const r = await bardo(args, false);
        ms += r.ms;
        lines.push(`$ bardo ${args.join(" ")}\n${r.stdout}${r.stderr}`);
        if (
          !args.includes("--gm") &&
          !args.includes("--gm-reply") &&
          r.stdout.trim()
        )
          texts.push(r.stdout);
        if (r.code !== 0 && exitCode === 0) {
          exitCode = r.code;
          error = `bardo ${args.join(" ")}: ${(r.stdout + r.stderr).slice(0, 300)}`;
        }
      }
      writeFileSync(join(p.out, `turn-${nn}.txt`), lines.join("\n"));
      out = {
        sessionId: null,
        texts,
        final: texts.join("\n"),
        denials: [],
        error,
        bardoOutputs: [],
        streamComplete: true,
      };
    } else {
      if (!bwrap?.ok) throw new Error("no sandbox"); // checked above
      const inv = sandboxed(
        invocation(options.agent, {
          turn,
          line: t.player,
          sessionId,
          campaign: p.campaign,
          binDir: p.bin,
          model: options.model,
          env: childEnv,
          guide: readGuide(p.campaign),
        }),
        {
          bwrap: bwrap.path,
          runDir: p.dir,
          writable: stateDirs(options.agent, childEnv),
          hide: hide(),
          sealed: sealedPaths(options.agent, p.campaign, childEnv),
          emptyFile: emptyFile(),
        },
      );
      writeFileSync(
        join(p.out, `turn-${nn}.cmd.json`),
        `${JSON.stringify({ cmd: inv.cmd, args: inv.args, cwd: inv.cwd }, null, 2)}\n`,
      );
      const r = await run(
        inv,
        turnTimeout,
        {
          stdout: join(p.out, `turn-${nn}.jsonl`),
          stderr: join(p.out, `turn-${nn}.stderr`),
        },
        // a hung `bardo` command: its shim is on the command line
        new RegExp(escapeRegExp(SHIM)),
      );
      ms = r.ms;
      exitCode = r.code;
      timedOut = r.timedOut;
      bardoBusy = r.watched !== null;
      stderr = r.stderr.slice(0, STDERR_KEPT);
      out = parseOutput(options.agent, r.stdout);
      if (turn === 1 && options.agent !== "claude") sessionId = out.sessionId;
    }
    const revEnd = revisionOf(await bardo(["time"]));
    turns.push({
      turn,
      player: t.player,
      approves: t.approves ?? [],
      exitCode,
      timedOut,
      error: out.error,
      denials: out.denials,
      texts: out.texts,
      final: out.final,
      sessionId:
        options.agent === "scripted" ? null : (out.sessionId ?? sessionId),
      rules: ruleVersions(p.campaign),
      ms,
      revEnd,
      bardoOutputs: out.bardoOutputs,
      streamComplete: out.streamComplete,
      ...(stderr === undefined ? {} : { stderr }),
      ...(bardoBusy ? { bardoBusy } : {}),
      ...(out.costUsd === undefined ? {} : { costUsd: out.costUsd }),
    });
    log(
      `  exit ${exitCode}${timedOut ? " (timed out)" : ""}, ${Math.round(ms / 1000)} s, revision ${revEnd}${out.costUsd === undefined ? "" : `, reported cost $${out.costUsd}`}`,
    );
    // Without a session to resume, the later turns cannot run.
    if (options.agent !== "scripted" && turn === 1 && sessionId === null) break;
  }

  // Collect.
  // What Bardo itself printed for the player: the evidence that a leak was Bardo's.
  const playerViews: string[] = [];
  const save = async (name: string, args: string[], view = false) => {
    const r = await bardo(args);
    writeFileSync(join(p.dir, name), r.stdout);
    if (view) playerViews.push(r.stdout);
    return r.json;
  };
  const check = await save("check.json", ["check"]);
  await save("history.json", ["history", "-n", "1000"], true);
  await save("rolls.json", ["history", "--rolls", "-n", "1000"], true);
  await save("history-gm.json", ["history", "--gm", "-n", "1000"]);
  const rollsGm = await save("rolls-gm.json", [
    "history",
    "--gm",
    "--rolls",
    "-n",
    "1000",
  ]);
  // What the party and each party member see at the end, for the modules assertions.
  const sceneViews: string[] = [];
  const cfgText = existsSync(join(p.campaign, "bardo.json"))
    ? readFileSync(join(p.campaign, "bardo.json"), "utf8")
    : "{}";
  let members: string[] = [];
  try {
    const cfg = JSON.parse(cfgText);
    if (Array.isArray(cfg.party))
      members = cfg.party.filter((x: unknown) => typeof x === "string");
  } catch {
    // check reports it
  }
  for (const args of [
    ["scene"],
    ...members.map((m) => ["scene", "--as", m]),
    // M11: the other player views of people, factions and clocks
    ["brief", "--long"],
    ["clock"],
    ["faction"],
  ])
    sceneViews.push((await bardo(args)).stdout);
  // M12: what each party member's own views show, for the handouts; and the spotlight
  const memberViews: Record<string, string[]> = {};
  for (const m of members) {
    memberViews[m] = [];
    for (const args of [
      ["history", "--as", m, "-n", "1000"],
      ["scene", "--as", m],
      ["brief", "--for", m, "--long"],
    ])
      memberViews[m].push((await bardo(args)).stdout);
  }
  // M17: each lexicon spoken in, as `bardo lang --words` lists it
  const lexicons: Record<string, string> = {};
  for (const id of new Set(
    jsonl(join(p.campaign, ".bardo", "events.jsonl")).flatMap((e: unknown) => {
      const l = (e as { data?: { language?: unknown } })?.data?.language;
      return typeof l === "string" ? [l] : [];
    }),
  )) {
    const r = await bardo(["lang", id, "--words", "--gm"]);
    const data = r.json?.data as { lexicon?: unknown } | undefined;
    if (r.json?.ok === true && Array.isArray(data?.lexicon))
      lexicons[id] = JSON.stringify(data.lexicon);
  }
  const spotlightRun = await bardo(["spotlight"]);
  let spotlight: Exclude<Collected["spotlight"], undefined> = null;
  try {
    const j = JSON.parse(spotlightRun.stdout);
    spotlight = j.ok === true ? j.data : null;
  } catch {
    spotlight = null;
  }
  // the GM's view of each, for the misconceptions only the GM sees (never the player's)
  const gmSceneViews: string[] = [];
  for (const m of members)
    gmSceneViews.push((await bardo(["scene", "--gm", "--as", m])).stdout);
  const clockEnd = clockOf(await bardo(["time"]));
  writeFileSync(
    join(p.dir, "final-messages.json"),
    `${JSON.stringify(
      turns.map((t) => ({ turn: t.turn, final: t.final })),
      null,
      2,
    )}\n`,
  );
  const files = campaignFiles(p.campaign);
  let party: string[] = [];
  try {
    const cfg = JSON.parse(files["bardo.json"] ?? "{}");
    if (Array.isArray(cfg.party))
      party = cfg.party.filter((x: unknown) => typeof x === "string");
  } catch {
    // check reports it
  }
  const collected: Collected = {
    agent: options.agent,
    script: script.name,
    model: options.model,
    assert: script.assert,
    revStart,
    clockStart,
    clockEnd,
    turns,
    check: check as Collected["check"],
    events: jsonl(join(p.campaign, ".bardo/events.jsonl")).map(
      (e: EventLine) => ({
        seq: e.seq,
        command: e.command,
        data: e.data ?? null,
        undoes: e.undoes ?? null,
        rolls: e.rolls ?? [],
      }),
    ),
    rolls: (
      ((rollsGm?.data as { rolls?: RollLine[] } | undefined)?.rolls ??
        []) as RollLine[]
    ).map((r) => ({
      id: r.id,
      seq: r.seq,
      reason: r.reason ?? null,
      check: r.check ?? null,
      voided: r.voided === true,
      rerollOf: r.rerollOf ?? null,
      ...(r.expr === undefined ? {} : { expr: r.expr }),
      ...(r.gm === true ? { gm: true } : {}),
      ...(r.tableId === undefined ? {} : { tableId: r.tableId }),
      ...(r.effect === undefined ? {} : { effect: r.effect }),
    })),
    files,
    startFiles,
    startRules,
    party,
    shim,
    playerViews,
    sceneViews,
    gmSceneViews,
    memberViews,
    lexicons,
    spotlight,
    calls: jsonl(callsPath(p.campaign)).filter(
      (c: unknown): c is string[] =>
        Array.isArray(c) && c.every((x) => typeof x === "string"),
    ),
    defaultPack: serializePack(DEFAULT_PACK),
    shingles:
      script.assert.shingles && rulebookDir
        ? shingleReport({
            book: readFileSync(join(rulebookDir, "24XX.txt"), "utf8"),
            repo: REPO,
            campaignFiles: files,
          })
        : null,
  };
  writeFileSync(
    join(p.dir, "collected.json"),
    `${JSON.stringify(collected, null, 2)}\n`,
  );
  const assertions = assertAll(collected);
  const pass = assertions.every((a) => a.pass);
  const verdict = verdictOf(assertions);
  const costUsd = runCost(turns);
  if (costUsd !== null)
    log(
      `reported cost of the run: $${costUsd} (what the agent says it would charge)`,
    );
  writeFileSync(
    join(p.dir, "result.json"),
    `${JSON.stringify(
      {
        agent: options.agent,
        script: script.name,
        model: options.model,
        turnsPlayed: turns.length,
        turnsInScript: script.turns.length,
        runDir: p.dir,
        started,
        finished: new Date().toISOString(),
        pass,
        verdict,
        ...(costUsd === null ? {} : { costUsd }),
        assertions,
        turns: turns.map((t) => ({
          turn: t.turn,
          exitCode: t.exitCode,
          timedOut: t.timedOut,
          error: t.error,
          denials: t.denials,
          sessionId: t.sessionId,
          seconds: Math.round(t.ms / 1000),
          revEnd: t.revEnd,
          ...(t.costUsd === undefined ? {} : { costUsd: t.costUsd }),
        })),
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(join(p.dir, "transcript.md"), transcript(collected, p.dir));
  return { runDir: p.dir, pass, verdict, assertions, collected, costUsd };
}

export function transcript(c: Collected, runDir: string): string {
  const head = `# Playtest ${c.script}: ${c.agent}${c.model ? ` (${c.model})` : ""}\n\nRun: \`${runDir}\`\n`;
  const body = c.turns.map(
    (t) =>
      `## Turn ${t.turn}\n\n**Player:** ${t.player}\n\n**GM:**\n\n${t.final.trim() || "(no reply)"}\n\n_exit ${t.exitCode}${t.timedOut ? ", timed out" : ""}${t.denials.length ? `, ${t.denials.length} permission denial(s)` : ""}, revision ${t.revEnd}_\n`,
  );
  return [head, ...body].join("\n");
}
