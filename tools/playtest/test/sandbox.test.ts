// The bubblewrap sandbox every real agent runs in (review m4 F1, F2, F4): the command line for
// each agent (built, not run), the platform guard, and, where bwrap is installed, a real run:
// a write outside the run folder fails, and a detached child that dropped the run's marker
// still dies with the run.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { MARKER, run } from "../src/proc.ts";
import { REPO } from "../src/run.ts";
import { findBwrap, sandboxed, stateDirs } from "../src/sandbox.ts";

const HOME = "/home/user";
const RUN = "/home/user/projects/bardo-cli/private/runs/x-core-10-1";
const env = { PATH: `${RUN}/bin:/usr/bin`, HOME, [MARKER]: RUN };
const inv = {
  cmd: "claude",
  args: ["-p", "hello"],
  cwd: `${RUN}/campaign`,
  env,
};

describe("stateDirs", () => {
  it("names each agent's own login and session folders, and nothing else", () => {
    expect(stateDirs("claude", env)).toEqual([
      `${HOME}/.claude`,
      `${HOME}/.claude.json`,
      `${HOME}/.cache/claude`,
      `${HOME}/.local/state/claude`,
    ]);
    expect(stateDirs("codex", env)).toEqual([`${HOME}/.codex`]);
    expect(stateDirs("opencode", env)).toEqual([
      `${HOME}/.local/share/opencode`,
      `${HOME}/.cache/opencode`,
      `${HOME}/.config/opencode`,
      `${HOME}/.local/state/opencode`,
    ]);
    // OpenCode follows the XDG base folders
    expect(
      stateDirs("opencode", {
        ...env,
        XDG_DATA_HOME: "/data",
        XDG_CACHE_HOME: "/cache",
        XDG_CONFIG_HOME: "/config",
        XDG_STATE_HOME: "/state",
      }),
    ).toEqual([
      "/data/opencode",
      "/cache/opencode",
      "/config/opencode",
      "/state/opencode",
    ]);
  });
  it("refuses an environment without an absolute HOME", () => {
    expect(() => stateDirs("codex", { PATH: "/usr/bin" })).toThrow(/HOME/);
    expect(() => stateDirs("codex", { HOME: "relative" })).toThrow(/HOME/);
  });
});

describe("sandboxed", () => {
  for (const agent of ["claude", "codex", "opencode"] as const)
    it(`${agent}: the filesystem read-only, a private /tmp, the run folder and the agent's own state writable, its own pid namespace`, () => {
      const s = sandboxed(inv, {
        bwrap: "/usr/bin/bwrap",
        runDir: RUN,
        writable: stateDirs(agent, env),
      });
      expect(s.cmd).toBe("/usr/bin/bwrap");
      expect(s.cwd).toBe(inv.cwd);
      expect(s.args).toEqual([
        "--ro-bind",
        "/",
        "/",
        "--dev",
        "/dev",
        "--proc",
        "/proc",
        "--tmpfs",
        "/tmp",
        "--bind",
        RUN,
        RUN,
        ...stateDirs(agent, env).flatMap((d) => ["--bind-try", d, d]),
        "--unshare-pid",
        "--die-with-parent",
        "--chdir",
        inv.cwd,
        "--",
        "claude",
        "-p",
        "hello",
      ]);
      // no network namespace: the agents need their model APIs
      expect(s.args).not.toContain("--unshare-net");
      expect(s.args).not.toContain("--unshare-all");
      // the only writable binds: the run folder and the agent's state
      const writable = s.args.flatMap((a, i) =>
        a === "--bind" || a === "--bind-try" ? [s.args[i + 1]] : [],
      );
      expect(writable).toEqual([RUN, ...stateDirs(agent, env)]);
      // /tmp in the sandbox is its own
      expect(s.env.TMPDIR).toBe("/tmp");
      expect(s.env[MARKER]).toBe(RUN);
    });
  it("refuses a relative or root run folder", () => {
    for (const runDir of ["runs/x", "/"])
      expect(() =>
        sandboxed(inv, { bwrap: "/usr/bin/bwrap", runDir, writable: [] }),
      ).toThrow(/run folder/);
  });
});

