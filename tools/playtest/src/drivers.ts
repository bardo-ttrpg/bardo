// The three agent drivers: each builds one turn's command line and reads the agent's JSON event
// stream back into the reply, the session id and any permission denials. Nothing here runs a
// process; run.ts does.
import { dirname, join } from "node:path";
import type { Agent } from "./args.ts";
import { type Invocation, MARKER } from "./proc.ts";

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

export function invocation(agent: Agent, c: TurnContext): Invocation {
  switch (agent) {
    case "claude":
      return claudeInvocation(c);
    case "codex":
      return codexInvocation(c);
    case "opencode":
      return opencodeInvocation(c);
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
const GM_FLAG = /(?:^|\s)--gm(?=[\s'"`]|$)/;
/**
 * Whether a shell command prints Bardo's player-safe output: it runs `bardo` in some part (split
 * on ; && || | and newlines) that does not carry `--gm`. A part that merely mentions the word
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

/** The results of the bardo commands of a stream: each call by id, null until its result came. */
class BardoCalls {
  private readonly calls = new Map<string, string | null>();
  /** A bardo call whose output this stream may not hold. */
  private doubtful = false;
  /**
   * A Bash command: `background` when it was run in the background, whose output then arrives
   * through another tool call (BashOutput) that is not collected.
   */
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

export const parseOutput = (agent: Agent, stdout: string): TurnOutput =>
  agent === "claude"
    ? parseClaude(stdout)
    : agent === "codex"
      ? parseCodex(stdout)
      : parseOpencode(stdout);
