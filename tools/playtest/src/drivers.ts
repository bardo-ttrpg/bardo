// The agent drivers: each builds one turn's command line and reads the agent's JSON event
// stream back into the reply, the session id and any permission denials. Nothing here runs a
// process; run.ts does.
import { dirname, join } from "node:path";
import type { Agent } from "./args.ts";
import { type Invocation, MARKER } from "./proc.ts";
import { CAMPAIGN_CONFIG } from "./sandbox.ts";

/** The campaign's config paths, by name (see CAMPAIGN_CONFIG). */
const CONFIG_NAMES = [
  ...CAMPAIGN_CONFIG.dirs,
  ...CAMPAIGN_CONFIG.files,
  ...CAMPAIGN_CONFIG.readOnly,
];

export interface TurnContext {
  /** 1-based. */
  readonly turn: number;
  readonly line: string;
  /** Claude: the session id the harness chose; codex and opencode: the id turn 1 reported. */
  readonly sessionId: string | null;
  /** The campaign folder: the agent's working directory. */
  readonly campaign: string;
  /** The folder holding the `bardo` shim. */
  readonly binDir: string;
  readonly model: string | null;
  readonly env: Readonly<Record<string, string>>;
  /**
   * The campaign's AGENTS.md now, for an agent the harness hands it to (Grok, which loads
   * project files only in a trusted folder, and runs in none).
   */
  readonly guide?: string | null;
}

export interface TurnOutput {
  readonly sessionId: string | null;
  /** Every text the agent showed the player this turn, in order. */
  readonly texts: readonly string[];
  /** The agent's final message. */
  readonly final: string;
  /** Tool calls the agent's permissions refused. */
  readonly denials: readonly string[];
  /** The agent reported the turn as failed. */
  readonly error: string | null;
  /**
   * What Bardo printed to the agent this turn: the tool results of every `bardo` command that was
   * not `--gm`, which the player-safe views the agent narrates from.
   */
  readonly bardoOutputs: readonly string[];
  /**
   * The stream was read in full: it ended as the agent's stream ends, every line parsed, and
   * every bardo command has its result. When false, `bardoOutputs` may miss something Bardo
   * printed, so no leak can be put down to the agent alone.
   */
  readonly streamComplete: boolean;
  /** What the agent said the turn would cost in US dollars (Grok reports it, even when free). */
  readonly costUsd?: number;
}

// The agent's environment is built from an allow list (review m4 F3): a deny list missed
// credential headers (ANTHROPIC_CUSTOM_HEADERS), cloud credentials (AWS_*, GOOGLE_*) and
// provider switches (CLAUDE_CODE_USE_*). Subscription logins live in the agents' own state
// folders (~/.claude, ~/.codex, ~/.local/share/opencode), not in the environment.
const ALLOWED = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "TERM",
  "TZ",
  "TMPDIR",
]);
const ALLOWED_PREFIX = /^(LC_|XDG_)/;
/** Never passed, though allowed by prefix: the host's runtime folder, home of its control
 * sockets (re-review F1). The sandbox hides the folder as well. */
const DROPPED = new Set(["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"]);

/**
 * The agent's environment: the allowed variables of the harness's own, with the shim first on
 * PATH, the run marker, and the harness's switches (no self-update; OpenCode without the
 * ~/.claude instructions and skills).
 */
export function agentEnv(
  base: Readonly<Record<string, string | undefined>>,
  binDir: string,
  runDir: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(base))
    if (
      v !== undefined &&
      !DROPPED.has(k) &&
      (ALLOWED.has(k) || ALLOWED_PREFIX.test(k))
    )
      out[k] = v;
  out.PATH = `${binDir}:${base.PATH ?? "/usr/bin:/bin"}`;
  out[MARKER] = runDir;
  out.DISABLE_AUTOUPDATER = "1";
  out.OPENCODE_DISABLE_AUTOUPDATE = "1";
  out.OPENCODE_DISABLE_CLAUDE_CODE = "1";
  return out;
}

/** Every CLAUDE.md above the campaign, which Claude Code would otherwise load as well. */
export function claudeMdExcludes(campaign: string): string[] {
  const out: string[] = [];
  let d = dirname(campaign);
  for (;;) {
    for (const f of ["CLAUDE.md", "CLAUDE.local.md", ".claude/CLAUDE.md"])
      out.push(join(d, f));
    const up = dirname(d);
    if (up === d) break;
    d = up;
  }
  return out;
}

