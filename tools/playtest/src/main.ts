// pnpm playtest --agent <a> --script <s> [...] | --matrix [...] | --regrade <run-dir>...
import { parseCommand, USAGE } from "./args.ts";
import { killActive } from "./proc.ts";
import { formatRegrade, regradeRun } from "./regrade.ts";
import { playRun } from "./run.ts";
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

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
  process.on(signal, () => {
    killActive();
    process.exit(130);
  });

if (command.kind === "regrade") {
  let passed = 0;
  for (const dir of command.dirs) {
    const r = regradeRun(dir);
    for (const line of formatRegrade(r)) console.log(line);
    if (r.pass) passed++;
  }
  console.log(`${passed}/${command.dirs.length} run(s) passed`);
  process.exit(passed === command.dirs.length ? 0 : 1);
}

if (command.kind === "single") {
  const o = command.options;
  const script = firstTurns(loadScript(o.script), o.turns);
  let failed = 0;
  for (let i = 1; i <= o.runs; i++) {
    console.log(
      `== ${o.agent} ${o.script}${o.model ? ` (${o.model})` : ""}, run ${i}/${o.runs}, ${script.turns.length} turn(s)`,
    );
    try {
      const r = await playRun(o, script, process.env, (l) => console.log(l));
      for (const a of r.assertions)
        console.log(`${a.pass ? "PASS" : "FAIL"} ${a.id}: ${a.detail}`);
      console.log(`${r.pass ? "PASSED" : "FAILED"}: ${r.runDir}`);
      if (!r.pass) failed++;
    } catch (e) {
      killActive();
      console.error(`run ${i} could not finish: ${(e as Error).message}`);
      failed++;
    }
  }
  if (o.runs > 1) console.log(`${o.runs - failed}/${o.runs} run(s) passed`);
  process.exit(failed === 0 ? 0 : 1);
}
