// Real processes: the lock, the journal and the logs must hold up when commands race or die.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  bardoBin,
  bardoBinAsync,
  cleanup,
  copyExample,
  lines,
  snapshot,
} from "./helpers.ts";

const dirs: string[] = [];
const campaign = () => {
  const d = copyExample();
  dirs.push(join(d, ".."));
  return d;
};
afterEach(() => {
  while (dirs.length) cleanup(dirs.pop() as string);
});

// Event and dice lines without their wall-clock times and dice values, for comparing runs.
const logOf = (dir: string) => ({
  events: lines(join(dir, ".bardo/events.jsonl")).map((e) => ({
    seq: e.seq,
    command: e.command,
    files: e.files,
    rolls: e.rolls,
    undoes: e.undoes,
  })),
  dice: lines(join(dir, ".bardo/dice.jsonl")).map((d) => ({
    id: d.id,
    type: d.type,
    seq: d.seq,
    reason: d.reason,
  })),
});

describe("concurrency", () => {
  it("8 concurrent rolls lose no log lines", async () => {
    const dir = campaign();
    const runs = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        bardoBinAsync(dir, ["roll", "1d20", "--reason", `race ${i}`, "--json"]),
      ),
    );
    for (const r of runs) expect(r.code, r.stderr + r.stdout).toBe(0);
    const events = lines(join(dir, ".bardo/events.jsonl"));
    const dice = lines(join(dir, ".bardo/dice.jsonl"));
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(dice).toHaveLength(8);
    expect(new Set(dice.map((d) => d.reason)).size).toBe(8);
    expect(dice.map((d) => d.seq).sort((a, b) => a - b)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8,
    ]);
    expect(
      JSON.parse(readFileSync(join(dir, ".bardo/state.json"), "utf8")).revision,
    ).toBe(8);
    expect(existsSync(join(dir, ".bardo/lock"))).toBe(false);
    expect(bardoBin(dir, ["check", "--json"]).json).toMatchObject({
      ok: true,
      data: { errors: [] },
    });
  }, 60_000);
});

describe("crash recovery", () => {
  const steps = [
    "lock",
    "journal",
    "undo",
    "files",
    "state",
    "events",
    "dice",
    "clear",
  ];
  const turn = ["record", "Wren spots fresh mud on the cellar step.", "--json"];

  it("a crash after any commit step leaves a campaign the next command repairs", () => {
    const reference = campaign();
    expect(
      bardoBin(reference, ["roll", "2d6", "--reason", "warm-up"]).code,
    ).toBe(0);
    expect(bardoBin(reference, turn).code).toBe(0);
    expect(bardoBin(reference, ["roll", "1d6", "--reason", "after"]).code).toBe(
      0,
    );
    const want = snapshot(reference);
    const wantLog = logOf(reference);

    for (const step of steps) {
      const dir = campaign();
      expect(bardoBin(dir, ["roll", "2d6", "--reason", "warm-up"]).code).toBe(
        0,
      );
      const crashed = bardoBin(dir, turn, {
        BARDO_TESTING: "1",
        BARDO_TEST_FAULT: step,
      });
      expect(crashed.code, `crash at ${step}`).toBe(86);
      // The next command recovers: a crash before the journal loses the command, after it the
      // journal is replayed. Either way the files and logs are whole.
      const next = bardoBin(dir, ["roll", "1d6", "--reason", "after"]);
      expect(next.code, `${step}: ${next.stderr}`).toBe(0);
      expect(existsSync(join(dir, ".bardo/pending.json")), step).toBe(false);
      const log = logOf(dir);
      if (step === "lock") {
        // Nothing was written: the record is gone, the roll after it got its number.
        expect(
          log.events.map((e) => e.command),
          step,
        ).toEqual(["roll", "roll"]);
        expect(snapshot(dir).sessions).toBeUndefined();
      } else {
        expect(snapshot(dir), step).toEqual(want);
        expect(log, step).toEqual({
          events: wantLog.events,
          dice: wantLog.dice,
        });
      }
      const check = bardoBin(dir, ["check", "--json"]);
      expect(check.json, step).toMatchObject({
        ok: true,
        data: { errors: [] },
      });
    }
  }, 120_000);
});

describe("lock", () => {
  it("steals a lock whose process is gone", () => {
    const dir = campaign();
    const dead = spawnSync(process.execPath, ["-e", "process.exit(0)"])
      .pid as number;
    expect(bardoBin(dir, ["roll", "1d6", "--reason", "first"]).code).toBe(0);
    writeFileSync(
      join(dir, ".bardo/lock"),
      JSON.stringify({
        pid: dead,
        host: hostname(),
        ts: Date.now(),
        token: "x",
      }),
    );
    const r = bardoBin(dir, ["roll", "1d6", "--reason", "second", "--json"], {
      BARDO_TESTING: "1",
      BARDO_LOCK_WAIT_MS: "2000",
    });
    expect(r.code, r.stdout).toBe(0);
    expect(existsSync(join(dir, ".bardo/lock"))).toBe(false);
  });
  it("steals a lock older than 60 s, even from a live process", () => {
    const dir = campaign();
    expect(bardoBin(dir, ["roll", "1d6", "--reason", "first"]).code).toBe(0);
    writeFileSync(
      join(dir, ".bardo/lock"),
      JSON.stringify({
        pid: process.pid,
        host: hostname(),
        ts: Date.now() - 61_000,
        token: "x",
      }),
    );
    expect(bardoBin(dir, ["roll", "1d6", "--reason", "second"]).code).toBe(0);
  });
  it("waits for a live lock, then gives up with LOCK_TIMEOUT", () => {
    const dir = campaign();
    expect(bardoBin(dir, ["roll", "1d6", "--reason", "first"]).code).toBe(0);
    writeFileSync(
      join(dir, ".bardo/lock"),
      JSON.stringify({
        pid: process.pid,
        host: hostname(),
        ts: Date.now(),
        token: "x",
      }),
    );
    const r = bardoBin(dir, ["roll", "1d6", "--reason", "second", "--json"], {
      BARDO_TESTING: "1",
      BARDO_LOCK_WAIT_MS: "300",
    });
    expect(r.code).toBe(3);
    expect(r.json).toMatchObject({
      ok: false,
      error: { code: "LOCK_TIMEOUT" },
    });
    expect(lines(join(dir, ".bardo/dice.jsonl"))).toHaveLength(1);
  });
  // Supervisor item 12: the test seams do nothing unless BARDO_TESTING=1 is set as well.
  it("ignores BARDO_TEST_FAULT and BARDO_LOCK_WAIT_MS without BARDO_TESTING=1", () => {
    const dir = campaign();
    const r = bardoBin(dir, ["roll", "1d6", "--reason", "plain", "--json"], {
      BARDO_TESTING: "",
      BARDO_TEST_FAULT: "journal",
    });
    expect(r.code, r.stdout + r.stderr).toBe(0);
    expect(existsSync(join(dir, ".bardo/pending.json"))).toBe(false);
    writeFileSync(
      join(dir, ".bardo/lock"),
      JSON.stringify({
        pid: process.pid,
        host: hostname(),
        ts: Date.now(),
        token: "x",
      }),
    );
    const started = Date.now();
    const w = bardoBin(dir, ["roll", "1d6", "--reason", "waits", "--json"], {
      BARDO_TESTING: "",
      BARDO_LOCK_WAIT_MS: "50",
    });
    expect(w.json).toMatchObject({ error: { code: "LOCK_TIMEOUT" } });
    expect(Date.now() - started).toBeGreaterThan(4000); // the full 5 s wait
  }, 20_000);
});
