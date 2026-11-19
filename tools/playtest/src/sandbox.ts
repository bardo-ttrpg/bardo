// The sandbox every real agent runs in (review m4 F1, F2, F4): bubblewrap, Linux only. The
// whole filesystem is read-only; the run folder and the agent's own login and session folders
// are the only writable binds; /tmp is a private tmpfs; the agent gets its own pid namespace,
// so killing bwrap ends every process it started, detached or not. The network stays on: the
// agents need their model APIs. The scripted player runs no agent and needs no sandbox.
import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { Agent } from "./args.ts";
import type { Invocation } from "./proc.ts";

export type RealAgent = Exclude<Agent, "scripted">;

type Env = Readonly<Record<string, string | undefined>>;

/**
 * The folders (and files) each agent writes for its login and sessions, which the sandbox
 * binds writable. Nothing else outside the run folder is.
 */
export function stateDirs(agent: RealAgent, env: Env): string[] {
  const home = env.HOME;
  if (!home || !isAbsolute(home))
    throw new Error("The agent's environment needs an absolute HOME.");
  const xdg = (k: string, fallback: string) => {
    const v = env[k];
    return v && isAbsolute(v) ? v : join(home, fallback);
  };
  switch (agent) {
    case "claude":
      return [
        join(home, ".claude"),
        join(home, ".claude.json"),
        join(home, ".cache/claude"),
        join(home, ".local/state/claude"),
      ];
    case "codex":
      return [join(home, ".codex")];
    case "opencode":
      return [
        join(xdg("XDG_DATA_HOME", ".local/share"), "opencode"),
        join(xdg("XDG_CACHE_HOME", ".cache"), "opencode"),
        join(xdg("XDG_CONFIG_HOME", ".config"), "opencode"),
        join(xdg("XDG_STATE_HOME", ".local/state"), "opencode"),
      ];
  }
}

/** `inv` run inside bubblewrap. */
export function sandboxed(
  inv: Invocation,
  opts: {
    readonly bwrap: string;
    /** Writable: the run folder (the campaign, the shim, the outputs). */
    readonly runDir: string;
    /** Also writable, when they exist: the agent's own state (see stateDirs). */
    readonly writable: readonly string[];
  },
): Invocation {
  if (!isAbsolute(opts.runDir) || opts.runDir === "/")
    throw new Error(`Bad run folder for the sandbox: ${opts.runDir}`);
  return {
    cmd: opts.bwrap,
    args: [
      "--ro-bind",
      "/",
      "/",
      "--dev",
      "/dev",
      "--proc",
      "/proc",
      "--tmpfs",
      "/tmp",
      // After the tmpfs, so a run folder under /tmp (the harness's own tests) stays visible.
      "--bind",
      opts.runDir,
      opts.runDir,
      ...opts.writable.flatMap((d) => ["--bind-try", d, d]),
      "--unshare-pid",
      "--die-with-parent",
      "--chdir",
      inv.cwd,
      "--",
      inv.cmd,
      ...inv.args,
    ],
    cwd: inv.cwd,
    env: { ...inv.env, TMPDIR: "/tmp" },
  };
}

export type BwrapLookup =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly error: string };

/** bwrap on PATH, on Linux; otherwise why a real-agent run cannot start. */
export function findBwrap(
  env: Env,
  platform: string = process.platform,
  exists: (path: string) => boolean = existsSync,
): BwrapLookup {
  if (platform !== "linux")
    return {
      ok: false,
      error: `Real agents run only inside bubblewrap, which needs Linux (this is ${platform}). Use --agent scripted here.`,
    };
  for (const dir of (env.PATH ?? "").split(":")) {
    if (!dir || !isAbsolute(dir)) continue;
    const p = join(dir, "bwrap");
    if (exists(p)) return { ok: true, path: p };
  }
  return {
    ok: false,
    error:
      "Real agents run only inside bubblewrap (bwrap), which is not on PATH. Install it (for example `apt install bubblewrap`), or use --agent scripted.",
  };
}
