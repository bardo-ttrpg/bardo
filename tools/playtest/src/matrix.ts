// The matrix: every agent x script cell. Different agents run at the same time (their models
// are remote, so the local load is small); each agent's own cells run one after another. A cell
// passes after N passing runs in a row, with at most N+2 runs. A run whose only failed assertions
// measure the agent's play is `agent-fail`, a warning; one that failed a bardo assertion is
// `fail`, which is what turns the gate red. A run that hit the agent's usage limit or a provider
// outage is `unavailable`, which is not a fail: that agent's remaining cells are skipped.
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  AGENTS,
  type Agent,
  DEFAULT_MODELS,
  MATRIX_AGENTS,
  MATRIX_SCRIPTS,
  type MatrixArgs,
  rulebookRefusal,
  rulebookRefused,
  SCRIPTS,
  type ScriptName,
} from "./args.ts";
import type { TurnRecord } from "./assertions.ts";
import { playRun } from "./run.ts";
import { firstTurns, loadScript } from "./script.ts";

export interface RunOutcome {
  readonly status: "pass" | "agent-fail" | "fail" | "unavailable";
  /** null: the run could not start or finish. */
  readonly runDir: string | null;
  readonly seconds: number;
  /** The failed bardo-class assertions' ids (or why the run could not finish). */
  readonly failing: readonly string[];
  /** The failed agent-class assertions' ids: warnings. */
  readonly warnings?: readonly string[];
  /** Why the agent is unavailable; null otherwise. */
  readonly reason: string | null;
  /** The run's reported cost in US dollars, when the agent reports one (Grok). */
  readonly costUsd?: number;
}

export type RunOnce = (agent: Agent, script: ScriptName) => Promise<RunOutcome>;

export interface Cell {
  readonly agent: Agent;
  readonly script: ScriptName;
}

export interface CellReport extends Cell {
  /** skipped: its agent became unavailable in an earlier cell. */
  readonly result: "pass" | "agent-fail" | "fail" | "unavailable" | "skipped";
  readonly runs: readonly RunOutcome[];
  readonly seconds: number;
  readonly note: string | null;
}

export interface MatrixPlan {
  readonly cells: readonly Cell[];
  /** Passing runs in a row a cell needs. */
  readonly runs: number;
  readonly turns: number | null;
  readonly timeoutSec: number;
  readonly onlyFailed: string | null;
  /** Agents that cannot run here at all, and why. */
  readonly missing: Readonly<Partial<Record<Agent, string>>>;
  /** Cells never run: the private rulebook is not sent to that agent (see args.ts). */
  readonly refused?: readonly Cell[];
}

export interface MatrixReport {
  readonly started: string;
  /** null while it runs (or when it was interrupted). */
  readonly finished: string | null;
  readonly seconds: number;
  readonly settings: Omit<MatrixPlan, "missing">;
  readonly cells: readonly CellReport[];
  /** Each agent that became unavailable, and where. */
  readonly unavailable: Readonly<Partial<Record<Agent, string>>>;
  /** Cells the plan refused (see MatrixPlan). */
  readonly refused?: readonly Cell[];
}

/**
 * The bardo assertions whose failure no later passing run clears: a leak of hidden material is a
 * secrecy failure, and Bardo leaking once in a few runs is still Bardo leaking.
 */
export const STICKY = ["no-narration-leaks"] as const;
export const leaked = (o: RunOutcome) =>
  o.status === "fail" && o.failing.some((id) => STICKY.some((s) => s === id));

/**
 * Runs one cell: until N passing runs in a row, at most N+2 runs, or until unavailable. A cell
 * with a secrecy failure (STICKY) in any run is `fail` however it ended. Otherwise N in a row is
 * `pass`; without the streak the cell is `fail` when any run failed a bardo assertion, else
 * `agent-fail`.
 */
