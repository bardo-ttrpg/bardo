// Command-line options of `pnpm playtest`: one agent and script, a matrix of them, or a
// re-grade of saved runs.
import { accessSync, constants, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { parseArgs } from "node:util";

export const AGENTS = [
  "claude",
  "codex",
  "opencode",
  "antigravity",
  "grok",
  "scripted",
] as const;
export type Agent = (typeof AGENTS)[number];
export const SCRIPTS = [
  "core-10",
  "rules-10",
  "world-10",
  "setup-24xx",
  "session-zero",
  "modules",
  "tables",
  "effects",
  "story",
  "people",
  "players",
  "deepworld",
  "economy",
  "languages",
  "explore",
  "encounters",
  "simulation",
] as const;
export type ScriptName = (typeof SCRIPTS)[number];

/** The agents with a binary of their own (the matrix's default, when on PATH). */
export const MATRIX_AGENTS = [
  "claude",
  "codex",
  "opencode",
  "antigravity",
  "grok",
] as const;

/** Each real agent's binary on PATH. */
export const BINARIES: Readonly<
  Record<(typeof MATRIX_AGENTS)[number], string>
> = {
  claude: "claude",
  codex: "codex",
  opencode: "opencode",
  antigravity: "agy",
  grok: "grok",
};

/** The scripts that send the private rulebook to the agent. */
export const RULEBOOK_SCRIPTS: readonly ScriptName[] = ["setup-24xx"];
/**
 * Agents that never get the private rulebook: their free tiers may keep prompts for training
 * (the owner's decision).
 */
export const NO_RULEBOOK_AGENTS: readonly Agent[] = ["antigravity", "grok"];
export const rulebookRefused = (agent: Agent, script: ScriptName) =>
  NO_RULEBOOK_AGENTS.includes(agent) && RULEBOOK_SCRIPTS.includes(script);
export const rulebookRefusal = (agent: Agent, script: string) =>
  `${script} is not run with ${agent}: the private rulebook is not sent to providers whose free tiers may keep prompts for training.`;
/** The matrix's default scripts (setup-24xx needs the private rulebook). */
export const MATRIX_SCRIPTS: readonly ScriptName[] = [
  "core-10",
  "rules-10",
  "world-10",
];

/** The model each agent uses without --model (null: the agent's own configured default). */
export const DEFAULT_MODELS: Readonly<Record<Agent, string | null>> = {
  claude: "sonnet",
  codex: null,
  // A free OpenCode Zen model (chosen by the M4 smoke run; see tools/playtest/README.md).
  opencode: "opencode/hy4-flash-free",
  // Antigravity's own default (Gemini 3.8 Flash, the free Starter Quota), pinned.
  antigravity: "gemini-3.8-flash-high",
  grok: "grok-4.7",
  scripted: null,
};

/** OpenCode runs free models only: an OpenCode Zen model whose id ends in "-free". */
export const FREE_OPENCODE_MODEL =
  /^opencode\/[a-z0-9][a-z0-9.]*(?:-[a-z0-9.]+)*-free$/;

export interface Options {
  readonly agent: Agent;
  readonly script: ScriptName;
  readonly model: string | null;
  readonly runs: number;
  /** Play only the first N player lines (a smoke run); null plays them all. */
  readonly turns: number | null;
  /** Per-turn timeout; the agent's whole process tree is killed when it passes. */
  readonly timeoutSec: number;
}

export type Parsed =
  | { ok: true; options: Options }
  | { ok: false; help?: true; error: string };

export const USAGE = `Usage: pnpm playtest --agent claude|codex|opencode|antigravity|grok|scripted --script core-10|rules-10|world-10|setup-24xx|session-zero|modules|tables|effects|story|people|players|economy|explore|languages|encounters|deepworld [--model <m>] [--runs N] [--turns N] [--timeout <seconds>]
       pnpm playtest --matrix [--agents a,b] [--scripts s,t] [--runs N] [--turns N] [--timeout <seconds>] [--only-failed <matrix.json>]
       pnpm playtest --regrade <run-dir>...

  --model    claude: sonnet (default), opus, ...; codex: its configured default unless given;
             opencode: a free model only (default ${DEFAULT_MODELS.opencode});
             antigravity: ${DEFAULT_MODELS.antigravity}; grok: ${DEFAULT_MODELS.grok}.
  --runs     how many fresh runs, one after another (1-20, default 1).
  --turns    play only the first N player lines (a smoke run).
  --timeout  seconds per turn before the agent's process tree is killed (30-3600, default 900).

setup-24xx needs BARDO_PRIVATE_RULEBOOK_DIR (a folder holding 24XX.pdf and 24XX.txt), and is
refused for ${NO_RULEBOOK_AGENTS.join(" and ")} (the matrix skips those cells).
Runs go to private/runs/<agent>-<script>-<stamp>/.

--matrix   every agent x script cell; different agents at the same time, each agent's cells
           one after another. A cell passes after N passing runs in a row (--runs, 1-10,
           default 2), with at most N+2 runs. An agent out of usage is marked unavailable and
           its remaining cells are skipped. Writes private/runs/matrix-<stamp>.json.
  --agents       default: the real agents on PATH (${MATRIX_AGENTS.join(",")}).
  --scripts      default: ${MATRIX_SCRIPTS.join(",")}.
  --only-failed  only the cells that did not pass in that matrix file (its settings unless given).
--regrade  re-runs every assertion on each run folder's collected.json; starts no agent and
           writes result.regraded.json beside result.json. Exit 0 when every run passes.`;

const int = (
  name: string,
  raw: string | undefined,
  fallback: number | null,
  min: number,
  max: number,
): number | null | string => {
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw) || Number(raw) < min || Number(raw) > max)
    return `--${name} must be a whole number from ${min} to ${max}, not "${raw}".`;
  return Number(raw);
};

