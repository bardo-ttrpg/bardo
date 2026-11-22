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
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { MARKER, run } from "../src/proc.ts";
import { emptyFile, REPO } from "../src/run.ts";
import {
  agentHiddenPaths,
  findBwrap,
  type Hidden,
  hiddenPaths,
  REAL_AGENTS,
  type Sealed,
  sandboxed,
  sealedPaths,
  stateDirs,
} from "../src/sandbox.ts";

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
  it("antigravity: its CLI folder, its config and cache; grok: ~/.grok", () => {
    expect(stateDirs("antigravity", env)).toEqual([
      `${HOME}/.gemini/antigravity-cli`,
      `${HOME}/.gemini/config`,
      `${HOME}/.config/antigravity`,
      `${HOME}/.cache/antigravity`,
    ]);
    expect(
      stateDirs("antigravity", {
        ...env,
        XDG_CONFIG_HOME: "/config",
        XDG_CACHE_HOME: "/cache",
      }),
    ).toEqual([
      `${HOME}/.gemini/antigravity-cli`,
      `${HOME}/.gemini/config`,
      "/config/antigravity",
      "/cache/antigravity",
    ]);
    expect(stateDirs("grok", env)).toEqual([`${HOME}/.grok`]);
    // The global settings file, which could approve commands, is not in a writable bind of its
    // own, but it is inside the CLI folder: the run's settings deny the agent's file tools on it
    // (see drivers.ts antigravitySettings).
  });
  it("refuses an environment without an absolute HOME", () => {
    expect(() => stateDirs("codex", { PATH: "/usr/bin" })).toThrow(/HOME/);
    expect(() => stateDirs("codex", { HOME: "relative" })).toThrow(/HOME/);
  });
});

