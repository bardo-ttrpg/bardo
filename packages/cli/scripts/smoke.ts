// Plays a few moves with a bardo you name and fails on any wrong answer: the release runs it on
// each standalone binary, the tests on the bundle. node scripts/smoke.ts <command> [args...]

import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import pkg from "../package.json" with { type: "json" };

// paths from where it was started: the moves run in a folder of their own
const [command, ...prefix] = process.argv
  .slice(2)
  .map((a) => (existsSync(a) ? resolve(a) : a));
assert(command, "usage: smoke.ts <command> [args...]");
const home = mkdtempSync(join(tmpdir(), "bardo-smoke-"));
const bardo = (...args: string[]) =>
  execFileSync(command, [...prefix, ...args], {
    cwd: home,
    encoding: "utf8",
    env: { ...process.env, BARDO_CAMPAIGN: "" },
    timeout: 60_000,
  });
const json = (...args: string[]) => {
  const r = JSON.parse(bardo(...args, "--json"));
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.data;
};

try {
  assert.equal(bardo("--version").trim(), `bardo v${pkg.version}`);
  assert.equal(json("init", "camp", "--name", "Smoke").name, "Smoke");
  const c = ["--campaign", join(home, "camp")];
  assert.match(bardo(...c, "guide"), /^# Game Master guide: Smoke\n/);
  const roll = json(...c, "roll", "2d6", "--reason", "smoke");
  assert.equal(roll.terms[0].dice.length, 2);
  assert(roll.total >= 2 && roll.total <= 12);
  assert.equal(json(...c, "undo").undid, 2);
  assert.deepEqual(json(...c, "check").errors, []);
  console.log(`smoke: ${command} ${prefix.join(" ")} plays`);
} finally {
  rmSync(home, { recursive: true, force: true });
}
