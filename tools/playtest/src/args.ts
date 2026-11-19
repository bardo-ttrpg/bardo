// Command-line options of `pnpm playtest`.
import { parseArgs } from "node:util";

export const AGENTS = ["claude", "codex", "opencode", "scripted"] as const;
export type Agent = (typeof AGENTS)[number];
export const SCRIPTS = [
  "core-10",
  "rules-10",
  "world-10",
  "setup-24xx",
] as const;
export type ScriptName = (typeof SCRIPTS)[number];

/** The model each agent uses without --model (null: the agent's own configured default). */
export const DEFAULT_MODELS: Readonly<Record<Agent, string | null>> = {
  claude: "sonnet",
  codex: null,
  // A free OpenCode Zen model (chosen by the M4 smoke run; see tools/playtest/README.md).
  opencode: "opencode/deepseek-v4.1-flash-free",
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

export const USAGE = `Usage: pnpm playtest --agent claude|codex|opencode|scripted --script core-10|rules-10|world-10|setup-24xx [--model <m>] [--runs N] [--turns N] [--timeout <seconds>]

  --model    claude: sonnet (default), opus, ...; codex: its configured default unless given;
             opencode: a free model only (default ${DEFAULT_MODELS.opencode}).
  --runs     how many fresh runs, one after another (1-20, default 1).
  --turns    play only the first N player lines (a smoke run).
  --timeout  seconds per turn before the agent's process tree is killed (30-3600, default 900).

setup-24xx needs BARDO_PRIVATE_RULEBOOK_DIR (a folder holding 24XX.pdf and 24XX.txt).
Runs go to private/runs/<agent>-<script>-<stamp>/.`;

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