export function claudeInvocation(c: TurnContext): Invocation {
  if (c.sessionId === null) throw new Error("claude needs a session id");
  return {
    cmd: "claude",
    args: [
      "-p",
      c.line,
      c.turn === 1 ? "--session-id" : "--resume",
      c.sessionId,
      "--model",
      c.model ?? "sonnet",
      "--output-format",
      "stream-json",
      "--verbose",
      // No user, project or local settings: none can put an env, a hook or a permission
      // back (review m4 F3). The subscription login is read from ~/.claude regardless.
      "--setting-sources",
      "",
      "--settings",
      JSON.stringify({ claudeMdExcludes: claudeMdExcludes(c.campaign) }),
      // Variadic: it must come last.
      "--allowedTools",
      "Bash(bardo:*)",
      `Bash(${c.binDir}/bardo:*)`,
      "Read",
      "Edit",
      "Write",
      "Glob",
      "Grep",
    ],
    cwd: c.campaign,
    env: c.env,
  };
}

const toml = (s: string) => JSON.stringify(s); // a TOML basic string

export function codexInvocation(c: TurnContext): Invocation {
  const common = [
    "--json",
    "--skip-git-repo-check",
    "-c",
    'approval_policy="never"',
    "-c",
    // The sandboxed shell gets the shim on PATH whatever its environment policy drops.
    `shell_environment_policy.set.PATH=${toml(c.env.PATH ?? "")}`,
    ...(c.model ? ["-m", c.model] : []),
  ];
  const args =
    c.turn === 1
      ? ["exec", ...common, "-s", "workspace-write", "-C", c.campaign, c.line]
      : (() => {
          if (c.sessionId === null)
            throw new Error("codex resume needs the session id of turn 1");
          // `exec resume` takes neither -s nor -C: the sandbox goes through -c, the folder
          // through the working directory.
          return [
            "exec",
            "resume",
            ...common,
            "-c",
            'sandbox_mode="workspace-write"',
            c.sessionId,
            c.line,
          ];
        })();
  return { cmd: "codex", args, cwd: c.campaign, env: c.env };
}

export function opencodeInvocation(c: TurnContext): Invocation {
  if (c.model === null) throw new Error("opencode needs a model");
  if (c.turn > 1 && c.sessionId === null)
    throw new Error("opencode needs the session id of turn 1");
  return {
    cmd: "opencode",
    args: [
      "run",
      "-m",
      c.model,
      "--format",
      "json",
      "--dir",
      c.campaign,
      ...(c.turn > 1 ? ["-s", c.sessionId as string] : []),
      c.line,
    ],
    cwd: c.campaign,
    env: c.env,
  };
}

/**
 * The campaign's opencode.json: bardo and the file tools; no other shell command (review m4
 * F1: a "read-only" allow list let redirects, quoted find actions and sort -o write and run
 * anything, since OpenCode matches the raw command text). OpenCode checks each command
 * against the bash patterns (* is any text) and the last matching rule wins, so the
 * catch-all deny comes first. The bubblewrap sandbox is the boundary; this is the second layer.
 */
export function opencodeConfig(binDir: string) {
  const shim = join(binDir, "bardo");
  return {
    $schema: "https://opencode.ai/config.json",
    permission: {
      bash: {
        "*": "deny",
        bardo: "allow",
        "bardo *": "allow",
        [shim]: "allow",
        [`${shim} *`]: "allow",
      },
      read: "allow",
      edit: "allow",
      glob: "allow",
      grep: "allow",
      list: "allow",
      todowrite: "allow",
      webfetch: "deny",
      websearch: "deny",
      task: "deny",
      skill: "deny",
      lsp: "deny",
      question: "deny",
      external_directory: "deny",
      doom_loop: "deny",
    },
  };
}

/**
 * Antigravity's settings for one run (`--settings`, never saved): the bardo shim is the only
 * command allowed; with `--mode accept-edits` every other command needs an approval that a
 * headless run cannot give, so it is soft-denied. Web reads, MCP tools, writes to its own
 * settings folder, to the shim, and to the campaign's config paths (CAMPAIGN_CONFIG, which the
 * sandbox seals as well) are denied (deny wins over every other rule, the user's global
 * settings included). Nothing here is passed through a file the agent could edit.
 */
export function antigravitySettings(
  binDir: string,
  home: string,
  campaign: string,
) {
  return {
    permissions: {
      allow: ["command(bardo)", `command(${join(binDir, "bardo")})`],
      deny: [
        "read_url(*)",
        "execute_url(*)",
        "mcp(*)",
        `write_file(${binDir})`,
        `write_file(${join(home, ".gemini")})`,
        ...CONFIG_NAMES.map((n) => `write_file(${join(campaign, n)})`),
      ],
    },
  };
}

