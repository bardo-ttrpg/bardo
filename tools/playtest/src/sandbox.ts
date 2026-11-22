// The sandbox every real agent runs in (review m4 F1, F2, F4): bubblewrap, Linux only. The
// whole filesystem is read-only; the run folder and the agent's own login and session folders
// are the only writable binds; /tmp is a private tmpfs; the agent gets its own pid namespace,
// so killing bwrap ends every process it started, detached or not. The host's control sockets
// (the user's systemd and D-Bus, docker, containerd, WSL interop) and private folders (keys,
// cloud logins, private/) are hidden behind empty tmpfs mounts (re-review F1): a read-only
// socket still connects, and through it a host service would run outside the sandbox. The
// network stays on: the agents need their model APIs. The scripted player runs no agent and
// needs no sandbox.
import { existsSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { type Agent, MATRIX_AGENTS } from "./args.ts";
import type { Invocation } from "./proc.ts";

export type RealAgent = Exclude<Agent, "scripted">;
export const REAL_AGENTS: readonly RealAgent[] = MATRIX_AGENTS;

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
    case "antigravity":
      // The OAuth token is a file here (antigravity-oauth-token), so no keyring (D-Bus) is needed.
      return [
        join(home, ".gemini/antigravity-cli"),
        join(home, ".gemini/config"),
        join(xdg("XDG_CONFIG_HOME", ".config"), "antigravity"),
        join(xdg("XDG_CACHE_HOME", ".cache"), "antigravity"),
      ];
    case "grok":
      return [join(home, ".grok")];
  }
}

/**
 * What else the sandbox hides from one agent: every other agent's state (logins, sessions,
 * configs: no agent reads another's credentials), and files it would load as instructions,
 * skills, hooks, plugins or MCP servers of its own though another tool wrote them (Grok reads
 * ~/.claude, ~/.cursor and ~/.agents; Antigravity its global GEMINI.md and AGENTS.md). Never a
 * path that holds, or lies in, the agent's own state.
 */
export function agentHiddenPaths(agent: RealAgent, env: Env): string[] {
  const own = stateDirs(agent, env);
  const home = env.HOME as string;
  const others = REAL_AGENTS.filter((a) => a !== agent).flatMap((a) =>
    stateDirs(a, env),
  );
  const extra = (() => {
    switch (agent) {
      case "claude":
      case "codex":
      case "opencode":
        return [];
      case "antigravity":
        return [
          join(home, ".gemini/AGENTS.md"),
          join(home, ".gemini/GEMINI.md"),
          join(home, ".agents"),
        ];
      case "grok":
        return [join(home, ".cursor"), join(home, ".agents")];
    }
  })();
  const overlaps = (p: string) =>
    own.some((o) => p === o || p.startsWith(`${o}/`) || o.startsWith(`${p}/`));
  return [...new Set([...others, ...extra])].filter((p) => !overlaps(p));
}

/**
 * A path mounted after the writable binds, so it holds even inside the run folder or the
 * agent's state: an empty read-only folder or file in its place, or the path as it is but
 * read-only.
 */
export interface Sealed {
  readonly path: string;
  /**
   * empty-dir: an empty read-only folder; empty-file: an empty read-only file; read-only: the
   * path as it is, read-only; scratch-dir: a fresh empty writable folder for this turn only, so
   * nothing written there outlives the turn (for a tool that must write its own folder);
   * pinned: the path bound onto itself, writable, so it cannot be renamed or replaced (the
   * campaign: a replaced folder would come back without its seals, re-review F5).
   */
  readonly as:
    | "empty-dir"
    | "empty-file"
    | "read-only"
    | "scratch-dir"
    | "pinned";
}

/**
 * The campaign paths Grok and Antigravity load configuration from (hooks, MCP and LSP servers,
 * plugins, rules, skills, settings, a shell environment), and .git, whose config git runs
 * commands from (review m5-new-agents F1, F2). Sealed, the agent can neither plant one nor
 * have one read.
 */
export const CAMPAIGN_CONFIG = {
  dirs: [
    // Antigravity reads its workspace customizations from any of these four (re-review F1).
    ".agents",
    ".agent",
    "_agents",
    "_agent",
    ".claude",
    ".codex",
    ".cursor",
    ".gemini",
    ".grok",
    ".opencode",
  ],
  files: [".envrc", ".lsp.json", ".mcp.json"],
  readOnly: [".git"],
} as const;

/**
 * What the sandbox seals for one agent: the campaign's config paths, for every agent, since any
 * of them could plant a hook, plugin or server for another tool or its own next turn; for
 * OpenCode its permission file read-only and its other config names empty (it could approve
 * itself); for Grok its folder trust store, read as empty: no folder is trusted, so Grok loads
 * no project MCP server, hook, plugin, rule or skill whatever the owner trusted outside the run.
 */
