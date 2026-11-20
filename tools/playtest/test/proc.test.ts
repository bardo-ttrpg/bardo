// The process runner leaves nothing behind: a descendant in the group, one that left the group
// (setsid), and a whole tree on timeout are all killed.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, describe, expect, it, vi } from "vitest";
import { MARKER, markedProcesses, run } from "../src/proc.ts";

const dir = mkdtempSync(join(tmpdir(), "bardo-playtest-proc-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Alive and not a zombie: a killed process whose parent died waits a moment for its reaper.
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    return !/^\d+ \(.*\) [ZX]/.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return false;
  }
};

// Waits on a condition, not a fixed delay: the ceiling is generous because a loaded machine
// (a full pnpm check) can take seconds to start a node process, and only a real failure waits it out.
// Real timers, so it also works while the test has faked setTimeout.
const until = async (what: string, cond: () => boolean, ceilingMs = 30_000) => {
  const end = Date.now() + ceilingMs;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`gave up waiting for ${what}`);
    await sleep(20);
  }
};
const pidsOf = (file: string) => {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as number[];
  } catch {
    return null; // not written yet
  }
};

// Every call gets its own marker and pid file: a leftover timer or process of one run must never
// be able to reach another (the tests used to share one marker per name, and --repeats shows it).
let n = 0;
const fresh = (tag: string) => {
  const name = `${tag}-${process.pid}-${n++}`;
  return {
    pids: join(dir, `${name}.json`),
    marker: join(dir, name),
    env: {
      ...(process.env as Record<string, string>),
      [MARKER]: join(dir, name),
    },
  };
};
// A parent that starts two sleeping node children (one in its group, one detached into its
// own session), writes their pids, and then exits or hangs.
const tree = (pidFile: string, hang: boolean) => `
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const sleeper = ["-e", "setTimeout(() => {}, 60000)"];
const a = spawn(process.execPath, sleeper, { stdio: "ignore" });
const b = spawn(process.execPath, sleeper, { stdio: "ignore", detached: true });
fs.writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify([a.pid, b.pid]));
${hang ? "setTimeout(() => {}, 60000);" : "process.exit(0);"}
`;

describe("run", () => {
  it.skipIf(process.platform !== "linux")(
    "kills the group and a marked process that left it, once the main process exits",
    async () => {
      const t = fresh("exit");
      const r = await run(
        {
          cmd: process.execPath,
          args: ["-e", tree(t.pids, false)],
          cwd: dir,
          env: t.env,
        },
        60_000,
      );
      expect(r.code).toBe(0);
      expect(r.timedOut).toBe(false);
      const [a, b] = pidsOf(t.pids) as number[];
      await until(
        "both children to be gone",
        () => !alive(a as number) && !alive(b as number),
      );
      expect(markedProcesses(t.marker)).toEqual([]);
    },
    90_000,
  );
  it.skipIf(process.platform !== "linux")(
    "on timeout, kills the whole tree and says so, and leaves no timer behind",
    async () => {
      const t = fresh("hang");
      // Only setTimeout is faked, so the timeout fires when the test says, after the children
      // exist, however slowly a loaded machine starts them (a real 5 s deadline raced it).
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const done = run(
          {
            cmd: process.execPath,
            args: ["-e", tree(t.pids, true)],
            cwd: dir,
            env: t.env,
          },
          5000,
        );
        await until("the children's pids", () => pidsOf(t.pids) !== null);
        await vi.advanceTimersByTimeAsync(5000);
        const r = await done;
        expect(r.timedOut).toBe(true);
        expect(r.code).toBeNull();
        // The delayed SIGKILL is not left pending: it names the marker, which a later run
        // of the same folder would share.
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
      const [a, b] = pidsOf(t.pids) as number[];
      await until(
        "both children to be gone",
        () => !alive(a as number) && !alive(b as number),
      );
      expect(markedProcesses(t.marker)).toEqual([]);
    },
    90_000,
  );
  it.skipIf(process.platform !== "linux")(
    "on timeout, says whether a watched process (a bardo command) was still running",
    async () => {
      const hung = async (watch: RegExp, word: string) => {
        const t = fresh("watch");
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        try {
          const done = run(
            {
              cmd: process.execPath,
              args: ["-e", `/* ${word} */${tree(t.pids, true)}`],
              cwd: dir,
              env: t.env,
            },
            5000,
            undefined,
            watch,
          );
          await until("the children's pids", () => pidsOf(t.pids) !== null);
          await vi.advanceTimersByTimeAsync(5000);
          return await done;
        } finally {
          vi.useRealTimers();
        }
      };
      const busy = await hung(/watched-word-\d+/, "watched-word-7");
      expect(busy.timedOut).toBe(true);
      expect(busy.watched).toMatch(/watched-word-7/);
      const idle = await hung(/never-in-a-command-line/, "other-word");
      expect(idle.timedOut).toBe(true);
      expect(idle.watched).toBeNull();
    },
    90_000,
  );
  it("a run that does not time out reports nothing watched", async () => {
    const r = await run(
      {
        cmd: process.execPath,
        args: ["-e", "0"],
        cwd: dir,
        env: fresh("w").env,
      },
      10_000,
      undefined,
      /./,
    );
    expect(r.watched).toBeNull();
  });
  it("captures stdout, stderr and the exit code, with stdin closed", async () => {
    const r = await run(
      {
        cmd: process.execPath,
        args: [
          "-e",
          "process.stdout.write('out');process.stderr.write('err');process.stdin.on('data',()=>{});process.stdin.on('end',()=>process.exit(3))",
        ],
        cwd: dir,
        env: fresh("io").env,
      },
      10_000,
    );
    expect(r).toMatchObject({
      code: 3,
      stdout: "out",
      stderr: "err",
      timedOut: false,
    });
  });
  it("reports a command that cannot start", async () => {
    const r = await run(
      {
        cmd: join(dir, "no-such-agent"),
        args: [],
        cwd: dir,
        env: fresh("x").env,
      },
      10_000,
    );
    expect(r.code).toBeNull();
    expect(r.stderr).toMatch(/ENOENT/);
  });
});