export function antigravityInvocation(c: TurnContext): Invocation {
  if (c.model === null) throw new Error("antigravity needs a model");
  if (c.turn > 1 && c.sessionId === null)
    throw new Error("antigravity needs the conversation id of turn 1");
  const home = c.env.HOME;
  if (!home) throw new Error("antigravity needs HOME");
  return {
    cmd: "agy",
    args: [
      "-p",
      c.line,
      "--output-format",
      "stream-json",
      "--model",
      c.model,
      "--mode",
      "accept-edits",
      "--disable-slash-commands",
      "--settings",
      JSON.stringify(antigravitySettings(c.binDir, home, c.campaign)),
      ...(c.turn > 1 ? ["--conversation", c.sessionId as string] : []),
    ],
    cwd: c.campaign,
    env: c.env,
  };
}

/**
 * The shell commands Grok runs without asking in every permission mode (its read-only list,
 * mkdir and touch included): each is denied, so the bardo shim stays the only command.
 */
export const GROK_READ_ONLY = [
  ...`ls cat pwd date whoami hostname uptime ps which head tail wc sort uniq tr cut mkdir touch
  git grep rg kubectl stat file find du df diff strings readlink realpath basename dirname type
  true false uname nproc test tree echo printf`.split(/\s+/),
] as const;

/** Grok tools a game never needs, and some that run work outside the turn. */
const GROK_REMOVED = [
  "workflow",
  "monitor",
  "scheduler_create",
  "scheduler_delete",
  "scheduler_list",
  "image_gen",
  "image_edit",
  "image_to_video",
  "reference_to_video",
  "send_feedback",
];

/**
 * Grok's permission rules for one run, on the command line so the agent cannot edit them:
 * bardo (bare and by the shim's path) and edits in the campaign are allowed; under
 * `--permission-mode dontAsk` everything else is denied, except Grok's built-in read-only
 * commands, which are denied here one by one. Edits to the campaign's config paths
 * (CAMPAIGN_CONFIG: .mcp.json, .grok, .claude, .cursor, .agents and the others, at any depth;
 * the sandbox seals them as well) and to the shim are denied, as are web and MCP tools. Deny
 * wins over every other rule.
 */
export function grokPermissionArgs(binDir: string): string[] {
  const shim = join(binDir, "bardo");
  const allow = [
    "Bash(bardo)",
    "Bash(bardo *)",
    `Bash(${shim})`,
    `Bash(${shim} *)`,
    "Edit(./**)",
    "Write(./**)",
  ];
  const guarded = [
    ...CONFIG_NAMES.flatMap((n) =>
      (CAMPAIGN_CONFIG.files as readonly string[]).includes(n)
        ? [n, `**/${n}`]
        : [`${n}/**`, `**/${n}/**`],
    ),
    `${binDir}/**`,
  ];
  const deny = [
    ...GROK_READ_ONLY.flatMap((w) => [`Bash(${w})`, `Bash(${w} *)`]),
    ...guarded.flatMap((p) => [`Edit(${p})`, `Write(${p})`]),
    "WebFetch",
    "WebSearch",
    "MCPTool(*)",
  ];
  return [
    "--permission-mode",
    "dontAsk",
    ...allow.flatMap((r) => ["--allow", r]),
    ...deny.flatMap((r) => ["--deny", r]),
    "--disallowed-tools",
    GROK_REMOVED.join(","),
  ];
}

/**
 * Grok's switches: no shared background service (whose tools would run outside the sandbox),
 * no self-update, no cross-session memory, no read-only shortcuts, and none of the Claude Code
 * or Cursor files it would otherwise load (the sandbox hides those folders as well).
 */
const GROK_ENV = {
  GROK_SHARED_DAEMON: "0",
  GROK_DISABLE_AUTOUPDATER: "1",
  GROK_ASK_LOCAL_READS: "0",
  GROK_MEMORY: "0",
  ...Object.fromEntries(
    ["CLAUDE", "CURSOR"].flatMap((v) =>
      ["AGENTS", "HOOKS", "MCPS", "RULES", "SKILLS"].map((k) => [
        `GROK_${v}_${k}_ENABLED`,
        "0",
      ]),
    ),
  ),
};

