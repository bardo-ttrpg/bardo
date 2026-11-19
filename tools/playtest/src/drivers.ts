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
}

// Variables that would make an agent use a paid API instead of a subscription login or a free
// model. Anything else ending in _API_KEY or _AUTH_TOKEN goes too.
const PROVIDER_KEYS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "CODEX_API_KEY",
  "OPENROUTER_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "DEEPSEEK_API_KEY",
  "XAI_API_KEY",
  "GROQ_API_KEY",
  "MISTRAL_API_KEY",
  "AZURE_OPENAI_API_KEY",
  "AWS_BEARER_TOKEN_BEDROCK",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "OPENCODE_API_KEY",
];
const KEY_LIKE = /(_API_KEY|_AUTH_TOKEN|_API_TOKEN)$/;

/**
 * The agent's environment: the harness's own, without provider keys, Bardo's campaign and test
 * variables, with the shim first on PATH and the run marker set.
 */
export function agentEnv(
  base: Readonly<Record<string, string | undefined>>,
  binDir: string,
  runDir: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined) continue;
    if (PROVIDER_KEYS.includes(k) || KEY_LIKE.test(k)) continue;
    if (k.startsWith("BARDO_")) continue;
    out[k] = v;
  }
  out.PATH = `${binDir}:${base.PATH ?? "/usr/bin:/bin"}`;
  out[MARKER] = runDir;
  // OpenCode: no self-update, and no ~/.claude instructions or skills in the game.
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

// Shell commands that only read (sort's -o, which writes, is denied below): an agent's `cat
// bardo.json` is no reason to fail a run.
const READ_ONLY = [
  "true",
  "test",
  "sort",
  "ls",
  "cat",
  "head",
  "tail",
  "wc",
  "grep",
  "find",
  "pwd",
  "echo",
  "printf",
];

/**
 * The campaign's opencode.json: bardo, read-only shell commands, and file reading and editing;
 * nothing else. OpenCode checks each command against the bash patterns (* is any text), and the
 * last matching rule wins: so the catch-all deny comes first, and find's writing or running
 * actions are denied after find is allowed.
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
        ...Object.fromEntries(
          READ_ONLY.flatMap((k) => [
            [k, "allow"],
            [`${k} *`, "allow"],
          ]),
        ),
        "find *-exec*": "deny",
        "find *-ok*": "deny",
        "find *-delete*": "deny",
        "find *-fprint*": "deny",
        "find *-fls*": "deny",
        "sort *-o*": "deny",
        "sort *--output*": "deny",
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

export function parseClaude(stdout: string): TurnOutput {
  let sessionId: string | null = null;
  const texts: string[] = [];
  const denials = new Map<string, string>();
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
    } else if (e.type === "system" && e.subtype === "permission_denied") {
      denials.set(
        str(e.tool_use_id) || `${denials.size}`,
        `${str(e.tool_name)}: ${str(e.message).slice(0, 200)}`,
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
            `${str(d.tool_name)}: ${JSON.stringify(d.tool_input).slice(0, 200)}`,
          );
    }
  }
  if (!sawResult) error ??= "no result event";
  return { sessionId, texts, final, denials: [...denials.values()], error };
}

export function parseCodex(stdout: string): TurnOutput {
  let sessionId: string | null = null;
  const texts: string[] = [];
  const denials: string[] = [];
  let error: string | null = null;
  let completed = false;
  for (const e of jsonLines(stdout)) {
    if (e.type === "thread.started" && typeof e.thread_id === "string")
      sessionId = e.thread_id;
    else if (e.type === "item.completed") {
      const item = (e.item ?? {}) as Json;
      if (item.type === "agent_message" && str(item.text).trim())
        texts.push(str(item.text));
      else if (item.type === "command_execution" && item.status === "declined")
        denials.push(`command: ${str(item.command).slice(0, 200)}`);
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
  };
}

const DENIED = /permission|denied|rejected|not allowed/i;

export function parseOpencode(stdout: string): TurnOutput {
  let sessionId: string | null = null;
  const texts: string[] = [];
  const denials: string[] = [];
  let error: string | null = null;
  let finished = false;
  for (const e of jsonLines(stdout)) {
    if (typeof e.sessionID === "string") sessionId = e.sessionID;
    const part = (e.part ?? {}) as Json;
    if (e.type === "text" && str(part.text).trim()) texts.push(str(part.text));
    else if (e.type === "tool_use") {
      const state = (part.state ?? {}) as Json;
      if (state.status === "error" && DENIED.test(str(state.error)))
        denials.push(
          `${str(part.tool)}: ${JSON.stringify(state.input ?? {}).slice(0, 200)}`,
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
  };
}

export const parseOutput = (agent: Agent, stdout: string): TurnOutput =>
  agent === "claude"
    ? parseClaude(stdout)
    : agent === "codex"
      ? parseCodex(stdout)
      : parseOpencode(stdout);
