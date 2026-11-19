// The process runner leaves nothing behind: a descendant in the group, one that left the group
// (setsid), and a whole tree on timeout are all killed.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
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
const env = (tag: string) => ({
  ...(process.env as Record<string, string>),
  [MARKER]: join(dir, tag),
});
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
      const pids = join(dir, "exit.json");
      const r = await run(
        {
          cmd: process.execPath,
          args: ["-e", tree(pids, false)],
          cwd: dir,
          env: env("exit"),
        },
        20_000,
      );
      expect(r.code).toBe(0);
      expect(r.timedOut).toBe(false);
      const [a, b] = JSON.parse(readFileSync(pids, "utf8")) as number[];
      expect(alive(a as number)).toBe(false);
      expect(alive(b as number)).toBe(false);
      expect(markedProcesses(join(dir, "exit"))).toEqual([]);
    },
    30_000,
  );
  it.skipIf(process.platform !== "linux")(
    "on timeout, kills the whole tree and says so",
    async () => {
      const pids = join(dir, "hang.json");
      const r = await run(
        {
          cmd: process.execPath,
          args: ["-e", tree(pids, true)],
          cwd: dir,
          env: env("hang"),
        },
        5000,
      );
      expect(r.timedOut).toBe(true);
      expect(r.code).toBeNull();
      const [a, b] = JSON.parse(readFileSync(pids, "utf8")) as number[];
      expect(alive(a as number)).toBe(false);
      expect(alive(b as number)).toBe(false);
      expect(markedProcesses(join(dir, "hang"))).toEqual([]);
    },
    30_000,
  );
  it("captures stdout, stderr and the exit code, with stdin closed", async () => {
    const r = await run(
      {
        cmd: process.execPath,
        args: [
          "-e",
          "process.stdout.write('out');process.stderr.write('err');process.stdin.on('data',()=>{});process.stdin.on('end',()=>process.exit(3))",
        ],
        cwd: dir,
        env: env("io"),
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
      { cmd: join(dir, "no-such-agent"), args: [], cwd: dir, env: env("x") },
      10_000,
    );
    expect(r.code).toBeNull();
    expect(r.stderr).toMatch(/ENOENT/);
  });
});