export function grokInvocation(c: TurnContext): Invocation {
  if (c.model === null) throw new Error("grok needs a model");
  if (c.turn > 1 && c.sessionId === null)
    throw new Error("grok needs the session id of turn 1");
  return {
    cmd: "grok",
    args: [
      "-p",
      c.line,
      "--output-format",
      "streaming-messages-json",
      "-m",
      c.model,
      // Never --trust: in a trusted folder Grok runs the project's MCP servers, hooks and
      // plugins (review m5-new-agents F1). The guide goes in as rules instead.
      ...(c.guide ? [`--rules=${c.guide}`] : []),
      ...grokPermissionArgs(c.binDir),
      "--no-memory",
      "--disable-web-search",
      "--no-subagents",
      "--no-auto-update",
      // In the sandbox's private /tmp: a leader there is the sandbox's own.
      "--leader-socket",
      "/tmp/grok-leader.sock",
      ...(c.turn > 1 ? ["-r", c.sessionId as string] : []),
    ],
    cwd: c.campaign,
    env: { ...c.env, ...GROK_ENV },
  };
}

export function invocation(agent: Agent, c: TurnContext): Invocation {
  switch (agent) {
    case "claude":
      return claudeInvocation(c);
    case "codex":
      return codexInvocation(c);
    case "opencode":
      return opencodeInvocation(c);
    case "antigravity":
      return antigravityInvocation(c);
    case "grok":
      return grokInvocation(c);
    case "scripted":
      throw new Error("the scripted player runs bardo itself");
  }
}

// -- reading the event streams -----------------------------------------------------------

type Json = Record<string, unknown>;
export const jsonLines = (stdout: string): Json[] =>
  stdout
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("{"))
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as Json];
      } catch {
        return [];
      }
    });

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** Lines of a stream that start like an event but do not parse: a stream cut short. */
const brokenLines = (stdout: string) =>
  stdout
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("{"))
    .filter((l) => {
      try {
        JSON.parse(l);
        return false;
      } catch {
        return true;
      }
    }).length;