describe("findBwrap", () => {
  it("finds bwrap on PATH on Linux", () => {
    expect(
      findBwrap(
        { PATH: "/opt/x:/usr/bin" },
        "linux",
        (p) => p === "/usr/bin/bwrap",
      ),
    ).toEqual({ ok: true, path: "/usr/bin/bwrap" });
  });
  it("refuses with a clear message without bwrap, or off Linux", () => {
    const none = findBwrap({ PATH: "/usr/bin" }, "linux", () => false);
    expect(none.ok).toBe(false);
    expect(!none.ok && none.error).toMatch(/bubblewrap.*--agent scripted/s);
    const mac = findBwrap({ PATH: "/usr/bin" }, "darwin", () => true);
    expect(!mac.ok && mac.error).toMatch(/Linux/);
  });
});

// -- a real sandbox ----------------------------------------------------------------------

const bwrap = findBwrap(process.env, process.platform, existsSync);
const root = mkdtempSync(join(tmpdir(), "bardo-sandbox-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** Host pids whose command line holds `token`. */
const withToken = (token: string) =>
  readdirSync("/proc")
    .filter((n) => /^\d+$/.test(n))
    .filter((n) => {
      try {
        return readFileSync(`/proc/${n}/cmdline`, "latin1").includes(token);
      } catch {
        return false;
      }
    });

describe.skipIf(!bwrap.ok)("a real bubblewrap run", () => {
  const path = bwrap.ok ? bwrap.path : "";
  const runDir = join(root, "run");
  const outside = join(root, "outside");
  mkdirSync(runDir);
  mkdirSync(outside);
  const box = (code: string, tag: string) =>
    sandboxed(
      {
        cmd: process.execPath,
        args: ["-e", code],
        cwd: runDir,
        env: {
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          HOME: process.env.HOME ?? "/",
          [MARKER]: join(root, tag),
        },
      },
      { bwrap: path, runDir, writable: [] },
    );

  it("writes inside the run folder; a write anywhere else fails or stays in the sandbox", async () => {
    const probe = join(REPO, `.bardo-sandbox-probe-${process.pid}`);
    try {
      const code = `
const fs = require("node:fs");
const out = {};
for (const [k, p] of Object.entries(${JSON.stringify({
        run: join(runDir, "inside.txt"),
        repo: probe,
        outside: join(outside, "escaped.txt"),
        tmp: "/tmp/escaped.txt",
      })})) {
  try { fs.writeFileSync(p, "x"); out[k] = "written"; } catch (e) { out[k] = e.code; }
}
process.stdout.write(JSON.stringify(out));`;
      const r = await run(box(code, "write"), 20_000);
      expect(r.code).toBe(0);
      const out = JSON.parse(r.stdout);
      expect(out.run).toBe("written");
      expect(out.repo).toBe("EROFS");
      expect(out.outside).not.toBe("written"); // the host's /tmp is not the sandbox's
      expect(out.tmp).toBe("written"); // the sandbox's own /tmp
      expect(existsSync(join(runDir, "inside.txt"))).toBe(true);
      expect(existsSync(probe)).toBe(false);
      expect(existsSync(join(outside, "escaped.txt"))).toBe(false);
      expect(existsSync("/tmp/escaped.txt")).toBe(false);
    } finally {
      rmSync(probe, { force: true });
    }
  }, 30_000);

  it("on timeout, a detached child with an empty environment dies too; nothing is left", async () => {
    const token = `bardo-sandbox-orphan-${process.pid}-${Date.now()}`;
    const started = join(runDir, "orphan-started");
    const code = `
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const c = spawn(process.execPath, ["-e", "setTimeout(() => {}, 120000) // ${token}"], {
  stdio: "ignore", detached: true, env: {},
});
c.unref();
fs.writeFileSync(${JSON.stringify(started)}, String(c.pid));
setTimeout(() => {}, 120000);`;
    const r = await run(box(code, "orphan"), 3000);
    expect(r.timedOut).toBe(true);
    expect(existsSync(started)).toBe(true); // the orphan did start
    // pid namespace teardown is asynchronous: give the kernel a moment
    for (let i = 0; i < 20 && withToken(token).length > 0; i++)
      execFileSync("sleep", ["0.1"]);
    expect(withToken(token)).toEqual([]);
  }, 30_000);
});
