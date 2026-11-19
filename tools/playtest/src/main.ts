// pnpm playtest --agent claude|codex|opencode|scripted --script <name> [--model] [--runs] [--turns]
import { parseOptions, USAGE } from "./args.ts";
import { killActive } from "./proc.ts";
import { playRun } from "./run.ts";
import { firstTurns, loadScript } from "./script.ts";

const parsed = parseOptions(process.argv.slice(2));
if (!parsed.ok) {
  if (parsed.help) {
    console.log(USAGE);
    process.exit(0);
  }
  console.error(`${parsed.error}\n\n${USAGE}`);
  process.exit(1);
}
const o = parsed.options;

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
  process.on(signal, () => {
    killActive();
    process.exit(130);
  });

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
