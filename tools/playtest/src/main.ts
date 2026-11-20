// pnpm playtest --agent <a> --script <s> [...] | --matrix [...] | --regrade <run-dir>...
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentsOnPath, parseCommand, USAGE } from "./args.ts";
import {
  formatRun,
  formatSummary,
  type MatrixReport,
  matrixExitCode,
  planMatrix,
  playOnce,
  readMatrixFile,
  runMatrix,
} from "./matrix.ts";
import { killActive } from "./proc.ts";
import { formatRegrade, regradeRun } from "./regrade.ts";
import { playRun, runsRoot, stamp } from "./run.ts";
import { firstTurns, loadScript } from "./script.ts";

const parsed = parseCommand(process.argv.slice(2));
if (!parsed.ok) {
  if (parsed.help) {
    console.log(USAGE);
    process.exit(0);
  }
  console.error(`${parsed.error}\n\n${USAGE}`);
  process.exit(1);
}
const command = parsed.command;

// On the way out, the matrix file gets what has finished so far.
let onExit = () => {};
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
  process.on(signal, () => {
    killActive();
    onExit();
    process.exit(130);
  });

if (command.kind === "regrade") {
  const count = { pass: 0, "agent-fail": 0, fail: 0 };
  for (const dir of command.dirs) {
    const r = regradeRun(dir);
    for (const line of formatRegrade(r)) console.log(line);
    count[r.verdict]++;
  }
  console.log(
    `${count.pass}/${command.dirs.length} run(s) passed, ${count["agent-fail"]} agent-fail, ${count.fail} failed`,
  );
  process.exit(count.fail === 0 ? 0 : 1);
}

if (command.kind === "single") {
  const o = command.options;
  const script = firstTurns(loadScript(o.script), o.turns);
  let failed = 0;
  let agentFailed = 0;
  for (let i = 1; i <= o.runs; i++) {
    console.log(
      `== ${o.agent} ${o.script}${o.model ? ` (${o.model})` : ""}, run ${i}/${o.runs}, ${script.turns.length} turn(s)`,
    );
    try {
      const r = await playRun(o, script, process.env, (l) => console.log(l));
      for (const a of r.assertions)
        console.log(
          `${a.pass ? "PASS" : a.class === "bardo" ? "FAIL" : "WARN"} ${a.id}: ${a.detail}`,
        );
      console.log(
        `${r.verdict === "pass" ? "PASSED" : r.verdict === "agent-fail" ? "AGENT-FAILED (the agent played badly; not a Bardo failure)" : "FAILED"}: ${r.runDir}`,
      );
      if (r.verdict === "fail") failed++;
      else if (r.verdict === "agent-fail") agentFailed++;
    } catch (e) {
      killActive();
      console.error(`run ${i} could not finish: ${(e as Error).message}`);
      failed++;
    }
  }
  if (o.runs > 1)
    console.log(
      `${o.runs - failed - agentFailed}/${o.runs} run(s) passed, ${agentFailed} agent-fail, ${failed} failed`,
    );
  process.exit(failed === 0 ? 0 : 1);
}

if (command.kind === "matrix") {
  const m = command.matrix;
  let plan: ReturnType<typeof planMatrix>;
  try {
    plan = planMatrix(
      m,
      agentsOnPath(process.env),
      m.onlyFailed ? readMatrixFile(m.onlyFailed) : null,
    );
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
  if (plan.cells.length === 0) {
    console.log(`Every cell passed in ${m.onlyFailed}: nothing to re-run.`);
    process.exit(0);
  }
  const root = runsRoot(process.env);
  mkdirSync(root, { recursive: true });
  const file = join(root, `matrix-${stamp()}.json`);
  let last: MatrixReport | null = null;
  const save = (r: MatrixReport) => {
    last = r;
    writeFileSync(file, `${JSON.stringify(r, null, 2)}\n`);
  };
  onExit = () => {
    if (last) {
      save(last);
      console.log(`interrupted; what finished is in ${file}`);
    }
  };
  const agents = [...new Set(plan.cells.map((c) => c.agent))];
  console.log(
    `== matrix: ${agents.join(", ")} x ${[...new Set(plan.cells.map((c) => c.script))].join(", ")}; ${plan.runs} passing run(s) in a row per cell${plan.turns ? `, ${plan.turns} turn(s)` : ""}`,
  );
  for (const [agent, why] of Object.entries(plan.missing))
    console.log(`${agent}: ${why}; its cells are skipped`);
  const report = await runMatrix(plan, playOnce(plan, process.env), {
    onRun: (cell, i, o) => console.log(formatRun(cell, i, o, new Date())),
    onChange: save,
  });
  console.log("");
  for (const line of formatSummary(report, file)) console.log(line);
  process.exit(matrixExitCode(report));
}
