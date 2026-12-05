// Issue #75: BARDO_CAMPAIGN beat the folder you stand in, so a stale one wrote to another
// campaign; a --campaign folder that is missing or a file got the hint for no campaign at all;
// out-of-range dice read as "not understood"; and history -n 0 showed one entry.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  bardoIn,
  cleanup,
  copyExample,
  ENTRY,
  spawnBounded,
} from "./helpers.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(join(d, ".."));
});
const campaign = () => {
  const dir = copyExample();
  made.push(dir);
  return dir;
};
const inFolder = (
  cwd: string,
  env: Record<string, string>,
  ...args: string[]
) =>
  spawnBounded(process.execPath, [ENTRY, ...args], {
    cwd,
    env: { ...process.env, ...env },
  });

describe("CLI contracts (issue #75)", () => {
  it("the folder you stand in wins over BARDO_CAMPAIGN, which is used outside any campaign", () => {
    const here = campaign();
    const other = campaign();
    const r = inFolder(here, { BARDO_CAMPAIGN: other }, "record", "Here.");
    expect(r.status, r.stderr).toBe(0);
    const log = (dir: string) =>
      readFileSync(join(dir, ".bardo/events.jsonl"), "utf8");
    expect(log(here)).toContain("Here.");
    expect(() => log(other)).toThrow();
    const outside = inFolder(
      join(here, ".."),
      { BARDO_CAMPAIGN: other },
      "record",
      "There.",
    );
    expect(outside.status, outside.stderr).toBe(0);
    expect(log(other)).toContain("There.");
  });
  it("a --campaign folder that is missing or a file is named as such, with a hint that fits", async () => {
    const dir = campaign();
    const missing = await bardoIn(join(dir, "nope"), "scene", "--json");
    expect(missing.json).toMatchObject({
      error: {
        code: "NO_CAMPAIGN",
        message: expect.stringContaining("does not exist"),
      },
    });
    const file = join(dir, "..", "a-file");
    writeFileSync(file, "x");
    const isFile = await bardoIn(file, "scene", "--json");
    expect(isFile.json).toMatchObject({
      error: { message: expect.stringContaining("is a file") },
    });
    // the path typed is never shown: it could hold a hidden name, and no lens exists yet
    expect(JSON.stringify(missing.json)).not.toContain("nope");
    expect(JSON.stringify(isFile.json)).not.toContain("a-file");
    for (const r of [missing, isFile])
      expect(JSON.stringify(r.json)).not.toMatch(
        /parent folder|pass --campaign/,
      );
  });
  it("dice past a limit name the limit, never 'not understood'", async () => {
    const dir = campaign();
    for (const [expr, says] of [
      ["1000d6", /dice per term/],
      ["2d6+99999999", /at most 1,000/],
      ["1d99999", /sides/],
      // any length, up to the expression's 64 characters (PR #88 review)
      ["2d6+0000001001", /at most 1,000/],
      ["1d000000001001", /sides/],
    ] as const) {
      const r = await bardoIn(dir, "roll", expr, "--reason", "x", "--json");
      expect(r.json).toMatchObject({ error: { code: "BAD_DICE" } });
      expect(JSON.stringify(r.json), expr).toMatch(says);
    }
  });
  it("history refuses a count of 0 or less", async () => {
    const dir = campaign();
    for (const n of ["0", "-5"]) {
      const r = await bardoIn(dir, "history", "-n", n, "--json");
      expect(r.json, n).toMatchObject({ ok: false, error: { code: "USAGE" } });
    }
  });
});
