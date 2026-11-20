// Re-grading a saved run: every assertion of the current code, run again on the run folder's
// collected.json. No agent starts. result.regraded.json goes beside result.json, which stays
// as the run wrote it.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_PACK, serializePack } from "@bardo/core";
import {
  type AssertionResult,
  assertAll,
  type Collected,
} from "./assertions.ts";

export interface Regraded {
  readonly runDir: string;
  readonly pass: boolean;
  readonly assertions: readonly AssertionResult[];
  /** What result.json said (null: no readable result.json). */
  readonly was: boolean | null;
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
  return c as unknown as Collected;
}

function previousPass(dir: string): boolean | null {
  const file = join(dir, "result.json");
  if (!existsSync(file)) return null;
  try {
    const r = JSON.parse(readFileSync(file, "utf8"));
    return typeof r?.pass === "boolean" ? r.pass : null;
  } catch {
    return null;
  }
}

export function regradeRun(runDir: string): Regraded {
  const was = previousPass(runDir);
  const c = readCollected(runDir);
  if (typeof c === "string")
    return { runDir, pass: false, assertions: [], was, error: c };
  const assertions = assertAll(c);
  const pass = assertions.every((a) => a.pass);
  writeFileSync(
    join(runDir, "result.regraded.json"),
    `${JSON.stringify(
      { regraded: new Date().toISOString(), runDir, pass, was, assertions },
      null,
      2,
    )}\n`,
  );
  return { runDir, pass, assertions, was, error: null };
}

const word = (pass: boolean) => (pass ? "PASS" : "FAIL");

/** PASS/FAIL and the folder, then each failing assertion with its details. */
export function formatRegrade(r: Regraded): string[] {
  if (r.error !== null) return [`FAIL ${r.runDir}: ${r.error}`];
  const changed =
    r.was !== null && r.was !== r.pass
      ? ` (result.json said ${word(r.was)})`
      : "";
  return [
    `${word(r.pass)} ${r.runDir}${changed}`,
    ...r.assertions
      .filter((a) => !a.pass)
      .map((a) => `  FAIL ${a.id}: ${a.detail}`),
  ];
}