export async function runCell(
  n: number,
  once: () => Promise<RunOutcome>,
  onRun: (i: number, o: RunOutcome) => void = () => {},
): Promise<{ result: CellReport["result"]; runs: RunOutcome[] }> {
  const runs: RunOutcome[] = [];
  let streak = 0;
  // Stop as soon as N in a row cannot be reached within N+2 runs.
  while (n - streak <= n + 2 - runs.length) {
    const t0 = Date.now();
    let o: RunOutcome;
    try {
      o = await once();
    } catch (e) {
      o = {
        status: "fail",
        runDir: null,
        seconds: Math.round((Date.now() - t0) / 1000),
        failing: [`could not finish: ${(e as Error).message}`],
        reason: null,
      };
    }
    runs.push(o);
    onRun(runs.length, o);
    if (o.status === "unavailable") return { result: "unavailable", runs };
    streak = o.status === "pass" ? streak + 1 : 0;
    if (streak >= n)
      return { result: runs.some(leaked) ? "fail" : "pass", runs };
  }
  return {
    result: runs.some((r) => r.status === "fail") ? "fail" : "agent-fail",
    runs,
  };
}

export interface MatrixHooks {
  /** After every finished run. */
  readonly onRun?: (cell: Cell, i: number, o: RunOutcome) => void;
  /** The report so far, after every run and at the end (for the matrix file). */
  readonly onChange?: (m: MatrixReport) => void;
}

export async function runMatrix(
  plan: MatrixPlan,
  once: RunOnce,
  hooks: MatrixHooks = {},
): Promise<MatrixReport> {
  const t0 = Date.now();
  const { missing, refused = [], ...settings } = plan;
  const cells: CellReport[] = plan.cells.map((c) => ({
    ...c,
    result: "skipped",
    runs: [],
    seconds: 0,
    note: null,
  }));
  const unavailable: Partial<Record<Agent, string>> = {};
  const report = (finished: boolean): MatrixReport => ({
    started: new Date(t0).toISOString(),
    finished: finished ? new Date().toISOString() : null,
    seconds: Math.round((Date.now() - t0) / 1000),
    settings,
    cells: cells.map((c) => ({ ...c, runs: [...c.runs] })),
    unavailable: { ...unavailable },
    refused,
  });
  const changed = () => hooks.onChange?.(report(false));
  const agents = [...new Set(plan.cells.map((c) => c.agent))];
  changed();
  await Promise.all(
    agents.map(async (agent) => {
      const mine = cells
        .map((c, i) => ({ c, i }))
        .filter(({ c }) => c.agent === agent);
      const absent = missing[agent];
      if (absent !== undefined) {
        unavailable[agent] = absent;
        for (const { c, i } of mine)
          cells[i] = { ...c, result: "unavailable", note: absent };
        changed();
        return;
      }
      for (const { c, i } of mine) {
        if (unavailable[agent] !== undefined) {
          cells[i] = { ...c, note: `${agent} was unavailable` };
          continue;
        }
        const started = Date.now();
        const runs: RunOutcome[] = [];
        const r = await runCell(
          plan.runs,
          () => once(agent, c.script),
          (n, o) => {
            runs.push(o);
            cells[i] = {
              ...c,
              runs: [...runs],
              seconds: Math.round((Date.now() - started) / 1000),
            };
            hooks.onRun?.(c, n, o);
            changed();
          },
        );
        const reason = r.runs.at(-1)?.reason ?? null;
        if (r.result === "unavailable")
          unavailable[agent] = `${agent} ${c.script}: ${reason}`;
        cells[i] = {
          ...c,
          result: r.result,
          runs: r.runs,
          seconds: Math.round((Date.now() - started) / 1000),
          note: r.result === "unavailable" ? reason : null,
        };
        changed();
      }
    }),
  );
  const done = report(true);
  hooks.onChange?.(done);
  return done;
}

// -- unavailable: the usage limit, or a provider outage ---------------------------------

/** The agents' usage-limit and rate-limit messages (Codex, Claude, OpenCode's providers). */
const LIMIT =
  /usage limit|hit your (?:usage )?limit|limit reached|rate limit|quota exceeded|insufficient[_ ]quota/i;

/**
 * Why a failed run says nothing about the agent: a turn that failed with a usage-limit
 * message, or a turn with no model reply at all (no text, no denial, no campaign change, not a
 * timeout). null when the run failed on its own. A turn whose stderr shows the sandbox
 * failing (bwrap) is the harness's fault, never an outage.
 */
