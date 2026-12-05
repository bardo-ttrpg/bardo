// Issue #74: check and recovery gave wrong or unfollowable advice. check read a campaign while
// another command committed and reported damage that was not there; after a stop mid-commit it
// told the person to restore a backup; a deleted event log was started over; and the
// UNDO_CONFLICT hint offered a way out (accepting the edit) that did not work.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  bardoBin,
  bardoBinAsync,
  bardoIn,
  cleanup,
  copyExample,
  hasBin,
} from "./helpers.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(join(d, ".."));
});
const played = async (...records: string[]) => {
  const dir = copyExample();
  made.push(dir);
  for (const r of records)
    expect((await bardoIn(dir, "record", r)).code).toBe(0);
  return dir;
};
const codesOf = (json: unknown) =>
  (
    (json as { data?: { errors?: { code: string }[] } } | null)?.data?.errors ??
    []
  ).map((e) => e.code);

describe("check and recovery advice (issue #74)", () => {
  it.skipIf(!hasBin())(
    "check run while commands commit reports no damage that is not there",
    async () => {
      const dir = await played("One.");
      const writes = Array.from({ length: 8 }, (_, i) =>
        bardoBinAsync(dir, ["record", `Line ${i}.`], {
          BARDO_LOCK_WAIT_MS: "30000",
        }),
      );
      const checks = Array.from({ length: 8 }, () =>
        bardoBinAsync(dir, ["check", "--json"], {
          BARDO_LOCK_WAIT_MS: "30000",
        }),
      );
      for (const w of await Promise.all(writes)) expect(w.code).toBe(0);
      for (const c of await Promise.all(checks)) {
        expect(c.code, c.stdout).toBe(0);
        expect(codesOf(c.json)).toEqual([]);
      }
    },
  );
  it.skipIf(!hasBin())(
    "after a stop mid-commit, check reports only the stopped command, never a backup to restore",
    async () => {
      const dir = await played("One.");
      const fault = { BARDO_TESTING: "1", BARDO_TEST_FAULT: "state" };
      expect(bardoBin(dir, ["record", "Two."], fault).code).toBe(86);
      const c = await bardoIn(dir, "check", "--json");
      expect(codesOf(c.json)).toEqual(["PENDING_RECOVERY"]);
      expect(c.stdout).not.toMatch(/backup/i);
    },
  );
  it("a deleted event log, with events in the state, is refused, never started over", async () => {
    const dir = await played("One.", "Two.");
    rmSync(join(dir, ".bardo/events.jsonl"));
    const state = readFileSync(join(dir, ".bardo/state.json"), "utf8");
    for (const args of [
      ["record", "Three."],
      ["setup", "done"],
    ]) {
      const r = await bardoIn(dir, ...args, "--json");
      expect(r.json).toMatchObject({
        ok: false,
        error: { code: "BAD_CAMPAIGN" },
      });
    }
    expect(readFileSync(join(dir, ".bardo/state.json"), "utf8")).toBe(state);
  });
  // PR #87 review: an emptied log is no different from a deleted one
  it("an emptied event log, with events in the state, is refused too", async () => {
    const dir = await played("One.", "Two.");
    writeFileSync(join(dir, ".bardo/events.jsonl"), "");
    for (const args of [
      ["record", "Three."],
      ["setup", "done"],
    ]) {
      const r = await bardoIn(dir, ...args, "--json");
      expect(r.json).toMatchObject({
        ok: false,
        error: {
          code: "BAD_CAMPAIGN",
          message: expect.stringContaining("holds no events"),
        },
      });
    }
    expect(readFileSync(join(dir, ".bardo/events.jsonl"), "utf8")).toBe("");
  });
  it("the UNDO_CONFLICT hint never offers accepting the edit, which does not let undo through", async () => {
    const dir = await played();
    expect((await bardoIn(dir, "set", "wren", "mood=tired")).code).toBe(0);
    const wren = join(dir, "characters/wren.md");
    writeFileSync(wren, readFileSync(wren, "utf8").replace("tired", "grumpy"));
    const r = await bardoIn(dir, "undo", "--json");
    expect(r.json).toMatchObject({ error: { code: "UNDO_CONFLICT" } });
    const hint = (r.json as unknown as { error: { hint: string } }).error.hint;
    expect(hint).toMatch(/put the change back by hand/);
    expect(hint).toMatch(/does not let undo through/);
  });
});