export function sealedPaths(
  agent: RealAgent,
  campaign: string,
  env: Env,
): Sealed[] {
  const inCampaign: Sealed[] = [
    { path: campaign, as: "pinned" },
    ...CAMPAIGN_CONFIG.dirs.map((d) => ({
      path: join(campaign, d),
      as: "empty-dir" as const,
    })),
    ...CAMPAIGN_CONFIG.files.map((f) => ({
      path: join(campaign, f),
      as: "empty-file" as const,
    })),
    ...CAMPAIGN_CONFIG.readOnly.map((f) => ({
      path: join(campaign, f),
      as: "read-only" as const,
    })),
  ];
  if (agent === "opencode")
    return [
      // OpenCode writes .opencode/.gitignore when it starts, so its folder cannot be read-only:
      // a scratch folder each turn, loaded empty, gone before the next turn starts.
      ...inCampaign.map((x) =>
        x.path === join(campaign, ".opencode")
          ? { path: x.path, as: "scratch-dir" as const }
          : x,
      ),
      { path: join(campaign, "opencode.json"), as: "read-only" },
      ...["opencode.jsonc", ".opencode.json"].map((f) => ({
        path: join(campaign, f),
        as: "empty-file" as const,
      })),
    ];
  if (agent !== "grok") return inCampaign;
  const [grokHome] = stateDirs("grok", env);
  return [
    ...inCampaign,
    // A second layer under the Write(./**) rule: Grok's own config can turn folder trust off
    // and its hooks run in -p (re-review F4).
    { path: join(grokHome as string, "config.toml"), as: "read-only" },
    { path: join(grokHome as string, "hooks"), as: "empty-dir" },
    {
      path: join(grokHome as string, "trusted_folders.toml"),
      as: "empty-file",
    },
  ];
}

/** A path the sandbox hides: an empty tmpfs over a folder, /dev/null over anything else. */
export interface Hidden {
  readonly path: string;
  readonly kind: "dir" | "file";
}

/** What is at `path`: its real path and whether it is a folder, or null when nothing is. */
export type Inspect = (
  path: string,
) => { readonly real: string; readonly kind: "dir" | "file" } | null;

const inspectHost: Inspect = (path) => {
  try {
    const real = realpathSync(path);
    return { real, kind: statSync(real).isDirectory() ? "dir" : "file" };
  } catch {
    return null;
  }
};

/** Host control sockets: whoever can connect to them can run a process outside the sandbox. */
export const HOST_SOCKETS = (uid: number) => [
  `/run/user/${uid}`, // the user's systemd manager and D-Bus session bus (systemd-run --user)
  "/run/dbus",
  "/var/run/dbus",
  "/run/docker.sock",
  "/var/run/docker.sock",
  "/run/containerd",
  "/var/run/containerd",
  "/run/WSL", // WSL interop: runs Windows programs outside the sandbox
  "/mnt/wslg", // WSLg: another copy of the user's runtime folder, D-Bus and systemd included
];

/** Private files under HOME that no game needs: keys and other tools' logins. */
export const PRIVATE_HOME = [
  ".ssh",
  ".gnupg",
  ".aws",
  ".config/gh",
  ".config/gcloud",
  ".kube",
  ".docker",
  ".netrc",
  "bardo-evaluation",
];

/**
 * What the sandbox hides, when it exists: the host's control sockets, private files under
 * HOME, the agent's own extra paths (agentHiddenPaths), and `privateDirs` (the checkout's private/, which holds the run folder: the run
 * folder is bound back after). Each real path once (/var/run is often /run).
 */
export function hiddenPaths(opts: {
  readonly home: string;
  readonly uid: number;
  readonly privateDirs: readonly string[];
  readonly agentPaths?: readonly string[];
  readonly inspect?: Inspect;
}): Hidden[] {
  const inspect = opts.inspect ?? inspectHost;
  const seen = new Set<string>();
  const out: Hidden[] = [];
  for (const p of [
    ...HOST_SOCKETS(opts.uid),
    ...PRIVATE_HOME.map((f) => join(opts.home, f)),
    ...(opts.agentPaths ?? []),
    ...opts.privateDirs,
  ]) {
    const at = inspect(p);
    if (!at || at.real === "/" || seen.has(at.real)) continue;
    seen.add(at.real);
    out.push({ path: at.real, kind: at.kind });
  }
  return out;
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
    /** Hidden (see hiddenPaths), before the run folder and the state are bound back. */
    readonly hide: readonly Hidden[];
    /** Sealed (see sealedPaths), after them. */
    readonly sealed?: readonly Sealed[];
    /**
     * An empty read-only file outside the run folder, bound over each sealed file (/dev/null
     * there cannot be opened: the sandbox mounts it without devices).
     */
    readonly emptyFile?: string;
  },
): Invocation {
  if (!isAbsolute(opts.runDir) || opts.runDir === "/")
    throw new Error(`Bad run folder for the sandbox: ${opts.runDir}`);
  const empty = opts.emptyFile;
  if (
    opts.sealed?.some((x) => x.as === "empty-file") &&
    (!empty ||
      !isAbsolute(empty) ||
      empty === opts.runDir ||
      empty.startsWith(`${opts.runDir}/`))
  )
    throw new Error(
      "Sealing a file needs an empty file outside the run folder (emptyFile).",
    );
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
      ...opts.hide.flatMap((h) =>
        h.kind === "dir"
          ? ["--tmpfs", h.path]
          : ["--ro-bind", "/dev/null", h.path],
      ),
      // After the tmpfs mounts, so a run folder under /tmp (the harness's own tests) or under a
      // hidden private/ stays visible, and so does the agent's own state.
      "--bind",
      opts.runDir,
      opts.runDir,
      ...opts.writable.flatMap((d) => ["--bind-try", d, d]),
      ...(opts.sealed ?? []).flatMap((x) =>
        x.as === "pinned"
          ? ["--bind", x.path, x.path]
          : x.as === "scratch-dir"
            ? ["--tmpfs", x.path]
            : x.as === "empty-dir"
              ? ["--tmpfs", x.path, "--remount-ro", x.path]
              : x.as === "empty-file"
                ? ["--ro-bind", empty as string, x.path]
                : ["--ro-bind-try", x.path, x.path],
      ),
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