export function parseOptions(argv: readonly string[]): Parsed {
  let values: Record<string, string | boolean | undefined>;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        agent: { type: "string" },
        script: { type: "string" },
        model: { type: "string" },
        runs: { type: "string" },
        turns: { type: "string" },
        timeout: { type: "string" },
        help: { type: "boolean", short: "h" },
      },
    }));
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  if (values.help) return { ok: false, help: true, error: USAGE };
  const agent = values.agent as string | undefined;
  if (!agent || !(AGENTS as readonly string[]).includes(agent))
    return {
      ok: false,
      error: `--agent must be one of ${AGENTS.join("|")}${agent ? `, not "${agent}"` : ""}.`,
    };
  const script = values.script as string | undefined;
  if (!script || !(SCRIPTS as readonly string[]).includes(script))
    return {
      ok: false,
      error: `--script must be one of ${SCRIPTS.join("|")}${script ? `, not "${script}"` : ""}.`,
    };
  if (rulebookRefused(agent as Agent, script as ScriptName))
    return {
      ok: false,
      error: rulebookRefusal(agent as Agent, script as ScriptName),
    };
  const runs = int("runs", values.runs as string | undefined, 1, 1, 20);
  if (typeof runs === "string") return { ok: false, error: runs };
  const turns = int("turns", values.turns as string | undefined, null, 1, 100);
  if (typeof turns === "string") return { ok: false, error: turns };
  const timeout = int(
    "timeout",
    values.timeout as string | undefined,
    900,
    30,
    3600,
  );
  if (typeof timeout === "string") return { ok: false, error: timeout };
  const given = values.model as string | undefined;
  if (given !== undefined && agent === "scripted")
    return { ok: false, error: "The scripted player has no model." };
  const model = given ?? DEFAULT_MODELS[agent as Agent];
  if (agent === "opencode" && !FREE_OPENCODE_MODEL.test(model ?? ""))
    return {
      ok: false,
      error: `OpenCode runs free models only (opencode/<name>-free), not "${model}".`,
    };
  return {
    ok: true,
    options: {
      agent: agent as Agent,
      script: script as ScriptName,
      model,
      runs: runs as number,
      turns,
      timeoutSec: timeout as number,
    },
  };
}

/** What `--matrix` was given; null where a flag was not (main fills in the defaults). */
export interface MatrixArgs {
  readonly agents: readonly Agent[] | null;
  readonly scripts: readonly ScriptName[] | null;
  /** Passing runs in a row a cell needs. */
  readonly runs: number | null;
  readonly turns: number | null;
  readonly timeoutSec: number | null;
  /** A matrix-<stamp>.json whose cells that did not pass run again. */
  readonly onlyFailed: string | null;
}