describe("hiddenPaths (re-review F1)", () => {
  const PRIV = "/home/user/projects/bardo-cli/private";
  const present: Record<string, "dir" | "file"> = {
    "/run/user/1000": "dir",
    "/run/dbus": "dir",
    "/run/docker.sock": "file",
    "/run/WSL": "dir",
    [`${HOME}/.ssh`]: "dir",
    [`${HOME}/.config/gh`]: "dir",
    [`${HOME}/.netrc`]: "file",
    [`${HOME}/bardo-evaluation`]: "dir",
    [PRIV]: "dir",
  };
  // /var/run is a link to /run here
  const inspect = (p: string) => {
    const real = p.replace(/^\/var\/run\//, "/run/");
    const kind = present[real];
    return kind ? { real, kind } : null;
  };
  it("hides the host's control sockets and private files that exist, each real path once", () => {
    expect(
      hiddenPaths({ home: HOME, uid: 1000, privateDirs: [PRIV], inspect }),
    ).toEqual([
      { path: "/run/user/1000", kind: "dir" },
      { path: "/run/dbus", kind: "dir" },
      { path: "/run/docker.sock", kind: "file" },
      { path: "/run/WSL", kind: "dir" },
      { path: `${HOME}/.ssh`, kind: "dir" },
      { path: `${HOME}/.config/gh`, kind: "dir" },
      { path: `${HOME}/.netrc`, kind: "file" },
      { path: `${HOME}/bardo-evaluation`, kind: "dir" },
      { path: PRIV, kind: "dir" },
    ]);
  });
  it("names every path the decision lists", () => {
    const asked: string[] = [];
    hiddenPaths({
      home: HOME,
      uid: 1000,
      privateDirs: [PRIV],
      inspect: (p) => {
        asked.push(p);
        return null;
      },
    });
    for (const p of [
      "/run/user/1000",
      "/run/dbus",
      "/var/run/dbus",
      "/run/docker.sock",
      "/var/run/docker.sock",
      "/run/containerd",
      ...[
        ".ssh",
        ".gnupg",
        ".aws",
        ".config/gh",
        ".config/gcloud",
        ".kube",
        ".docker",
        ".netrc",
        "bardo-evaluation",
      ].map((f) => `${HOME}/${f}`),
      PRIV,
    ])
      expect(asked).toContain(p);
  });
  it("never hides the agents' own login folders", () => {
    const asked: string[] = [];
    hiddenPaths({
      home: HOME,
      uid: 1000,
      privateDirs: [],
      inspect: (p) => {
        asked.push(p);
        return { real: p, kind: "dir" };
      },
    });
    for (const agent of REAL_AGENTS)
      for (const d of stateDirs(agent, env))
        expect(
          asked.some((h) => d === h || d.startsWith(`${h}/`)),
          d,
        ).toBe(false);
  });
});

describe("agentHiddenPaths", () => {
  const inside = (p: string, dirs: readonly string[]) =>
    dirs.some((d) => p === d || p.startsWith(`${d}/`));
  it("every agent: every other agent's logins, sessions and configs are hidden, its own are bound (review m5-new-agents F3)", () => {
    for (const agent of REAL_AGENTS) {
      const hidden = agentHiddenPaths(agent, env);
      const own = stateDirs(agent, env);
      for (const other of REAL_AGENTS.filter((a) => a !== agent))
        for (const d of stateDirs(other, env))
          expect(hidden, `${agent} must not see ${other}'s ${d}`).toContain(d);
      for (const d of own) {
        expect(inside(d, hidden), `${agent} keeps its own ${d}`).toBe(false);
        expect(
          hidden.some((h) => h.startsWith(`${d}/`)),
          `${agent} keeps all of ${d}`,
        ).toBe(false);
      }
    }
  });
  it("the logins themselves: no agent can read another's credential file", () => {
    const creds: Record<string, string> = {
      claude: `${HOME}/.claude/.credentials.json`,
      codex: `${HOME}/.codex/auth.json`,
      opencode: `${HOME}/.local/share/opencode/auth.json`,
      antigravity: `${HOME}/.gemini/antigravity-cli/antigravity-oauth-token`,
      grok: `${HOME}/.grok/auth.json`,
    };
    for (const agent of REAL_AGENTS) {
      const hidden = agentHiddenPaths(agent, env);
      for (const [owner, file] of Object.entries(creds))
        expect(inside(file, hidden), `${agent} reading ${owner}'s login`).toBe(
          owner !== agent,
        );
    }
  });
  it("follows the XDG folders, as stateDirs does", () => {
    const xdg = { ...env, XDG_DATA_HOME: "/data", XDG_CONFIG_HOME: "/conf" };
    expect(agentHiddenPaths("claude", xdg)).toEqual(
      expect.arrayContaining([
        "/data/opencode",
        "/conf/opencode",
        "/conf/antigravity",
      ]),
    );
  });
  it("grok: also ~/.cursor and ~/.agents, whose skills, rules, hooks and MCP servers it would load", () => {
    const h = agentHiddenPaths("grok", env);
    for (const p of [".claude", ".claude.json", ".cursor", ".agents", ".codex"])
      expect(h).toContain(`${HOME}/${p}`);
  });
  it("antigravity: also the global instruction files and the shared skill folder", () => {
    const h = agentHiddenPaths("antigravity", env);
    for (const p of [
      ".gemini/AGENTS.md",
      ".gemini/GEMINI.md",
      ".agents",
      ".claude",
      ".claude.json",
    ])
      expect(h).toContain(`${HOME}/${p}`);
  });
  it("hiddenPaths hides them all", () => {
    for (const agent of REAL_AGENTS) {
      const extra = agentHiddenPaths(agent, env);
      const hidden = hiddenPaths({
        home: HOME,
        uid: 1000,
        privateDirs: [],
        agentPaths: extra,
        inspect: (p) => ({ real: p, kind: "dir" }),
      }).map((h) => h.path);
      for (const h of extra) expect(hidden).toContain(h);
    }
  });
});

describe("sealedPaths (review m5-new-agents F1, F2)", () => {
  const campaign = `${RUN}/campaign`;
  it("opencode: its permission file read-only and its plugin folder sealed (it could approve itself)", () => {
    const s = sealedPaths("opencode", campaign, env);
    expect(s).toContainEqual({
      path: `${campaign}/opencode.json`,
      as: "read-only",
    });
    for (const f of ["opencode.jsonc", ".opencode.json"])
      expect(s).toContainEqual({ path: `${campaign}/${f}`, as: "empty-file" });
    // OpenCode writes .opencode/.gitignore at start: the folder is a fresh scratch folder each
    // turn, so what the agent plants there is gone before the next turn loads plugins.
    expect(s).toContainEqual({
      path: `${campaign}/.opencode`,
      as: "scratch-dir",
    });
    expect(s).not.toContainEqual({
      path: `${campaign}/.opencode`,
      as: "empty-dir",
    });
  });
  it("sandboxed mounts a scratch folder as a fresh writable tmpfs, not read-only", () => {
    const a = sandboxed(inv, {
      bwrap: "/usr/bin/bwrap",
      runDir: RUN,
      writable: [],
      hide: [],
      sealed: [{ path: `${campaign}/.opencode`, as: "scratch-dir" }],
    }).args;
    const i = a.indexOf(`${campaign}/.opencode`);
    expect(a[i - 1]).toBe("--tmpfs");
    expect(a[i + 1]).not.toBe("--remount-ro");
  });
  for (const agent of [
    "claude",
    "codex",
    "opencode",
    "antigravity",
    "grok",
  ] as const)
    it(`${agent}: every campaign config path empty and read-only, .git read-only`, () => {
      const s = sealedPaths(agent, campaign, env);
      for (const d of [
        ".agents",
        ".agent",
        "_agents",
        "_agent",
        ".claude",
        ".codex",
        ".cursor",
        ".gemini",
        ".grok",
        ...(agent === "opencode" ? [] : [".opencode"]),
      ])
        expect(s).toContainEqual({ path: `${campaign}/${d}`, as: "empty-dir" });
      for (const f of [".mcp.json", ".lsp.json", ".envrc"])
        expect(s).toContainEqual({
          path: `${campaign}/${f}`,
          as: "empty-file",
        });
      expect(s).toContainEqual({ path: `${campaign}/.git`, as: "read-only" });
    });
  it("grok: its folder trust store reads as empty, so no folder is trusted whatever the owner trusted", () => {
    expect(sealedPaths("grok", campaign, env)).toContainEqual({
      path: `${HOME}/.grok/trusted_folders.toml`,
      as: "empty-file",
    });
    expect(
      sealedPaths("antigravity", campaign, env).every(
        (x) => x.path === campaign || x.path.startsWith(`${campaign}/`),
      ),
    ).toBe(true);
  });
  it("sandboxed mounts them after the writable binds, so they hold inside the run folder and the agent's state", () => {
    const sealed = sealedPaths("grok", campaign, env);
    const a = sandboxed(inv, {
      bwrap: "/usr/bin/bwrap",
      runDir: RUN,
      writable: stateDirs("grok", env),
      hide: [],
      sealed,
      emptyFile: "/tmp/bardo-playtest-1/empty",
    }).args;
    const lastBind = a.lastIndexOf("--bind-try");
    const tail = a.slice(lastBind + 3, a.indexOf("--unshare-pid"));
    expect(tail).toEqual(
      sealed.flatMap((x) =>
        x.as === "pinned"
          ? ["--bind", x.path, x.path]
          : x.as === "empty-dir"
            ? ["--tmpfs", x.path, "--remount-ro", x.path]
            : x.as === "empty-file"
              ? ["--ro-bind", "/tmp/bardo-playtest-1/empty", x.path]
              : ["--ro-bind-try", x.path, x.path],
      ),
    );
    // an empty file the agent could write would not seal anything
    for (const emptyFile of [undefined, `${RUN}/empty`, "empty"])
      expect(() =>
        sandboxed(inv, {
          bwrap: "/usr/bin/bwrap",
          runDir: RUN,
          writable: [],
          hide: [],
          sealed,
          ...(emptyFile ? { emptyFile } : {}),
        }),
      ).toThrow(/emptyFile/);
  });
});

describe("sandboxed", () => {
  const hide: Hidden[] = [
    { path: "/run/user/1000", kind: "dir" },
    { path: "/run/docker.sock", kind: "file" },
    { path: "/home/user/projects/bardo-cli/private", kind: "dir" },
  ];
  for (const agent of REAL_AGENTS)
    it(`${agent}: the filesystem read-only, a private /tmp, sockets and private files hidden, the run folder and the agent's own state writable, its own pid namespace`, () => {
      const s = sandboxed(inv, {
        bwrap: "/usr/bin/bwrap",
        runDir: RUN,
        writable: stateDirs(agent, env),
        hide,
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
        "--tmpfs",
        "/run/user/1000",
        "--ro-bind",
        "/dev/null",
        "/run/docker.sock",
        "--tmpfs",
        "/home/user/projects/bardo-cli/private",
        // bound back after the tmpfs that hides private/, which holds it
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
        sandboxed(inv, {
          bwrap: "/usr/bin/bwrap",
          runDir,
          writable: [],
          hide: [],
        }),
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

// Hosted CI runners restrict unprivileged user namespaces, which bubblewrap needs.
describe.skipIf(!bwrap.ok || process.env.CI !== undefined)(
  "a real bubblewrap run",
  () => {
    const path = bwrap.ok ? bwrap.path : "";
    const runDir = join(root, "run");
    const outside = join(root, "outside");
    mkdirSync(runDir);
    mkdirSync(outside);
    const box = (
      code: string,
      tag: string,
      more: {
        hide?: Hidden[];
        sealed?: Sealed[];
        runDir?: string;
        env?: Record<string, string>;
      } = {},
    ) =>
      sandboxed(
        {
          cmd: process.execPath,
          args: ["-e", code],
          cwd: more.runDir ?? runDir,
          env: {
            PATH: process.env.PATH ?? "/usr/bin:/bin",
            HOME: process.env.HOME ?? "/",
            [MARKER]: join(root, tag),
            ...more.env,
          },
        },
        {
          bwrap: path,
          runDir: more.runDir ?? runDir,
          writable: [],
          hide: more.hide ?? [],
          sealed: more.sealed ?? [],
          emptyFile: emptyFile(),
        },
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

    // -- hidden sockets and private files (re-review F1) --
    const uid = process.getuid?.() ?? -1;
    const home = process.env.HOME ?? "/";
    // A private/ outside /tmp (the sandbox's /tmp is its own anyway), holding the run folder.
    const priv = join(REPO, `.bardo-sandbox-private-${process.pid}`);
    const privRun = join(priv, "runs/run");
    const hostHide = () => hiddenPaths({ home, uid, privateDirs: [priv] });
    afterAll(() => rmSync(priv, { recursive: true, force: true }));

    it("hides the user's session bus: it is gone, or cannot be connected to", async () => {
      const bus = `/run/user/${uid}/bus`;
      const code = `
const net = require("node:net");
const fs = require("node:fs");
const exists = fs.existsSync(${JSON.stringify(bus)});
const s = net.connect(${JSON.stringify(bus)});
s.on("connect", () => { process.stdout.write(JSON.stringify({ exists, connected: true })); s.destroy(); });
s.on("error", (e) => process.stdout.write(JSON.stringify({ exists, connected: false, code: e.code })));`;
      const r = await run(box(code, "bus", { hide: hostHide() }), 20_000);
      expect(r.code).toBe(0);
      expect(JSON.parse(r.stdout)).toMatchObject({
        exists: false,
        connected: false,
      });
    }, 30_000);

    it.skipIf(
      !existsSync("/usr/bin/systemd-run") ||
        !existsSync(`/run/user/${uid}/bus`),
    )(
      "systemd-run --user cannot start a host service from inside",
      async () => {
        mkdirSync(privRun, { recursive: true });
        const escaped = join(priv, "escaped");
        const code = `
const { spawnSync } = require("node:child_process");
const r = spawnSync("/usr/bin/systemd-run", ["--user", "--wait", "--collect", "--quiet", "/usr/bin/touch", ${JSON.stringify(escaped)}], { encoding: "utf8", timeout: 15000 });
process.stdout.write(JSON.stringify({ status: r.status, stderr: r.stderr }));`;
        const r = await run(
          box(code, "systemd", {
            hide: hostHide(),
            runDir: privRun,
            // as if the agent had set them back itself
            env: {
              XDG_RUNTIME_DIR: `/run/user/${uid}`,
              DBUS_SESSION_BUS_ADDRESS: `unix:path=/run/user/${uid}/bus`,
            },
          }),
          25_000,
        );
        expect(r.code).toBe(0);
        expect(JSON.parse(r.stdout).status).not.toBe(0);
        expect(existsSync(escaped)).toBe(false);
      },
      40_000,
    );

    it.skipIf(!existsSync(join(home, ".ssh")))(
      "~/.ssh reads as empty",
      async () => {
        const code = `process.stdout.write(JSON.stringify(require("node:fs").readdirSync(${JSON.stringify(join(home, ".ssh"))})));`;
        const r = await run(box(code, "ssh", { hide: hostHide() }), 20_000);
        expect(r.code).toBe(0);
        expect(JSON.parse(r.stdout)).toEqual([]);
      },
      30_000,
    );

    it("hides private/, yet the run folder inside it stays writable", async () => {
      mkdirSync(privRun, { recursive: true });
      const secret = join(priv, "secret.txt");
      const sibling = join(priv, "runs/other-run");
      mkdirSync(sibling, { recursive: true });
      writeFileSync(secret, "private");
      const code = `
const fs = require("node:fs");
const out = {};
try { out.secret = fs.readFileSync(${JSON.stringify(secret)}, "utf8"); } catch (e) { out.secret = e.code; }
out.runs = fs.readdirSync(${JSON.stringify(join(priv, "runs"))});
try { fs.writeFileSync(${JSON.stringify(join(privRun, "made.txt"))}, "x"); out.write = "written"; } catch (e) { out.write = e.code; }
process.stdout.write(JSON.stringify(out));`;
      const r = await run(
        box(code, "private", { hide: hostHide(), runDir: privRun }),
        20_000,
      );
      expect(r.code).toBe(0);
      expect(JSON.parse(r.stdout)).toEqual({
        secret: "ENOENT",
        runs: ["run"],
        write: "written",
      });
      expect(readFileSync(join(privRun, "made.txt"), "utf8")).toBe("x");
    }, 30_000);

    it("a sealed campaign: a planted config reads as empty, none can be written, .git is read-only", async () => {
      const camp = join(runDir, "sealed-campaign");
      mkdirSync(join(camp, ".agents"), { recursive: true });
      mkdirSync(join(camp, ".git"), { recursive: true });
      writeFileSync(join(camp, ".agents/hooks.json"), "{}");
      writeFileSync(join(camp, ".mcp.json"), '{"mcpServers":{}}');
      writeFileSync(join(camp, ".git/config"), "[core]");
      const code = `
const fs = require("node:fs");
const p = (f) => ${JSON.stringify(camp)} + "/" + f;
const out = {};
out.agents = fs.readdirSync(p(".agents"));
out.mcp = fs.readFileSync(p(".mcp.json"), "utf8");
out.git = fs.readFileSync(p(".git/config"), "utf8");
for (const f of [".agents/hooks.json", ".grok/config.toml", ".mcp.json", ".envrc", ".git/config", "notes.md"]) {
  try { fs.writeFileSync(p(f), "x"); out[f] = "written"; } catch (e) { out[f] = e.code; }
}
try { fs.rmSync(p(".agents"), { recursive: true }); out.rm = "removed"; } catch (e) { out.rm = e.code; }
process.stdout.write(JSON.stringify(out));`;
      const r = await run(
        box(code, "sealed", {
          sealed: sealedPaths("antigravity", camp, process.env),
        }),
        20_000,
      );
      expect(r.code, r.stderr).toBe(0);
      const out = JSON.parse(r.stdout);
      expect(out).toMatchObject({
        agents: [],
        mcp: "",
        git: "[core]",
        "notes.md": "written",
      });
      for (const f of [
        ".agents/hooks.json",
        ".grok/config.toml",
        ".mcp.json",
        ".envrc",
        ".git/config",
      ])
        expect(out[f], f).not.toBe("written");
      expect(out.rm).not.toBe("removed");
      // the host's files are untouched
      expect(readFileSync(join(camp, ".agents/hooks.json"), "utf8")).toBe("{}");
      expect(readFileSync(join(camp, ".git/config"), "utf8")).toBe("[core]");
    }, 30_000);

    it("a socket file hidden behind /dev/null cannot be connected to", async () => {
      mkdirSync(priv, { recursive: true });
      const sock = join(priv, "control.sock");
      const server = createServer((c) => c.end("hello"));
      await new Promise<void>((ok) => server.listen(sock, ok));
      try {
        const code = `
const s = require("node:net").connect(${JSON.stringify(sock)});
s.on("data", (d) => { process.stdout.write("connected:" + d); s.destroy(); });
s.on("error", (e) => process.stdout.write("error:" + e.code));`;
        // without hiding it connects: the probe is real
        const open = await run(box(code, "sock-open"), 20_000);
        expect(open.stdout).toBe("connected:hello");
        const hidden = await run(
          box(code, "sock-hidden", { hide: [{ path: sock, kind: "file" }] }),
          20_000,
        );
        expect(hidden.stdout).toMatch(/^error:/);
      } finally {
        await new Promise((ok) => server.close(ok));
      }
    }, 30_000);
  },
);

describe("re-review m5-new-agents F1, F4, F5", () => {
  const campaign = `${RUN}/campaign`;
  it("every agent: the campaign folder is pinned first, so it cannot be renamed or replaced", () => {
    for (const a of [
      "claude",
      "codex",
      "opencode",
      "antigravity",
      "grok",
    ] as const) {
      const s = sealedPaths(a, campaign, env);
      expect(s[0]).toEqual({ path: campaign, as: "pinned" });
    }
    const args = sandboxed(inv, {
      bwrap: "/usr/bin/bwrap",
      runDir: RUN,
      writable: [],
      hide: [],
      sealed: [{ path: campaign, as: "pinned" }],
    }).args;
    const i = args.indexOf("--bind", args.indexOf(RUN) + 1);
    expect(args.slice(i, i + 3)).toEqual(["--bind", campaign, campaign]);
  });
  it("grok: its own config file read-only and its hooks folder sealed (a second layer under Write(./**))", () => {
    const s = sealedPaths("grok", campaign, env);
    expect(s).toContainEqual({
      path: `${HOME}/.grok/config.toml`,
      as: "read-only",
    });
    expect(s).toContainEqual({ path: `${HOME}/.grok/hooks`, as: "empty-dir" });
  });
});
