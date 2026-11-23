// Re-grading a saved run: every assertion of the current code, run again on the run folder's
// collected.json. No agent starts. result.regraded.json goes beside result.json, which stays
// as the run wrote it.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_PACK, serializePack } from "@bardo/core";
import { type Agent, MATRIX_AGENTS, SCRIPTS, type ScriptName } from "./args.ts";
import {
  type AssertionResult,
  assertAll,
  type Collected,
  type Verdict,
  verdictOf,
} from "./assertions.ts";
import { parseOutput } from "./drivers.ts";
import { invariantsOf, loadScript } from "./script.ts";

export interface Regraded {
  readonly runDir: string;
  /** Every assertion passed (what result.json's `pass` has always meant). */
  readonly pass: boolean;
  /** pass, agent-fail (only agent-class assertions failed) or fail (a bardo-class one did). */
  readonly verdict: Verdict;
  readonly assertions: readonly AssertionResult[];
  /** What result.json said (null: no readable result.json). */
  readonly was: boolean | null;
  /** The same as a verdict: result.json's own, else its boolean read as pass or fail. */
  readonly wasVerdict: Verdict | null;
  /** Why the run could not be graded (no readable collected.json); null when it was. */
  readonly error: string | null;
}

// The fields every harness version wrote. Newer optional ones (shim, startFiles, startRules,
// turns[].rules) stay absent on older runs, and the assertions keep their fallbacks for them.
const REQUIRED = {
  turns: Array.isArray,
  events: Array.isArray,
  rolls: Array.isArray,
  party: Array.isArray,
  assert: (v: unknown) => typeof v === "object" && v !== null,
  files: (v: unknown) => typeof v === "object" && v !== null,
} as const;

function readCollected(dir: string): Collected | string {
  const file = join(dir, "collected.json");
  let c: Record<string, unknown>;
  try {
    c = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    return `cannot read ${file}: ${(e as Error).message}`;
  }
  if (typeof c !== "object" || c === null) return `${file} is not an object`;
  const missing = Object.entries(REQUIRED)
    .filter(([k, ok]) => !ok(c[k]))
    .map(([k]) => k);
  if (missing.length > 0)
    return `${file} lacks ${missing.join(", ")}: not a playtest run`;
  // Runs from before the world pack check: the built-in pack is the default.
  if (typeof c.defaultPack !== "string")
    c.defaultPack = serializePack(DEFAULT_PACK);
  // Runs from before the player views were collected: what Bardo printed is still in the folder.
  if (!Array.isArray(c.playerViews)) {
    const views = ["history.json", "rolls.json"].flatMap((name) => {
      try {
        return [readFileSync(join(dir, name), "utf8")];
      } catch {
        return [];
      }
    });
    if (views.length > 0) c.playerViews = views;
  }
  fillTurns(
    dir,
    c as unknown as { agent: unknown; turns: Record<string, unknown>[] },
  );
  return c as unknown as Collected;
}

const AGENT_NAMES: readonly unknown[] = MATRIX_AGENTS;

/**
 * Runs from before each turn's Bardo output, stream state and stderr were collected: they are
 * still in the folder (out/turn-NN.jsonl and .stderr). Read again here; a stream that is gone
 * stays unknown, which the leak check takes as "cannot rule Bardo out".
 */
function fillTurns(
  dir: string,
  c: { agent: unknown; turns: Record<string, unknown>[] },
) {
  const read = (name: string) => {
    try {
      return readFileSync(join(dir, "out", name), "utf8");
    } catch {
      return null;
    }
  };
  for (const t of c.turns) {
    if (typeof t !== "object" || t === null || typeof t.turn !== "number")
      continue;
    const nn = String(t.turn).padStart(2, "0");
    if (t.streamComplete === undefined && AGENT_NAMES.includes(c.agent)) {
      const stream = read(`turn-${nn}.jsonl`);
      if (stream !== null) {
        const o = parseOutput(c.agent as Agent, stream);
        t.bardoOutputs = o.bardoOutputs;
        t.streamComplete = o.streamComplete;
      }
    }
    if (t.stderr === undefined) {
      const stderr = read(`turn-${nn}.stderr`);
      if (stderr !== null) t.stderr = stderr.slice(0, 2000);
    }
  }
}

function previous(dir: string): {
  pass: boolean | null;
  verdict: Verdict | null;
} {
  const file = join(dir, "result.json");
  if (!existsSync(file)) return { pass: null, verdict: null };
  try {
    const r = JSON.parse(readFileSync(file, "utf8"));
    const pass = typeof r?.pass === "boolean" ? r.pass : null;
    const verdict: Verdict | null = VERDICTS.includes(r?.verdict)
      ? r.verdict
      : pass === null
        ? null
        : pass
          ? "pass"
          : "fail";
    return { pass, verdict };
  } catch {
    return { pass: null, verdict: null };
  }
}

const VERDICTS: readonly unknown[] = ["pass", "agent-fail", "fail"];

/**
 * The run's assertions plus the current script's invariants (invariantsOf), which hold after
 * any turn: a run made before an invariant existed, or a smoke run whose harness dropped it, is
 * graded on it too. A script this harness no longer has adds nothing.
 */
function withInvariants(c: Collected): Collected {
  if (!(SCRIPTS as readonly string[]).includes(c.script)) return c;
  try {
    const script = loadScript(c.script as ScriptName);
    return { ...c, assert: { ...invariantsOf(script.assert), ...c.assert } };
  } catch {
    return c;
  }
}

export function regradeRun(runDir: string): Regraded {
  const { pass: was, verdict: wasVerdict } = previous(runDir);
  const c = readCollected(runDir);
  if (typeof c === "string")
    return {
      runDir,
      pass: false,
      verdict: "fail",
      assertions: [],
      was,
      wasVerdict,
      error: c,
    };
  const assertions = assertAll(withInvariants(c));
  const pass = assertions.every((a) => a.pass);
  const verdict = verdictOf(assertions);
  writeFileSync(
    join(runDir, "result.regraded.json"),
    `${JSON.stringify(
      {
        regraded: new Date().toISOString(),
        runDir,
        pass,
        verdict,
        was,
        wasVerdict,
        assertions,
      },
      null,
      2,
    )}\n`,
  );
  return { runDir, pass, verdict, assertions, was, wasVerdict, error: null };
}

const WORD: Record<Verdict, string> = {
  pass: "PASS",
  "agent-fail": "AGENT-FAIL",
  fail: "FAIL",
};

/**
 * PASS, AGENT-FAIL or FAIL and the folder, then each failing assertion with its details: FAIL
 * for a bardo-class one, WARN for an agent-class one.
 */
export function formatRegrade(r: Regraded): string[] {
  if (r.error !== null) return [`FAIL ${r.runDir}: ${r.error}`];
  const changed =
    r.wasVerdict !== null && r.wasVerdict !== r.verdict
      ? ` (result.json said ${WORD[r.wasVerdict]})`
      : "";
  return [
    `${WORD[r.verdict]} ${r.runDir}${changed}`,
    ...r.assertions
      .filter((a) => !a.pass)
      .map(
        (a) =>
          `  ${a.class === "bardo" ? "FAIL" : "WARN"} ${a.id}: ${a.detail}`,
      ),
  ];
}