export type Command =
  | { readonly kind: "single"; readonly options: Options }
  | { readonly kind: "matrix"; readonly matrix: MatrixArgs }
  | { readonly kind: "regrade"; readonly dirs: readonly string[] };

export type ParsedCommand =
  | { ok: true; command: Command }
  | { ok: false; help?: true; error: string };

const list = <T extends string>(
  name: string,
  raw: string | undefined,
  allowed: readonly string[],
): readonly T[] | null | string => {
  if (raw === undefined) return null;
  const items = [
    ...new Set(
      raw
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s !== ""),
    ),
  ];
  if (items.length === 0)
    return `--${name} needs a comma-separated list of ${allowed.join("|")}.`;
  const unknown = items.filter((s) => !allowed.includes(s));
  if (unknown.length > 0)
    return `--${name} takes ${allowed.join("|")}, not "${unknown.join(",")}".`;
  return items as T[];
};

export function parseCommand(argv: readonly string[]): ParsedCommand {
  let values: Record<string, string | boolean | undefined>;
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: true,
      options: {
        agent: { type: "string" },
        script: { type: "string" },
        model: { type: "string" },
        runs: { type: "string" },
        turns: { type: "string" },
        timeout: { type: "string" },
        matrix: { type: "boolean" },
        agents: { type: "string" },
        scripts: { type: "string" },
        "only-failed": { type: "string" },
        regrade: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    }));
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  if (values.help) return { ok: false, help: true, error: USAGE };
  const given = (k: string) => values[k] !== undefined;

  if (values.regrade) {
    const others = Object.keys(values).filter((k) => k !== "regrade");
    if (others.length > 0)
      return {
        ok: false,
        error: `--regrade takes run folders only, not --${others.join(", --")}.`,
      };
    if (positionals.length === 0)
      return { ok: false, error: "--regrade needs at least one run folder." };
    return { ok: true, command: { kind: "regrade", dirs: positionals } };
  }

  if (values.matrix || given("only-failed")) {
    for (const [single, multi] of [
      ["agent", "--agents"],
      ["script", "--scripts"],
      ["model", "no --model (each agent's default model)"],
    ] as const)
      if (given(single))
        return {
          ok: false,
          error: `--matrix takes ${multi}, not --${single}.`,
        };
    if (positionals.length > 0)
      return {
        ok: false,
        error: `Unexpected argument '${positionals[0]}'.`,
      };
    const agents = list<Agent>(
      "agents",
      values.agents as string | undefined,
      AGENTS,
    );
    if (typeof agents === "string") return { ok: false, error: agents };
    const scripts = list<ScriptName>(
      "scripts",
      values.scripts as string | undefined,
      SCRIPTS,
    );
    if (typeof scripts === "string") return { ok: false, error: scripts };
    const runs = int("runs", values.runs as string | undefined, null, 1, 10);
    if (typeof runs === "string") return { ok: false, error: runs };
    const turns = int(
      "turns",
      values.turns as string | undefined,
      null,
      1,
      100,
    );
    if (typeof turns === "string") return { ok: false, error: turns };
    const timeout = int(
      "timeout",
      values.timeout as string | undefined,
      null,
      30,
      3600,
    );
    if (typeof timeout === "string") return { ok: false, error: timeout };
    return {
      ok: true,
      command: {
        kind: "matrix",
        matrix: {
          agents,
          scripts,
          runs,
          turns,
          timeoutSec: timeout,
          onlyFailed: (values["only-failed"] as string | undefined) ?? null,
        },
      },
    };
  }

  for (const k of ["agents", "scripts"])
    if (given(k)) return { ok: false, error: `--${k} needs --matrix.` };
  const single = parseOptions(argv);
  return single.ok
    ? { ok: true, command: { kind: "single", options: single.options } }
    : single;
}

/** The real agents (MATRIX_AGENTS) whose binary (BINARIES) is an executable file in an absolute PATH folder. */
export function agentsOnPath(
  env: Readonly<Record<string, string | undefined>>,
): Agent[] {
  const dirs = (env.PATH ?? "").split(":").filter((d) => d && isAbsolute(d));
  const executable = (p: string) => {
    try {
      if (!statSync(p).isFile()) return false;
      accessSync(p, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };
  return MATRIX_AGENTS.filter((a) =>
    dirs.some((d) => executable(join(d, BINARIES[a]))),
  );
}