export function unavailableReason(
  revStart: number,
  turns: readonly TurnRecord[],
  stderrOf: (turn: number) => string = () => "",
): string | null {
  let before = revStart;
  for (const t of turns) {
    const stderr = stderrOf(t.turn);
    const failed = t.exitCode !== 0 || t.error !== null || t.timedOut;
    const silent =
      t.texts.length === 0 && t.final.trim() === "" && t.denials.length === 0;
    if (!/^bwrap: /m.test(stderr)) {
      if (failed) {
        const said = [t.error ?? "", t.final, stderr]
          .flatMap((s) => s.split("\n"))
          .find((l) => LIMIT.test(l));
        if (said !== undefined)
          return `turn ${t.turn}: usage limit: ${said.trim().slice(0, 160)}`;
      }
      if (silent && !t.timedOut && t.revEnd === before)
        return `turn ${t.turn}: no model reply (${t.error ?? `exit ${t.exitCode}`})`;
    }
    before = t.revEnd;
  }
  return null;
}

// -- planning ---------------------------------------------------------------------------

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** A matrix-<stamp>.json, checked enough for --only-failed. */
export function readMatrixFile(file: string): MatrixReport {
  let m: unknown;
  try {
    m = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(`Cannot read ${file}: ${(e as Error).message}`);
  }
  const ok =
    isObject(m) &&
    isObject(m.settings) &&
    typeof m.settings.runs === "number" &&
    Array.isArray(m.cells) &&
    m.cells.every(
      (c) =>
        isObject(c) &&
        (AGENTS as readonly unknown[]).includes(c.agent) &&
        (SCRIPTS as readonly unknown[]).includes(c.script) &&
        typeof c.result === "string",
    );
  if (!ok) throw new Error(`${file} is not a matrix file.`);
  return m as unknown as MatrixReport;
}

/**
 * The cells to run and their settings: the flags given, then (with --only-failed) that
 * matrix's settings, then the defaults. Agents default to those on PATH.
 */
export function planMatrix(
  args: MatrixArgs,
  onPath: readonly Agent[],
  previous: MatrixReport | null,
): MatrixPlan {
  let cells: Cell[];
  if (previous) {
    cells = previous.cells
      .filter((c) => c.result !== "pass")
      .filter((c) => !args.agents || args.agents.includes(c.agent))
      .filter((c) => !args.scripts || args.scripts.includes(c.script))
      .map((c) => ({ agent: c.agent, script: c.script }));
  } else {
    const agents = args.agents ?? onPath;
    if (agents.length === 0)
      throw new Error(
        `No agent on PATH (${MATRIX_AGENTS.slice(0, -1).join(", ")} or ${MATRIX_AGENTS.at(-1)}). Name one with --agents.`,
      );
    const scripts = args.scripts ?? MATRIX_SCRIPTS;
    cells = agents.flatMap((agent) =>
      scripts.map((script) => ({ agent, script })),
    );
  }
  const refused = cells.filter((c) => rulebookRefused(c.agent, c.script));
  cells = cells.filter((c) => !rulebookRefused(c.agent, c.script));
  const missing: Partial<Record<Agent, string>> = {};
  for (const { agent } of cells)
    if (agent !== "scripted" && !onPath.includes(agent))
      missing[agent] = `${agent} is not on PATH`;
  const s = previous?.settings;
  return {
    cells,
    runs: args.runs ?? s?.runs ?? 2,
    turns: args.turns ?? s?.turns ?? null,
    timeoutSec: args.timeoutSec ?? s?.timeoutSec ?? 900,
    onlyFailed: args.onlyFailed,
    missing,
    refused,
  };
}

// -- the real runner ----------------------------------------------------------------------

/** One real run of a cell through playRun, graded and classified. */
export function playOnce(
  plan: Pick<MatrixPlan, "turns" | "timeoutSec">,
  env: Readonly<Record<string, string | undefined>>,
): RunOnce {
  return async (agent, script) => {
    const t0 = Date.now();
    const r = await playRun(
      {
        agent,
        script,
        model: DEFAULT_MODELS[agent],
        runs: 1,
        turns: plan.turns,
        timeoutSec: plan.timeoutSec,
      },
      firstTurns(loadScript(script), plan.turns),
      env,
    );
    const failed = r.assertions.filter((a) => !a.pass);
    const failing = failed.filter((a) => a.class === "bardo").map((a) => a.id);
    const warnings = failed.filter((a) => a.class === "agent").map((a) => a.id);
    const reason =
      r.verdict === "pass"
        ? null
        : unavailableReason(r.collected.revStart, r.collected.turns, (n) => {
            try {
              return readFileSync(
                join(
                  r.runDir,
                  "out",
                  `turn-${String(n).padStart(2, "0")}.stderr`,
                ),
                "utf8",
              );
            } catch {
              return "";
            }
          });
    return {
      status: reason !== null ? "unavailable" : r.verdict,
      runDir: r.runDir,
      seconds: Math.round((Date.now() - t0) / 1000),
      failing,
      warnings,
      reason,
      ...(r.costUsd === null ? {} : { costUsd: r.costUsd }),
    };
  };
}