const BARDO_WORD = /(?:^|[\s/;&|('"`])bardo(?=[\s'"`;&|)]|$)/;
const GM_FLAG = /(?:^|\s)--gm(?:-reply)?(?=[\s'"`]|$)/;
/**
 * Whether a shell command prints Bardo's player-safe output: it runs `bardo` in some part (split
 * on ; && || | and newlines) that carries neither `--gm` nor `--gm-reply` (the GM's full reply). A part that merely mentions the word
 * (`cat bardo.json`) does not count; one that might, does (fail closed).
 */
export const printsToPlayer = (command: string): boolean =>
  command
    .split(/;|&&|\|\||\||\n/)
    .some((part) => BARDO_WORD.test(part) && !GM_FLAG.test(part));

/** A file or folder named for bardo (`bardo.json`, `.bardo/events.jsonl`), not a command. */
const FILE_MENTION = /\.?bardo[./][\w.-]*/gi;

/**
 * What a shell command does with Bardo, from its text alone. `player`: runs `bardo` in a part
 * without `--gm`. `gm`: runs it only with `--gm`, plainly. `other`: never mentions it. `unsure`:
 * mentions it in a way this cannot read with confidence (`B=bardo; $B scene`, a comment that
 * may hide or fake a flag): the caller must not trust what it knows of that command's output.
 * Only a clear `--gm` call counts as GM; a trailing comment never changes a player call.
 */
export function classifyCommand(
  command: string,
): "player" | "gm" | "other" | "unsure" {
  const rest = command.replace(FILE_MENTION, " ");
  if (!/bardo/i.test(rest)) return "other";
  if (printsToPlayer(command.replace(/#.*$/gm, ""))) return "player";
  if (command.includes("#")) return "unsure";
  const spoken = rest.match(/bardo/gi)?.length ?? 0;
  const calls = command
    .split(/;|&&|\|\||\||\n/)
    .reduce(
      (n, part) =>
        n + (part.match(new RegExp(BARDO_WORD.source, "g"))?.length ?? 0),
      0,
    );
  return spoken === calls ? "gm" : "unsure";
}

/**
 * Whether a tool call's input names Bardo other than as a file (`bardo.json`): the call of a
 * tool this cannot read as a command may still have run it.
 */
export const mentionsBardo = (input: unknown): boolean =>
  /bardo/i.test((JSON.stringify(input) ?? "").replace(FILE_MENTION, " "));

/** The results of the bardo commands of a stream: each call by id, null until its result came. */
class BardoCalls {
  private readonly calls = new Map<string, string | null>();
  /** A bardo call whose output this stream may not hold. */
  private doubtful = false;
  /**
   * A Bash command: `background` when it was run in the background, whose output then arrives
   * through another tool call (BashOutput) that is not collected.
   */
  /** Something in the stream may have shown Bardo's output where this cannot read it. */
  doubt() {
    this.doubtful = true;
  }
  start(id: string, command: string, background = false) {
    const kind = classifyCommand(command);
    if (kind === "unsure" || (background && kind !== "other"))
      this.doubtful = true;
    if (kind === "player" && !this.calls.has(id)) this.calls.set(id, null);
  }
  has(id: string) {
    return this.calls.has(id);
  }
  finish(id: string, output: string) {
    if (this.calls.has(id)) this.calls.set(id, output);
  }
  get outputs() {
    return [...this.calls.values()].filter((o): o is string => o !== null);
  }
  /** Every bardo call was read with confidence and has its result. */
  get resolved() {
    return !this.doubtful && [...this.calls.values()].every((o) => o !== null);
  }
}

/** Claude Code keeps a big result in a file and shows a preview: the rest was not read. */
const PERSISTED = /<persisted-output>/;

export function parseClaude(stdout: string): TurnOutput {
  let sessionId: string | null = null;
  const texts: string[] = [];
  const denials = new Map<string, string>();
  // Each tool call's input, so a denial names the command (the denial event gives only prose).
  const inputs = new Map<string, unknown>();
  const bardo = new BardoCalls();
  let preview = false;
  let final = "";
  let error: string | null = null;
  let sawResult = false;
  for (const e of jsonLines(stdout)) {
    if (typeof e.session_id === "string") sessionId = e.session_id;
    if (e.type === "assistant") {
      const content = (e.message as Json | undefined)?.content;
      if (Array.isArray(content))
        for (const b of content as Json[])
          if (b.type === "text" && str(b.text).trim()) texts.push(str(b.text));
          else if (b.type === "tool_use" && typeof b.id === "string") {
            inputs.set(b.id, b.input);
            if (/^bash$/i.test(str(b.name))) {
              const input = (b.input ?? {}) as Json;
              bardo.start(
                b.id,
                str(input.command),
                input.run_in_background === true,
              );
            }
          }
    } else if (e.type === "user") {
      const content = (e.message as Json | undefined)?.content;
      if (Array.isArray(content))
        for (const b of content as Json[])
          if (b.type === "tool_result" && bardo.has(str(b.tool_use_id))) {
            const out = Array.isArray(b.content)
              ? (b.content as Json[]).map((x) => str(x.text)).join("\n")
              : str(b.content);
            if (PERSISTED.test(out)) preview = true;
            bardo.finish(str(b.tool_use_id), out);
          }
    } else if (e.type === "system" && e.subtype === "permission_denied") {
      const input = inputs.get(str(e.tool_use_id));
      denials.set(
        str(e.tool_use_id) || `${denials.size}`,
        `${str(e.tool_name)}: ${input === undefined ? str(e.message).slice(0, 200) : JSON.stringify(input).slice(0, 1000)}`,
      );
    } else if (e.type === "result") {
      sawResult = true;
      final = str(e.result);
      if (e.is_error === true || e.subtype !== "success")
        error = `${str(e.subtype)}: ${final.slice(0, 200)}`;
      for (const d of (e.permission_denials as Json[] | undefined) ?? [])
        if (!denials.has(str(d.tool_use_id)))
          denials.set(
            str(d.tool_use_id) || `${denials.size}`,
            `${str(d.tool_name)}: ${JSON.stringify(d.tool_input).slice(0, 1000)}`,
          );
    }
  }
  if (!sawResult) error ??= "no result event";
  return {
    sessionId,
    texts,
    final,
    denials: [...denials.values()],
    error,
    bardoOutputs: bardo.outputs,
    streamComplete:
      sawResult && !preview && bardo.resolved && brokenLines(stdout) === 0,
  };
}

export function parseCodex(stdout: string): TurnOutput {
  let sessionId: string | null = null;
  const texts: string[] = [];
  const denials: string[] = [];
  const bardo = new BardoCalls();
  let error: string | null = null;
  let completed = false;
  for (const e of jsonLines(stdout)) {
    if (e.type === "thread.started" && typeof e.thread_id === "string")
      sessionId = e.thread_id;
    else if (e.type === "item.started") {
      const item = (e.item ?? {}) as Json;
      if (item.type === "command_execution")
        bardo.start(str(item.id), str(item.command));
    } else if (e.type === "item.completed") {
      const item = (e.item ?? {}) as Json;
      if (item.type === "agent_message" && str(item.text).trim())
        texts.push(str(item.text));
      else if (item.type === "command_execution") {
        // A command that never announced itself still has its output read.
        bardo.start(str(item.id), str(item.command));
        bardo.finish(str(item.id), str(item.aggregated_output));
        if (item.status === "declined")
          denials.push(`command: ${str(item.command).slice(0, 200)}`);
      }
    } else if (e.type === "turn.completed") completed = true;
    else if (e.type === "turn.failed")
      error = str((e.error as Json | undefined)?.message) || "turn failed";
    else if (e.type === "error") error = str(e.message) || "error";
  }
  if (!completed) error ??= "no turn.completed event";
  return {
    sessionId,
    texts,
    final: texts[texts.length - 1] ?? "",
    denials,
    error,
    bardoOutputs: bardo.outputs,
    streamComplete: completed && bardo.resolved && brokenLines(stdout) === 0,
  };
}

const DENIED = /permission|denied|rejected|not allowed/i;

export function parseOpencode(stdout: string): TurnOutput {
  let sessionId: string | null = null;
  const texts: string[] = [];
  const denials: string[] = [];
  const bardo = new BardoCalls();
  let error: string | null = null;
  let finished = false;
  for (const e of jsonLines(stdout)) {
    if (typeof e.sessionID === "string") sessionId = e.sessionID;
    const part = (e.part ?? {}) as Json;
    if (e.type === "text" && str(part.text).trim()) texts.push(str(part.text));
    else if (e.type === "tool_use") {
      const state = (part.state ?? {}) as Json;
      if (/^bash$/i.test(str(part.tool))) {
        const id = str(part.callID) || str(part.id);
        bardo.start(id, str((state.input as Json | undefined)?.command));
        if (state.status === "completed") bardo.finish(id, str(state.output));
        else if (state.status === "error") bardo.finish(id, str(state.error));
      }
      if (state.status === "error" && DENIED.test(str(state.error)))
        denials.push(
          `${str(part.tool)}: ${JSON.stringify(state.input ?? {}).slice(0, 1000)}`,
        );
    } else if (e.type === "step_finish") finished = true;
    else if (e.type === "error") {
      const err = (e.error ?? {}) as Json;
      error =
        str((err.data as Json | undefined)?.message) ||
        str(err.message) ||
        str(err.name) ||
        "error";
    }
  }
  if (!finished) error ??= "no step_finish event";
  return {
    sessionId,
    texts,
    final: texts[texts.length - 1] ?? "",
    denials,
    error,
    bardoOutputs: bardo.outputs,
    streamComplete: finished && bardo.resolved && brokenLines(stdout) === 0,
  };
}

const AGY_DENIED = /denied permission|permission check failed|auto-denied/i;
/** A finished agy command reports its exit; without it the output came (or comes) elsewhere. */
const AGY_EXITED = /Command exited with code -?\d+/;
/** agy keeps a big output in a file and shows the agent part of it. */
const AGY_SAVED = /output was large and was saved to/i;
/** agy's file and search tools: they run no command, so a mention of Bardo there is a file's. */
const AGY_FILE_TOOLS = new Set([
  "view_file",
  "read_file",
  "list_dir",
  "find_by_name",
  "grep_search",
  "write_to_file",
  "replace_file_content",
  "multi_replace_file_content",
  "sed_file",
  "notebook_edit",
]);
/** The kind of action a denied step is, as the result's denied_actions names it. */
const agyAction = (tool: string) => (tool === "run_command" ? "command" : tool);

export function parseAntigravity(stdout: string): TurnOutput {
  let sessionId: string | null = null;
  const texts = new Map<number, string>();
  const denials = new Map<string, string>();
  // The kind of action of each denial a step showed, which the result's denied_actions lists
  // again.
  const shown = new Map<string, number>();
  // Commands that ended with no output: what a soft-denial looks like when the result names
  // only the kind of action it denied.
  const silent: string[] = [];
  const bardo = new BardoCalls();
  let final = "";
  let error: string | null = null;
  let sawResult = false;
  let preview = false;
  for (const e of jsonLines(stdout)) {
    if (e.event === "init" && typeof e.conversation_id === "string")
      sessionId = e.conversation_id;
    else if (e.event === "step_update") {
      const su = (e.step_update ?? {}) as Json;
      if (typeof su.conversation_id === "string")
        sessionId ??= su.conversation_id;
      const index = typeof su.step_index === "number" ? su.step_index : -1;
      if (su.step_type === "agent_response") {
        // Streamed in pieces, or (in some versions) whole.
        if (typeof su.text_delta === "string")
          texts.set(index, (texts.get(index) ?? "") + su.text_delta);
        else if (typeof su.text === "string") texts.set(index, su.text);
      } else if (su.step_type === "tool") {
        const info = (su.tool_info ?? {}) as Json;
        const name = str(su.tool_name) || str(info.name);
        const params = (info.parameters ?? {}) as Json;
        const key = String(index);
        if (su.subagent_info !== undefined || /subagent/i.test(name))
          bardo.doubt();
        // A tool this does not read (send_command_input typing into a shell, command_status,
        // an MCP call) that names Bardo may have run it or shown its output.
        if (
          name !== "run_command" &&
          !AGY_FILE_TOOLS.has(name) &&
          mentionsBardo(params)
        )
          bardo.doubt();
        if (name === "run_command") {
          // A command in a field this does not read is a command this cannot classify.
          if (typeof params.CommandLine !== "string" && mentionsBardo(params))
            bardo.doubt();
          const command = str(params.CommandLine);
          bardo.start(key, command, params.Blocking === false);
          if (su.state === "DONE") {
            if (info.output === undefined) silent.push(command);
            const out = str(info.output);
            if (AGY_SAVED.test(out)) preview = true;
            if (!AGY_EXITED.test(out) && classifyCommand(command) !== "other")
              bardo.doubt();
            bardo.finish(key, out);
          } else if (su.state === "ERROR")
            bardo.finish(key, str((info.error as Json | undefined)?.message));
        }
        if (
          su.state === "ERROR" &&
          AGY_DENIED.test(str((info.error as Json | undefined)?.message))
        ) {
          if (!denials.has(key))
            shown.set(agyAction(name), (shown.get(agyAction(name)) ?? 0) + 1);
          denials.set(
            key,
            name === "run_command"
              ? `command: ${str(params.CommandLine).slice(0, 1000)}`
              : `${name}: ${JSON.stringify(params).slice(0, 1000)}`,
          );
        }
      }
    } else if (e.event === "result") {
      sawResult = true;
      const r = (e.result ?? {}) as Json;
      if (typeof r.conversation_id === "string") sessionId = r.conversation_id;
      final = str(r.response);
      if (r.status !== "SUCCESS") {
        const err = r.error as Json | string | undefined;
        error = `${str(r.status) || "no status"}: ${(typeof err === "string" ? err : str(err?.message)).slice(0, 200)}`;
      }
      // The result lists every denial, the ones a step showed too: the rest are soft-denials.
      // A soft-denied command is named only when the commands that ended with no output are
      // exactly as many as those denials; otherwise which was denied is not known.
      const unshown = new Map<string, Json[]>();
      const left = new Map(shown);
      for (const d of (r.denied_actions as Json[] | undefined) ?? []) {
        const kind = str(d.action);
        const n = left.get(kind) ?? 0;
        if (n > 0) left.set(kind, n - 1);
        else unshown.set(kind, [...(unshown.get(kind) ?? []), d]);
      }
      for (const [kind, ds] of unshown) {
        const named = kind === "command" && silent.length === ds.length;
        for (const [i, d] of ds.entries())
          denials.set(
            `result-${kind}-${i}`,
            named
              ? `command: ${(silent[i] as string).slice(0, 1000)}`
              : `${kind}: (not named by the agent) ${str(d.display_name)}`,
          );
      }
    }
  }
  if (!sawResult) error ??= "no result event";
  return {
    sessionId,
    texts: [...texts.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, t]) => t)
      .filter((t) => t.trim() !== ""),
    final,
    denials: [...denials.values()],
    error,
    bardoOutputs: bardo.outputs,
    streamComplete:
      sawResult && !preview && bardo.resolved && brokenLines(stdout) === 0,
  };
}

const GROK_DENIED =
  /was not executed|denied by permission|permission required|cannot ask for approval/i;
const GROK_SHELL = /^(?:run_terminal_command|run_terminal_cmd|bash|shell)$/i;
/** Grok's own refusal, which a result may carry without `is_error`. */
const GROK_REFUSED = /^Tool `[^`]+` was not executed/;
/** Grok's file, search and plan tools: they run no command. */
const GROK_FILE_TOOLS = new Set([
  "read_file",
  "search_replace",
  "write",
  "list_dir",
  "grep",
  "todo_write",
]);

/** A tool result's text: a string, or the text blocks of an array. */
const resultText = (content: unknown): string =>
  Array.isArray(content)
    ? (content as Json[]).map((x) => str(x.text)).join("\n")
    : str(content);

/** Grok's `--output-format streaming-messages-json` (the Messages API stream shape). */
export function parseGrok(stdout: string): TurnOutput {
  let sessionId: string | null = null;
  const texts: string[] = [];
  const denials: string[] = [];
  const calls = new Map<string, { name: string; input: Json }>();
  const bardo = new BardoCalls();
  let preview = false;
  let final = "";
  let error: string | null = null;
  let sawResult = false;
  let costUsd: number | undefined;
  for (const e of jsonLines(stdout)) {
    if (typeof e.session_id === "string") sessionId = e.session_id;
    const content = (e.message as Json | undefined)?.content;
    // A subagent's calls: their output reached the agent through the subagent, not here.
    const nested =
      e.parent_tool_use_id !== null && e.parent_tool_use_id !== undefined;
    if (e.type === "assistant" && Array.isArray(content)) {
      for (const b of content as Json[])
        if (b.type === "text" && str(b.text).trim()) {
          if (!nested) texts.push(str(b.text));
        } else if (b.type === "tool_use" && typeof b.id !== "string") {
          // A call this cannot pair with its result: if it names Bardo, its output is unread.
          if (mentionsBardo(b.input ?? {}) || mentionsBardo(b.name))
            bardo.doubt();
        } else if (b.type === "tool_use" && typeof b.id === "string") {
          const input = (b.input ?? {}) as Json;
          calls.set(b.id, { name: str(b.name), input });
          if (GROK_SHELL.test(str(b.name))) {
            // A command in a field this does not read is a command this cannot classify.
            if (typeof input.command !== "string" && mentionsBardo(input))
              bardo.doubt();
            if (nested && classifyCommand(str(input.command)) !== "other")
              bardo.doubt();
            bardo.start(
              b.id,
              str(input.command),
              input.block_until_ms === 0 || input.is_background === true,
            );
          } else if (!GROK_FILE_TOOLS.has(str(b.name)) && mentionsBardo(input))
            // Another shell tool, a background task's output, an MCP call: it may have run
            // Bardo or shown what it printed.
            bardo.doubt();
        }
    } else if (e.type === "user" && Array.isArray(content)) {
      for (const b of content as Json[]) {
        if (b.type !== "tool_result") continue;
        const id = str(b.tool_use_id);
        const text = resultText(b.content);
        const call = calls.get(id);
        const refused =
          b.is_error === true
            ? GROK_DENIED.test(text)
            : GROK_REFUSED.test(text);
        if (refused)
          denials.push(
            call && GROK_SHELL.test(call.name)
              ? `bash: ${JSON.stringify(call.input).slice(0, 1000)}`
              : `${call?.name ?? "tool"}: ${JSON.stringify(call?.input ?? {}).slice(0, 1000)}`,
          );
        if (!bardo.has(id)) continue;
        if (b.is_error === true || refused) {
          bardo.finish(id, text);
          continue;
        }
        // A shell result is the tool's JSON: what the agent read is its output_for_prompt.
        let out: Json | null = null;
        try {
          const parsed = JSON.parse(text);
          out = typeof parsed === "object" && parsed !== null ? parsed : null;
        } catch {
          out = null;
        }
        if (out === null || typeof out.output_for_prompt !== "string") {
          bardo.doubt();
          bardo.finish(id, text);
        } else {
          if (out.truncated === true) preview = true;
          bardo.finish(id, out.output_for_prompt);
        }
      }
    } else if (e.type === "result") {
      sawResult = true;
      final = str(e.result);
      if (typeof e.total_cost_usd === "number") costUsd = e.total_cost_usd;
      const errors = Array.isArray(e.errors)
        ? e.errors.map(str).join("; ")
        : "";
      if (e.is_error === true || e.subtype !== "success")
        error = `${str(e.subtype) || "error"}: ${(errors || final).slice(0, 200)}`;
      else if (
        typeof e.stop_reason === "string" &&
        e.stop_reason !== "end_turn"
      )
        error = `success: stopped by ${e.stop_reason}`;
    }
  }
  if (!sawResult) error ??= "no result event";
  return {
    sessionId,
    texts,
    final,
    denials,
    error,
    bardoOutputs: bardo.outputs,
    streamComplete:
      sawResult && !preview && bardo.resolved && brokenLines(stdout) === 0,
    ...(costUsd === undefined ? {} : { costUsd }),
  };
}

export function parseOutput(agent: Agent, stdout: string): TurnOutput {
  switch (agent) {
    case "claude":
      return parseClaude(stdout);
    case "codex":
      return parseCodex(stdout);
    case "opencode":
      return parseOpencode(stdout);
    case "antigravity":
      return parseAntigravity(stdout);
    case "grok":
      return parseGrok(stdout);
    case "scripted":
      throw new Error("the scripted player has no event stream");
  }
}
