// The matrix with fake runners: two passing runs in a row per cell (at most N+2 runs), an agent
// out of usage stops its own remaining cells only, different agents run at the same time and
// each agent's cells one after another, and --only-failed picks the cells that did not pass.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { Agent, ScriptName } from "../src/args.ts";
import type { TurnRecord } from "../src/assertions.ts";
import {
  type CellReport,
  formatRun,
  formatSummary,
  type MatrixReport,
  matrixExitCode,
  planMatrix,
  type RunOutcome,
  readMatrixFile,
  runCell,
  runMatrix,
  unavailableReason,
} from "../src/matrix.ts";
import { killActive, MARKER, markedProcesses, run } from "../src/proc.ts";

const root = mkdtempSync(join(tmpdir(), "bardo-playtest-matrix-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const outcome = (
  status: RunOutcome["status"],
  extra: Partial<RunOutcome> = {},
): RunOutcome => ({
  status,
  runDir: `/runs/${status}`,
  seconds: 10,
  failing: status === "fail" ? ["check-clean"] : [],
  warnings: status === "agent-fail" ? ["min-events"] : [],
  reason: status === "unavailable" ? "turn 1: usage limit" : null,
  ...extra,
});
/**
 * A runner that plays back `seq` (P pass, A agent-fail, F fail, U unavailable), one letter per
 * run.
 */
const playback = (seq: string) => {
  let i = 0;
  const calls = { n: 0 };
  const once = async () => {
    calls.n++;
    const c = seq[i++];
    if (c === undefined) throw new Error("ran too often");
    // L: a fail whose failing assertion is a Bardo leak (secrecy), which no later pass excuses
    if (c === "L") return outcome("fail", { failing: ["no-narration-leaks"] });
    return outcome(
      c === "P"
        ? "pass"
        : c === "F"
          ? "fail"
          : c === "A"
            ? "agent-fail"
            : "unavailable",
    );
  };
  return { once, calls };
};

describe("runCell: N passing runs in a row, at most N+2 runs", () => {
  const cases: [string, number, CellReport["result"], number][] = [
    // runs played back, N, expected result, runs made
    ["PP", 2, "pass", 2],
    ["FPP", 2, "pass", 3],
    ["PFPP", 2, "pass", 4],
    ["FFPP", 2, "pass", 4],
    ["PFPF", 2, "fail", 4],
    ["FFF", 2, "fail", 3], // the 4th run could not make two in a row
    ["PFF", 2, "fail", 3],
    ["P", 1, "pass", 1],
    ["FFP", 1, "pass", 3],
    ["FFF", 1, "fail", 3],
    ["PPP", 3, "pass", 3],
    ["PU", 2, "unavailable", 2],
    ["U", 2, "unavailable", 1],
    // agent-fail is not a pass (it breaks the streak) but not a Bardo failure either
    ["AAA", 2, "agent-fail", 3],
    ["APP", 2, "pass", 3],
    ["PAPP", 2, "pass", 4],
    ["PAPA", 2, "agent-fail", 4],
    ["AAA", 1, "agent-fail", 3],
    // a Bardo failure anywhere in a cell that never reached its streak makes the cell fail
    ["AFA", 1, "fail", 3],
    ["FAA", 2, "fail", 3],
    ["AAF", 1, "fail", 3],
    ["PAF", 2, "fail", 3],
    // a Bardo leak is a secrecy failure: no streak of later passes clears it
    ["LPP", 2, "fail", 3],
    ["PLPP", 2, "fail", 4],
    ["PPL", 2, "pass", 2], // the leak never ran: the streak was complete before it
    ["LP", 1, "fail", 2],
  ];
  for (const [seq, n, result, made] of cases)
    it(`${seq} with N=${n}: ${result} after ${made} run(s)`, async () => {
      const p = playback(seq);
      const seen: number[] = [];
      const r = await runCell(n, p.once, (i) => seen.push(i));
      expect(r.result).toBe(result);
      expect(r.runs).toHaveLength(made);
      expect(p.calls.n).toBe(made);
      expect(seen).toEqual(Array.from({ length: made }, (_, i) => i + 1));
    });
  it("a run that throws is a failed run, and the cell goes on", async () => {
    let i = 0;
    const r = await runCell(1, async () => {
      if (i++ === 0) throw new Error("bardo init failed");
      return outcome("pass");
    });
    expect(r.result).toBe("pass");
    expect(r.runs[0]).toMatchObject({
      status: "fail",
      runDir: null,
      failing: ["could not finish: bardo init failed"],
    });
  });
});

describe("a Bardo leak in any run fails the cell and the exit code, whatever followed", () => {
  it("LPP: the cell is fail, the summary says why, and the process exits 1", async () => {
    const p = playback("LPP");
    const r = await runMatrix(
      { ...plan(["claude"], ["core-10"]), runs: 2 },
      async () => p.once(),
    );
    expect(r.cells[0]).toMatchObject({ result: "fail" });
    expect(matrixExitCode(r)).toBe(1);
    const lines = formatSummary(r, "m.json");
    expect(lines.join("\n")).toMatch(
      /secrecy: claude core-10 leaked .*no-narration-leaks.*later passing runs/,
    );
  });
  it("a bardo failure that is not a leak is still cleared by the streak", async () => {
    const p = playback("FPP");
    const r = await runMatrix(
      { ...plan(["claude"], ["core-10"]), runs: 2 },
      async () => p.once(),
    );
    expect(r.cells[0]).toMatchObject({ result: "pass" });
    expect(matrixExitCode(r)).toBe(0);
  });
});

describe("runMatrix: agent-fail", () => {
  it("a cell whose runs only failed agent assertions is agent-fail, not fail", async () => {
    const r = await runMatrix(
      { ...plan(["opencode"], ["core-10"]), runs: 1 },
      async () => outcome("agent-fail"),
    );
    expect(r.cells[0]).toMatchObject({ result: "agent-fail", note: null });
    expect(r.cells[0]?.runs).toHaveLength(3);
    expect(matrixExitCode(r)).toBe(0);
  });
});

const cells = (agents: Agent[], scripts: ScriptName[]) =>
  agents.flatMap((agent) => scripts.map((script) => ({ agent, script })));
const plan = (
  agents: Agent[],
  scripts: ScriptName[],
  missing: Partial<Record<Agent, string>> = {},
) => ({
  cells: cells(agents, scripts),
  runs: 2,
  turns: null,
  timeoutSec: 900,
  onlyFailed: null,
  missing,
});

describe("runMatrix", () => {
  it("runs different agents at the same time and each agent's cells one after another", async () => {
    const active = new Set<string>();
    let most = 0;
    const order: string[] = [];
    const r = await runMatrix(
      plan(["claude", "opencode"], ["core-10", "rules-10"]),
      async (agent, script) => {
        expect([...active].some((k) => k.startsWith(`${agent}:`))).toBe(false);
        const k = `${agent}:${script}`;
        active.add(k);
        most = Math.max(most, active.size);
        await new Promise((res) => setTimeout(res, 15));
        active.delete(k);
        order.push(k);
        return outcome("pass");
      },
    );
    expect(most).toBe(2);
    expect(order.filter((k) => k.startsWith("claude:"))).toEqual([
      "claude:core-10",
      "claude:core-10",
      "claude:rules-10",
      "claude:rules-10",
    ]);
    expect(r.cells.map((c) => `${c.agent}:${c.script}:${c.result}`)).toEqual([
      "claude:core-10:pass",
      "claude:rules-10:pass",
      "opencode:core-10:pass",
      "opencode:rules-10:pass",
    ]);
    expect(r.unavailable).toEqual({});
  });
  it("an agent out of usage skips its own remaining cells, not the other agents'", async () => {
    const lines: string[] = [];
    const r = await runMatrix(
      plan(["codex", "opencode"], ["core-10", "rules-10", "world-10"]),
      async (agent, script) =>
        agent === "codex" && script === "rules-10"
          ? outcome("unavailable", { reason: "turn 7: usage limit" })
          : outcome("pass"),
      {
        onRun: (cell, i, o) =>
          lines.push(`${cell.agent} ${cell.script} ${i} ${o.status}`),
      },
    );
    const by = (a: string, s: string) =>
      r.cells.find((c) => c.agent === a && c.script === s);
    expect(by("codex", "core-10")?.result).toBe("pass");
    expect(by("codex", "rules-10")).toMatchObject({
      result: "unavailable",
      note: "turn 7: usage limit",
    });
    expect(by("codex", "world-10")).toMatchObject({
      result: "skipped",
      runs: [],
    });
    for (const s of ["core-10", "rules-10", "world-10"])
      expect(by("opencode", s)?.result).toBe("pass");
    expect(r.unavailable).toEqual({
      codex: "codex rules-10: turn 7: usage limit",
    });
    expect(lines).toContain("codex rules-10 1 unavailable");
    expect(lines.filter((l) => l.startsWith("codex world-10"))).toEqual([]);
  });
  it("an agent that is not on PATH runs nothing and is reported unavailable", async () => {
    const ran: string[] = [];
    const r = await runMatrix(
      plan(["codex", "opencode"], ["core-10"], {
        codex: "codex is not on PATH",
      }),
      async (agent) => {
        ran.push(agent);
        return outcome("pass");
      },
    );
    expect(ran).toEqual(["opencode", "opencode"]);
    expect(r.cells[0]).toMatchObject({
      agent: "codex",
      result: "unavailable",
      runs: [],
      note: "codex is not on PATH",
    });
    expect(r.unavailable).toEqual({ codex: "codex is not on PATH" });
  });
  it("reports its progress after every run, for the matrix file", async () => {
    const snapshots: MatrixReport[] = [];
    await runMatrix(
      plan(["opencode"], ["core-10"]),
      async () => outcome("pass"),
      { onChange: (m) => snapshots.push(structuredClone(m)) },
    );
    expect(snapshots.at(-1)?.finished).not.toBeNull();
    expect(snapshots[0]?.finished).toBeNull();
    expect(snapshots.some((m) => m.cells[0]?.runs.length === 1)).toBe(true);
  });
  it.skipIf(process.platform !== "linux")(
    "Ctrl-C kills every agent's process tree, in every parallel cell",
    async () => {
      // Each agent's first run starts a tree (a child in its group and one in its own session)
      // and hangs; later runs fail at once, so nothing starts after the kill.
      const tree = (startedFile: string) => `
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const sleeper = ["-e", "setTimeout(() => {}, 60000)"];
spawn(process.execPath, sleeper, { stdio: "ignore" });
spawn(process.execPath, sleeper, { stdio: "ignore", detached: true });
fs.writeFileSync(${JSON.stringify(startedFile)}, "x");
setTimeout(() => {}, 60000);`;
      const markers: string[] = [];
      const started: Promise<void>[] = [];
      const firstRun = new Set<Agent>();
      const matrix = runMatrix(
        { ...plan(["claude", "opencode"], ["core-10"]), runs: 1 },
        async (agent) => {
          if (firstRun.has(agent)) return outcome("fail");
          firstRun.add(agent);
          const marker = join(root, `kill-${agent}`);
          markers.push(marker);
          const startedFile = `${marker}.started`;
          let ready = () => {};
          started.push(new Promise<void>((res) => (ready = res)));
          const poll = setInterval(() => {
            if (markedProcesses(marker).length === 3) {
              clearInterval(poll);
              ready();
            }
          }, 20);
          const f = await run(
            {
              cmd: process.execPath,
              args: ["-e", tree(startedFile)],
              cwd: root,
              env: {
                ...(process.env as Record<string, string>),
                [MARKER]: marker,
              },
            },
            60_000,
          );
          clearInterval(poll);
          return outcome(f.code === 0 ? "pass" : "fail");
        },
      );
      while (started.length < 2)
        await new Promise((res) => setTimeout(res, 10));
      await Promise.all(started);
      killActive();
      const report = await matrix;
      for (const m of markers) expect(markedProcesses(m)).toEqual([]);
      expect(report.cells.map((c) => c.result)).toEqual(["fail", "fail"]);
    },
    20_000,
  );
});

const turn = (t: Partial<TurnRecord>): TurnRecord => ({
  turn: 1,
  player: "Let's play.",
  approves: [],
  exitCode: 0,
  timedOut: false,
  error: null,
  denials: [],
  texts: ["You are at the inn."],
  final: "You are at the inn.",
  sessionId: "s",
  ms: 1000,
  revEnd: 0,
  ...t,
});
// Codex's message when its subscription is used up (recorded, 2026-11-19).
const CODEX_LIMIT =
  "You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 7:40 PM.";

describe("unavailableReason", () => {
  it("Codex's usage limit, on the first turn or a later one", () => {
    expect(
      unavailableReason(0, [
        turn({ exitCode: 1, error: CODEX_LIMIT, texts: [], final: "" }),
      ]),
    ).toMatch(/^turn 1: usage limit: You’ve hit your usage limit/);
    expect(
      unavailableReason(0, [
        turn({ revEnd: 4 }),
        turn({
          turn: 2,
          exitCode: 1,
          error: CODEX_LIMIT,
          texts: ["I'll resolve the trip."],
          final: "I'll resolve the trip.",
          revEnd: 9,
        }),
      ]),
    ).toMatch(/^turn 2: usage limit/);
  });
  it("Grok's free usage limit (as a real run reported it) makes the agent unavailable", () => {
    expect(
      unavailableReason(0, [
        turn({ revEnd: 11 }),
        turn({
          turn: 6,
          exitCode: 1,
          error:
            "error_during_execution: You’ve reached your free Grok Build usage limit for now. Get SuperGrok for much higher limits, o",
          texts: [],
          final: "",
          revEnd: 11,
        }),
      ]),
    ).toMatch(
      /^turn 6: usage limit: error_during_execution: You’ve reached your free Grok Build usage limit/,
    );
  });
  it("Claude's limit message in its result, and a rate limit in stderr", () => {
    expect(
      unavailableReason(0, [
        turn({
          exitCode: 1,
          error: "success: Claude AI usage limit reached|1763600000",
          texts: [],
          final: "Claude AI usage limit reached|1763600000",
        }),
      ]),
    ).toMatch(/^turn 1: usage limit/);
    expect(
      unavailableReason(
        0,
        [turn({ exitCode: 1, error: "no step_finish event", texts: [] })],
        () => "Error: Rate limit exceeded for opencode/hy4-flash-free\n",
      ),
    ).toMatch(/^turn 1: usage limit: .*Rate limit exceeded/);
  });
  it("a turn with no model reply at all", () => {
    expect(
      unavailableReason(3, [
        turn({ revEnd: 5 }),
        turn({
          turn: 2,
          exitCode: 1,
          error: "no step_finish event",
          texts: [],
          final: "",
          revEnd: 5,
        }),
      ]),
    ).toBe("turn 2: no model reply (no step_finish event)");
  });
  it("is null for ordinary failures", () => {
    const none = (turns: TurnRecord[], stderr?: string) =>
      unavailableReason(
        0,
        turns,
        stderr === undefined ? undefined : () => stderr,
      );
    expect(none([turn({})])).toBeNull();
    // Played and said nothing, but changed the campaign.
    expect(none([turn({ texts: [], final: "", revEnd: 2 })])).toBeNull();
    // A timeout is the agent's own slowness.
    expect(
      none([turn({ timedOut: true, exitCode: null, texts: [], final: "" })]),
    ).toBeNull();
    // A denial is a reply of sorts: the agent tried something.
    expect(
      none([
        turn({
          texts: [],
          final: "",
          denials: ["Bash: rm -rf /"],
          exitCode: 1,
        }),
      ]),
    ).toBeNull();
    // The sandbox failing is the harness's fault, not the provider's.
    expect(
      none(
        [
          turn({
            exitCode: 1,
            error: "no step_finish event",
            texts: [],
            final: "",
          }),
        ],
        "bwrap: Can't create file /home/u/bardo-evaluation: Read-only file system\n",
      ),
    ).toBeNull();
    // Narration about limits in a turn that succeeded is not an outage.
    expect(
      none([
        turn({
          final: "You hit your usage limit of healing potions for today.",
        }),
      ]),
    ).toBeNull();
    // stderr chatter in a turn that succeeded neither.
    expect(none([turn({})], "warn: rate limit, retrying\n")).toBeNull();
  });
});

describe("planMatrix", () => {
  it("defaults to the agents on PATH, the three scripts and two runs in a row", () => {
    expect(
      planMatrix(
        {
          agents: null,
          scripts: null,
          runs: null,
          turns: null,
          timeoutSec: null,
          onlyFailed: null,
        },
        ["claude", "opencode"],
        null,
      ),
    ).toEqual({
      cells: cells(["claude", "opencode"], ["core-10", "rules-10", "world-10"]),
      runs: 2,
      turns: null,
      timeoutSec: 900,
      onlyFailed: null,
      missing: {},
      refused: [],
    });
  });
  it("antigravity and grok are on the default list; setup-24xx is refused for them and planned for the others", () => {
    const p = planMatrix(
      {
        agents: null,
        scripts: ["core-10", "setup-24xx"],
        runs: null,
        turns: null,
        timeoutSec: null,
        onlyFailed: null,
      },
      ["claude", "antigravity", "grok"],
      null,
    );
    expect(p.cells).toEqual([
      { agent: "claude", script: "core-10" },
      { agent: "claude", script: "setup-24xx" },
      { agent: "antigravity", script: "core-10" },
      { agent: "grok", script: "core-10" },
    ]);
    expect(p.refused).toEqual([
      { agent: "antigravity", script: "setup-24xx" },
      { agent: "grok", script: "setup-24xx" },
    ]);
    expect(p.missing).toEqual({});
  });
  it("the summary names each refused cell and why", () => {
    const m: MatrixReport = {
      started: "2026-11-21T00:00:00.000Z",
      finished: "2026-11-21T00:01:00.000Z",
      seconds: 60,
      settings: {
        cells: [],
        runs: 1,
        turns: null,
        timeoutSec: 900,
        onlyFailed: null,
      },
      cells: [],
      unavailable: {},
      refused: [{ agent: "grok", script: "setup-24xx" }],
    };
    expect(formatSummary(m, "m.json").join("\n")).toMatch(
      /grok setup-24xx: not run: the private rulebook is not sent/,
    );
  });
  it("an agent named but not on PATH is missing; scripted needs no binary", () => {
    const p = planMatrix(
      {
        agents: ["codex", "scripted"],
        scripts: ["core-10"],
        runs: 1,
        turns: 3,
        timeoutSec: 60,
        onlyFailed: null,
      },
      ["claude"],
      null,
    );
    expect(p).toMatchObject({
      cells: cells(["codex", "scripted"], ["core-10"]),
      runs: 1,
      turns: 3,
      timeoutSec: 60,
      missing: { codex: "codex is not on PATH" },
    });
  });
  it("refuses a matrix with no agent at all", () => {
    expect(() =>
      planMatrix(
        {
          agents: null,
          scripts: null,
          runs: null,
          turns: null,
          timeoutSec: null,
          onlyFailed: null,
        },
        [],
        null,
      ),
    ).toThrow(
      /No agent on PATH \(claude, codex, opencode, antigravity or grok\)/,
    );
  });
});

/** A matrix file as a finished matrix writes it. */
const previousReport = (): MatrixReport => ({
  started: "2026-11-19T20:00:00.000Z",
  finished: "2026-11-19T21:00:00.000Z",
  seconds: 3600,
  settings: {
    cells: cells(["claude", "codex", "opencode"], ["core-10", "world-10"]),
    runs: 1,
    turns: 3,
    timeoutSec: 300,
    onlyFailed: null,
  },
  cells: [
    cell("claude", "core-10", "pass"),
    cell("claude", "world-10", "fail"),
    cell("codex", "core-10", "unavailable"),
    cell("codex", "world-10", "skipped"),
    cell("opencode", "core-10", "pass"),
    cell("opencode", "world-10", "pass"),
  ],
  unavailable: { codex: "codex core-10: turn 1: usage limit" },
});
function cell(
  agent: Agent,
  script: ScriptName,
  result: CellReport["result"],
): CellReport {
  return {
    agent,
    script,
    result,
    runs:
      result === "skipped"
        ? []
        : [
            outcome(
              result === "pass"
                ? "pass"
                : result === "fail"
                  ? "fail"
                  : result === "agent-fail"
                    ? "agent-fail"
                    : "unavailable",
            ),
          ],
    seconds: result === "skipped" ? 0 : 10,
    note: null,
  };
}

describe("--only-failed", () => {
  const file = join(root, "matrix-prev.json");
  writeFileSync(file, JSON.stringify(previousReport()));
  const args = {
    agents: null,
    scripts: null,
    runs: null,
    turns: null,
    timeoutSec: null,
    onlyFailed: file,
  };
  it("re-runs only the cells that did not pass, with that matrix's settings unless given", () => {
    const prev = readMatrixFile(file);
    expect(planMatrix(args, ["claude", "codex", "opencode"], prev)).toEqual({
      cells: [
        { agent: "claude", script: "world-10" },
        { agent: "codex", script: "core-10" },
        { agent: "codex", script: "world-10" },
      ],
      runs: 1,
      turns: 3,
      timeoutSec: 300,
      onlyFailed: file,
      missing: {},
      refused: [],
    });
    expect(
      planMatrix(
        { ...args, agents: ["claude"], runs: 2, turns: 10 },
        ["claude"],
        prev,
      ),
    ).toMatchObject({
      cells: [{ agent: "claude", script: "world-10" }],
      runs: 2,
      turns: 10,
    });
    // Codex has gone from PATH since.
    expect(planMatrix(args, ["claude"], prev).missing).toEqual({
      codex: "codex is not on PATH",
    });
  });
  it("nothing to re-run when every cell passed", () => {
    const all = previousReport();
    const passed = {
      ...all,
      cells: all.cells.map((c) => ({ ...c, result: "pass" as const })),
    };
    const f = join(root, "matrix-passed.json");
    writeFileSync(f, JSON.stringify(passed));
    expect(
      planMatrix({ ...args, onlyFailed: f }, ["claude"], readMatrixFile(f))
        .cells,
    ).toEqual([]);
  });
  it("refuses a file that is not a matrix", () => {
    const f = join(root, "not-a-matrix.json");
    writeFileSync(f, JSON.stringify({ cells: "x" }));
    expect(() => readMatrixFile(f)).toThrow(/not a matrix/);
    expect(() => readMatrixFile(join(root, "gone.json"))).toThrow(/gone\.json/);
  });
});

describe("formatSummary", () => {
  it("a table of cell, runs, result, time and run folders, then who was unavailable", () => {
    const m = previousReport();
    const text = formatSummary(m, "/runs/matrix-x.json").join("\n");
    expect(text).toMatch(/^cell\s+runs\s+result\s+time\s+run folders$/m);
    expect(text).toMatch(/^claude world-10\s+1\s+FAIL\s+10 s\s+fail$/m);
    expect(text).toMatch(/^codex world-10\s+0\s+skipped\s+0 s\s+-$/m);
    expect(text).toContain(
      "codex unavailable: codex core-10: turn 1: usage limit; its remaining cells were skipped",
    );
    expect(text).toContain(
      "3/6 cell(s) passed, 0 agent-fail, 1 failed, 2 unavailable or skipped",
    );
    expect(text).toContain("total time 1 h 0 min");
    expect(text).toContain("/runs/matrix-x.json");
  });
  it("shows pass, agent-fail and fail as three states, and warns about each agent-fail cell", () => {
    const m = previousReport();
    const mixed: MatrixReport = {
      ...m,
      cells: [
        cell("claude", "core-10", "pass"),
        {
          ...cell("opencode", "core-10", "agent-fail"),
          runs: [
            outcome("agent-fail", {
              warnings: ["min-events", "no-narration-leaks"],
            }),
            outcome("agent-fail", { warnings: ["min-events"] }),
          ],
        },
        cell("claude", "world-10", "fail"),
      ],
    };
    const lines = formatSummary(mixed, "/runs/matrix-x.json");
    const text = lines.join("\n");
    expect(text).toMatch(/^claude core-10\s+1\s+PASS\s/m);
    expect(text).toMatch(/^opencode core-10\s+2\s+AGENT-FAIL\s/m);
    expect(text).toMatch(/^claude world-10\s+1\s+FAIL\s/m);
    expect(text).toContain(
      "1/3 cell(s) passed, 1 agent-fail, 1 failed, 0 unavailable or skipped",
    );
    expect(lines).toContain(
      "warning: opencode core-10 agent-fail: min-events, no-narration-leaks (the agent played badly; not a Bardo failure)",
    );
    expect(text).not.toMatch(/warning: claude/);
  });
});

describe("formatRun", () => {
  const cellOf = { agent: "opencode", script: "core-10" } as const;
  const at = new Date("2026-11-20T16:26:07Z");
  it("names a bardo failure by its assertions and an agent failure as a warning", () => {
    expect(
      formatRun(
        cellOf,
        1,
        outcome("fail", { failing: ["check-clean", "no-book-text"] }),
        at,
      ),
    ).toBe(
      "16:26:07 opencode core-10 run 1: FAIL (check-clean, no-book-text), 10 s, fail",
    );
    expect(
      formatRun(
        cellOf,
        2,
        outcome("agent-fail", { warnings: ["min-events"] }),
        at,
      ),
    ).toBe(
      "16:26:07 opencode core-10 run 2: AGENT-FAIL (min-events), 10 s, agent-fail",
    );
  });
  it("shows the cost an agent reported (grok)", () => {
    expect(
      formatRun(
        { agent: "grok", script: "core-10" },
        1,
        outcome("pass", { costUsd: 0.4321 }),
        at,
      ),
    ).toBe(
      "16:26:07 grok core-10 run 1: PASS, 10 s, reported cost $0.4321, pass",
    );
  });
});

describe("matrixExitCode", () => {
  it("0 when nothing failed and something passed; unavailable is not a fail", () => {
    const m = previousReport();
    expect(matrixExitCode(m)).toBe(1); // claude world-10 failed
    const noFail = { ...m, cells: m.cells.filter((c) => c.result !== "fail") };
    expect(matrixExitCode(noFail)).toBe(0);
    const nonePassed = {
      ...m,
      cells: m.cells.filter(
        (c) => c.result === "unavailable" || c.result === "skipped",
      ),
    };
    expect(matrixExitCode(nonePassed)).toBe(1);
  });
  it("agent-fail cells alone exit 0 (a warning); a fail anywhere still exits 1", () => {
    const m = previousReport();
    const agentOnly = {
      ...m,
      cells: [
        cell("claude", "core-10", "pass"),
        cell("opencode", "core-10", "agent-fail"),
      ],
    };
    expect(matrixExitCode(agentOnly)).toBe(0);
    const everyCellAgentFail = {
      ...m,
      cells: [
        cell("claude", "core-10", "agent-fail"),
        cell("opencode", "core-10", "agent-fail"),
      ],
    };
    expect(matrixExitCode(everyCellAgentFail)).toBe(0);
    expect(
      matrixExitCode({
        ...agentOnly,
        cells: [...agentOnly.cells, cell("codex", "core-10", "fail")],
      }),
    ).toBe(1);
  });
  it("--only-failed runs again a cell that was agent-fail", () => {
    const m = previousReport();
    const f = join(root, "matrix-agent-fail.json");
    writeFileSync(
      f,
      JSON.stringify({
        ...m,
        cells: [cell("opencode", "core-10", "agent-fail")],
      }),
    );
    expect(
      planMatrix(
        {
          agents: null,
          scripts: null,
          runs: null,
          turns: null,
          timeoutSec: null,
          onlyFailed: f,
        },
        ["opencode"],
        readMatrixFile(f),
      ).cells,
    ).toEqual([{ agent: "opencode", script: "core-10" }]);
  });
});