// -- output -------------------------------------------------------------------------------

export function duration(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600)
    return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
  return `${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} min`;
}

const VERDICT: Record<RunOutcome["status"], string> = {
  pass: "PASS",
  "agent-fail": "AGENT-FAIL",
  fail: "FAIL",
  unavailable: "UNAVAILABLE",
};

/** The line printed as each run finishes. */
export function formatRun(cell: Cell, i: number, o: RunOutcome, at: Date) {
  const time = at.toISOString().slice(11, 19);
  const why =
    o.status === "fail"
      ? ` (${o.failing.join(", ")})`
      : o.status === "agent-fail"
        ? ` (${(o.warnings ?? []).join(", ")})`
        : o.status === "unavailable"
          ? ` (${o.reason})`
          : "";
  return `${time} ${cell.agent} ${cell.script} run ${i}: ${VERDICT[o.status]}${why}, ${duration(o.seconds)}${o.costUsd === undefined ? "" : `, reported cost $${o.costUsd}`}${o.runDir ? `, ${basename(o.runDir)}` : ""}`;
}

const RESULT: Record<CellReport["result"], string> = {
  pass: "PASS",
  "agent-fail": "AGENT-FAIL",
  fail: "FAIL",
  unavailable: "unavailable",
  skipped: "skipped",
};

/** The table at the end, who was unavailable, the counts and where the file is. */
export function formatSummary(m: MatrixReport, file: string): string[] {
  const rows = [
    ["cell", "runs", "result", "time", "run folders"],
    ...m.cells.map((c) => [
      `${c.agent} ${c.script}`,
      String(c.runs.length),
      RESULT[c.result],
      duration(c.seconds),
      c.runs.length === 0
        ? "-"
        : c.runs
            .map((r) => (r.runDir ? basename(r.runDir) : "(none)"))
            .join(", "),
    ]),
  ];
  const widths =
    rows[0]?.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? "").length))) ??
    [];
  const lines = rows.map((r) =>
    r
      .map((v, i) => (i === r.length - 1 ? v : v.padEnd(widths[i] ?? 0)))
      .join("  "),
  );
  for (const [agent, why] of Object.entries(m.unavailable))
    lines.push(
      `${agent} unavailable: ${why}; its remaining cells were skipped`,
    );
  for (const c of m.refused ?? [])
    lines.push(
      `${c.agent} ${c.script}: not run: ${rulebookRefusal(c.agent, c.script).replace(/^.*?: /, "")}`,
    );
  for (const c of m.cells) {
    const at = c.runs.findIndex(leaked);
    if (at >= 0)
      lines.push(
        `secrecy: ${c.agent} ${c.script} leaked (${(c.runs[at] as RunOutcome).failing.join(", ")}) in run ${at + 1}; later passing runs do not clear it`,
      );
  }
  for (const c of m.cells.filter((c) => c.result === "agent-fail")) {
    const ids = [...new Set(c.runs.flatMap((r) => r.warnings ?? []))];
    lines.push(
      `warning: ${c.agent} ${c.script} agent-fail: ${ids.join(", ")} (the agent played badly; not a Bardo failure)`,
    );
  }
  const count = (...rs: CellReport["result"][]) =>
    m.cells.filter((c) => rs.includes(c.result)).length;
  lines.push(
    `${count("pass")}/${m.cells.length} cell(s) passed, ${count("agent-fail")} agent-fail, ${count("fail")} failed, ${count("unavailable", "skipped")} unavailable or skipped; total time ${duration(m.seconds)}`,
    `matrix: ${file}`,
  );
  return lines;
}

/**
 * 1 when a cell failed a bardo assertion, or when no cell ran to a verdict at all (a matrix of
 * nothing but unavailable cells is not green); agent-fail and unavailable alone are not a fail.
 */
export const matrixExitCode = (m: MatrixReport) =>
  m.cells.some((c) => c.result === "fail") ||
  !m.cells.some((c) => c.result === "pass" || c.result === "agent-fail")
    ? 1
    : 0;
