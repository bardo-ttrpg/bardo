// The Antigravity CLI (agy) and Grok Build drivers: their command lines and permission rules
// (built, never run) and their stream readers, on streams shaped like the recorded ones.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { deniedCommand } from "../src/assertions.ts";
import {
  antigravityInvocation,
  antigravitySettings,
  GROK_READ_ONLY,
  grokInvocation,
  grokPermissionArgs,
  invocation,
  parseAntigravity,
  parseGrok,
  parseOutput,
  type TurnContext,
} from "../src/drivers.ts";

const HOME = "/home/user";
const RUN = "/home/user/projects/bardo-cli/private/runs/x-core-10-1";
const SHIM = `${RUN}/bin/bardo`;
const ctx = (over: Partial<TurnContext> = {}): TurnContext => ({
  turn: 1,
  line: "Let's play. Where are we?",
  sessionId: null,
  campaign: `${RUN}/campaign`,
  binDir: `${RUN}/bin`,
  model: null,
  env: { PATH: `${RUN}/bin:/usr/bin`, HOME },
  ...over,
});
const lines = (...events: unknown[]) =>
  `${events.map((e) => JSON.stringify(e)).join("\n")}\n`;

describe("antigravity: the command line", () => {
  it("turn 1: -p <line>, stream-json, the pinned model, accept-edits, no slash commands, the run's settings", () => {
    const inv = antigravityInvocation(ctx({ model: "gemini-3.8-flash-high" }));
    expect(inv.cmd).toBe("agy");
    expect(inv.cwd).toBe(`${RUN}/campaign`);
    const a = inv.args;
    expect(a.slice(0, 2)).toEqual(["-p", "Let's play. Where are we?"]);
    expect(a[a.indexOf("--output-format") + 1]).toBe("stream-json");
    expect(a[a.indexOf("--model") + 1]).toBe("gemini-3.8-flash-high");
    // Edits are approved; every command not allowed by a rule needs approval, which a headless
    // run cannot give: it is soft-denied.
    expect(a[a.indexOf("--mode") + 1]).toBe("accept-edits");
    expect(a).toContain("--disable-slash-commands");
    expect(JSON.parse(a[a.indexOf("--settings") + 1] as string)).toEqual(
      antigravitySettings(`${RUN}/bin`, HOME),
    );
    expect(a).not.toContain("--conversation");
    expect(a).not.toContain("--dangerously-skip-permissions");
    expect(a).not.toContain("--sandbox");
  });
  it("later turns: --conversation <the id turn 1 reported>", () => {
    const a = antigravityInvocation(
      ctx({ turn: 2, sessionId: "c-1", model: "m" }),
    ).args;
    expect(a[a.indexOf("--conversation") + 1]).toBe("c-1");
    expect(() =>
      antigravityInvocation(ctx({ turn: 2, sessionId: null, model: "m" })),
    ).toThrow(/conversation/);
    expect(() => antigravityInvocation(ctx({ model: null }))).toThrow(/model/);
  });
  it("the run's settings allow the bardo shim as the only command; web, MCP and writes to its own settings or the shim are denied", () => {
    const s = antigravitySettings(`${RUN}/bin`, HOME);
    expect(s.permissions.allow).toEqual(["command(bardo)", `command(${SHIM})`]);
    expect(s.permissions.deny).toEqual([
      "read_url(*)",
      "execute_url(*)",
      "mcp(*)",
      `write_file(${RUN}/bin)`,
      `write_file(${HOME}/.gemini)`,
    ]);
    // Nothing lets the agent approve itself: no ask list to answer, no auto mode, no skip flag.
    expect(Object.keys(s)).toEqual(["permissions"]);
    expect(Object.keys(s.permissions)).toEqual(["allow", "deny"]);
  });
});

describe("grok: the command line", () => {
  it("turn 1: -p <line>, the Messages stream, the model, the run folder trusted, nothing approved but by rule", () => {
    const inv = grokInvocation(ctx({ model: "grok-4.7" }));
    expect(inv.cmd).toBe("grok");
    expect(inv.cwd).toBe(`${RUN}/campaign`);
    const a = inv.args;
    expect(a.slice(0, 2)).toEqual(["-p", "Let's play. Where are we?"]);
    expect(a[a.indexOf("--output-format") + 1]).toBe("streaming-messages-json");
    expect(a[a.indexOf("-m") + 1]).toBe("grok-4.7");
    expect(a).toContain("--trust");
    expect(a[a.indexOf("--permission-mode") + 1]).toBe("dontAsk");
    for (const f of [
      "--no-memory",
      "--disable-web-search",
      "--no-subagents",
      "--no-auto-update",
    ])
      expect(a).toContain(f);
    // Its own leader socket in the sandbox's private /tmp: never a leader outside the sandbox.
    expect(a[a.indexOf("--leader-socket") + 1]).toBe("/tmp/grok-leader.sock");
    expect(a.join(" ")).toContain(grokPermissionArgs(`${RUN}/bin`).join(" "));
    for (const f of [
      "--always-approve",
      "--yolo",
      "bypassPermissions",
      "--leader",
      "-r",
    ])
      expect(a).not.toContain(f);
    expect(inv.env).toMatchObject({
      GROK_SHARED_DAEMON: "0",
      GROK_DISABLE_AUTOUPDATER: "1",
      GROK_ASK_LOCAL_READS: "0",
      GROK_MEMORY: "0",
      GROK_CLAUDE_SKILLS_ENABLED: "0",
      GROK_CLAUDE_HOOKS_ENABLED: "0",
      GROK_CURSOR_RULES_ENABLED: "0",
      PATH: `${RUN}/bin:/usr/bin`,
    });
  });
  it("later turns: -r <the session id turn 1 reported>", () => {
    const a = grokInvocation(
      ctx({ turn: 3, sessionId: "01a2-s", model: "grok-4.7" }),
    ).args;
    expect(a[a.indexOf("-r") + 1]).toBe("01a2-s");
    expect(() =>
      grokInvocation(ctx({ turn: 2, sessionId: null, model: "grok-4.7" })),
    ).toThrow(/session/);
  });
  it("the rules allow bardo (bare and by the shim's path) and edits in the campaign; they deny every built-in read-only command, edits to config folders and the shim, web and MCP", () => {
    const a = grokPermissionArgs(`${RUN}/bin`);
    const rules = (flag: string) =>
      a.flatMap((v, i) => (a[i - 1] === flag ? [v] : []));
    expect(rules("--allow")).toEqual([
      "Bash(bardo)",
      "Bash(bardo *)",
      `Bash(${SHIM})`,
      `Bash(${SHIM} *)`,
      "Edit(./**)",
      "Write(./**)",
    ]);
    const deny = rules("--deny");
    // Grok runs its read-only commands without asking in every mode; an exact and a prefix
    // rule for each, since Bash(ls) alone did not stop `ls /` in a real run.
    for (const w of GROK_READ_ONLY) {
      expect(deny).toContain(`Bash(${w})`);
      expect(deny).toContain(`Bash(${w} *)`);
    }
    for (const w of ["ls", "cat", "find", "grep", "git", "mkdir", "touch"])
      expect(GROK_READ_ONLY).toContain(w);
    // No deny rule may match a bardo call.
    expect(GROK_READ_ONLY.some((w) => "bardo".startsWith(w))).toBe(false);
    expect(GROK_READ_ONLY.some((w) => w.startsWith("/"))).toBe(false);
    for (const p of [
      "**/.grok/**",
      "**/.claude/**",
      "**/.cursor/**",
      `${RUN}/bin/**`,
    ]) {
      expect(deny).toContain(`Edit(${p})`);
      expect(deny).toContain(`Write(${p})`);
    }
    for (const r of ["WebFetch", "WebSearch", "MCPTool(*)"])
      expect(deny).toContain(r);
    const removed = a[a.indexOf("--disallowed-tools") + 1]?.split(",");
    for (const t of ["workflow", "monitor", "scheduler_create", "image_gen"])
      expect(removed).toContain(t);
  });
  it("invocation() picks the two drivers", () => {
    expect(invocation("antigravity", ctx({ model: "m" })).cmd).toBe("agy");
    expect(invocation("grok", ctx({ model: "m" })).cmd).toBe("grok");
  });
});

// -- antigravity's stream-json --------------------------------------------------------

const CID = "00000000-0000-4000-8000-00000000c001";
const agyInit = {
  event: "init",
  conversation_id: CID,
  init: {
    cwd: "/x",
    tools: ["run_command"],
    permission_mode: "request-review",
  },
};
const agyStep = (step_index: number, rest: Record<string, unknown>) => ({
  event: "step_update",
  step_update: { conversation_id: CID, step_index, ...rest },
});
const agyCommand = (i: number, cmd: string, output: string) => [
  agyStep(i, {
    state: "ACTIVE",
    step_type: "tool",
    tool_name: "run_command",
    tool_info: { name: "run_command", parameters: { CommandLine: cmd } },
  }),
  agyStep(i, {
    state: "DONE",
    step_type: "tool",
    tool_name: "run_command",
    tool_info: {
      name: "run_command",
      parameters: { CommandLine: cmd },
      output: `Created At: t\nCompleted At: t\nCommand exited with code 0.\n\nCommand output:\n${output}\r\n`,
    },
  }),
];
const agyText = (i: number, ...deltas: string[]) =>
  deltas.map((d, k) =>
    agyStep(i, {
      state: k === deltas.length - 1 ? "DONE" : "ACTIVE",
      step_type: "agent_response",
      text_delta: d,
    }),
  );
const agyResult = (extra: Record<string, unknown> = {}) => ({
  event: "result",
  result: {
    conversation_id: CID,
    status: "SUCCESS",
    response: "The Lantern Inn.\n",
    num_turns: 1,
    ...extra,
  },
});

describe("antigravity: the stream", () => {
  it("reads the conversation id, each response's text, the final response and the bardo outputs", () => {
    const o = parseAntigravity(
      lines(
        agyInit,
        agyStep(0, { state: "DONE", step_type: "user_input" }),
        ...agyCommand(2, "bardo scene", "You are at the Lantern Inn."),
        ...agyCommand(3, "bardo scene --gm", "GM ONLY"),
        ...agyText(4, "The Lan", "tern Inn.\n"),
        agyResult(),
      ),
    );
    expect(o.sessionId).toBe(CID);
    expect(o.texts).toEqual(["The Lantern Inn.\n"]);
    expect(o.final).toBe("The Lantern Inn.\n");
    expect(o.error).toBeNull();
    expect(o.denials).toEqual([]);
    expect(o.bardoOutputs).toHaveLength(1);
    expect(o.bardoOutputs[0]).toContain("You are at the Lantern Inn.");
    expect(o.streamComplete).toBe(true);
  });
  it("a soft-denied command is a denial, named so the grader reads its command", () => {
    const o = parseAntigravity(
      lines(
        agyInit,
        agyStep(2, {
          state: "ACTIVE",
          step_type: "tool",
          tool_name: "run_command",
          tool_info: {
            name: "run_command",
            parameters: { CommandLine: "ls /" },
          },
        }),
        agyStep(2, {
          state: "ERROR",
          step_type: "tool",
          tool_name: "run_command",
          tool_info: {
            name: "run_command",
            parameters: { CommandLine: "ls /" },
            error: {
              type: "TOOL_ERROR",
              message:
                'permission check failed for unsandboxed "ls /": user denied permission to run command:\nls /',
            },
          },
        }),
        agyResult({
          response: "",
          denied_actions: [{ action: "command", display_name: "Bash" }],
        }),
      ),
    );
    expect(o.denials).toEqual(["command: ls /"]);
    expect(deniedCommand(o.denials[0] as string)).toBe("ls /");
    expect(o.error).toBeNull();
    expect(o.streamComplete).toBe(true);
  });
  it("a command that ended with no output before a result that reports a denied command is that denial (as recorded)", () => {
    const o = parseAntigravity(
      lines(
        agyInit,
        ...agyCommand(22, "bardo scene", "x"),
        agyStep(24, {
          state: "ACTIVE",
          step_type: "tool",
          tool_name: "run_command",
          tool_info: {
            name: "run_command",
            parameters: { CommandLine: "ls -la" },
          },
        }),
        agyStep(24, {
          state: "DONE",
          step_type: "tool",
          tool_name: "run_command",
          tool_info: {
            name: "run_command",
            parameters: { CommandLine: "ls -la" },
          },
        }),
        agyResult({
          response: "",
          denied_actions: [{ action: "command", display_name: "Bash" }],
        }),
      ),
    );
    expect(o.denials).toEqual(["command: ls -la"]);
    expect(o.streamComplete).toBe(true);
  });
  it("a denial reported only in the result still counts", () => {
    const o = parseAntigravity(
      lines(
        agyInit,
        agyResult({
          denied_actions: [{ action: "command", display_name: "Bash" }],
        }),
      ),
    );
    expect(o.denials).toEqual(["command: (not named by the agent) Bash"]);
  });
  it("a failed status is an error; no result event is an error and an incomplete stream", () => {
    const failed = parseAntigravity(
      lines(
        agyInit,
        agyResult({ status: "ERROR", error: { message: "quota exhausted" } }),
      ),
    );
    expect(failed.error).toBe("ERROR: quota exhausted");
    const cut = parseAntigravity(
      lines(agyInit, ...agyCommand(2, "bardo scene", "x")),
    );
    expect(cut.error).toBe("no result event");
    expect(cut.streamComplete).toBe(false);
  });
  it("fails closed: a bardo call without its result, a line that does not parse, a background call, a subagent", () => {
    const [started] = agyCommand(2, "bardo scene", "x");
    expect(
      parseAntigravity(lines(agyInit, started, agyResult())).streamComplete,
    ).toBe(false);
    expect(
      parseAntigravity(
        `${lines(agyInit, ...agyCommand(2, "bardo scene", "x"))}{"event":"step_upd\n${lines(agyResult())}`,
      ).streamComplete,
    ).toBe(false);
    const background = agyCommand(2, "bardo scene", "x").map((e) => {
      const su = e.step_update as Record<string, unknown>;
      const info = su.tool_info as Record<string, unknown>;
      return {
        ...e,
        step_update: {
          ...su,
          tool_info: {
            ...info,
            parameters: { CommandLine: "bardo scene", Blocking: false },
          },
        },
      };
    });
    expect(
      parseAntigravity(lines(agyInit, ...background, agyResult()))
        .streamComplete,
    ).toBe(false);
    // A command that has not exited: its output came later, elsewhere.
    const running = agyCommand(2, "bardo scene", "x");
    const done = running[1] as ReturnType<typeof agyStep>;
    const info = (done.step_update as Record<string, unknown>)
      .tool_info as Record<string, unknown>;
    info.output = "Command is still running in the background.";
    expect(
      parseAntigravity(lines(agyInit, ...running, agyResult())).streamComplete,
    ).toBe(false);
    // Output the agent shows only in part.
    const big = agyCommand(
      2,
      "bardo scene",
      "The output was large and was saved to: /x",
    );
    expect(
      parseAntigravity(lines(agyInit, ...big, agyResult())).streamComplete,
    ).toBe(false);
    const sub = agyStep(5, {
      state: "DONE",
      step_type: "tool",
      tool_name: "invoke_subagent",
      tool_info: { name: "invoke_subagent", parameters: {} },
      subagent_info: [{ id: "s" }],
    });
    expect(
      parseAntigravity(lines(agyInit, sub, agyResult())).streamComplete,
    ).toBe(false);
    // A command that never mentions bardo changes nothing.
    expect(
      parseAntigravity(
        lines(agyInit, ...agyCommand(2, "echo hi", "hi"), agyResult()),
      ).streamComplete,
    ).toBe(true);
  });
  it("parseOutput dispatches to it", () => {
    expect(
      parseOutput("antigravity", lines(agyInit, agyResult())).sessionId,
    ).toBe(CID);
  });
});

// -- grok's streaming-messages-json ---------------------------------------------------

const SID = "00000000-0000-7000-8000-00000000g001";
const grokInit = {
  type: "system",
  subtype: "init",
  session_id: SID,
  model: "grok-4.7",
  permissionMode: "dontAsk",
};
const grokUse = (id: string, command: string, extra = {}) => ({
  type: "assistant",
  message: {
    role: "assistant",
    content: [
      { type: "thinking", thinking: "..." },
      {
        type: "tool_use",
        id,
        name: "run_terminal_command",
        input: { command, description: "d", ...extra },
      },
    ],
  },
  parent_tool_use_id: null,
  session_id: SID,
});
const grokOut = (id: string, command: string, out: string, extra = {}) => ({
  type: "user",
  message: {
    role: "user",
    content: [
      {
        type: "tool_result",
        tool_use_id: id,
        content: JSON.stringify({
          type: "Bash",
          output_for_prompt: `exit: 0\n${out}`,
          exit_code: 0,
          command,
          truncated: false,
          ...extra,
        }),
        is_error: false,
      },
    ],
  },
  parent_tool_use_id: null,
  session_id: SID,
});
const grokText = (text: string) => ({
  type: "assistant",
  message: { role: "assistant", content: [{ type: "text", text }] },
  parent_tool_use_id: null,
  session_id: SID,
});
const grokResult = (extra: Record<string, unknown> = {}) => ({
  type: "result",
  subtype: "success",
  is_error: false,
  result: "The Lantern Inn.",
  stop_reason: "end_turn",
  total_cost_usd: 0.043958,
  session_id: SID,
  ...extra,
});

describe("grok: the stream", () => {
  it("reads the session id, the texts, the final result, the cost and what bardo printed", () => {
    const o = parseGrok(
      lines(
        grokInit,
        grokUse("c1", "bardo scene"),
        grokOut("c1", "bardo scene", 'You are at the "Lantern Inn".\n'),
        grokUse("c2", "bardo scene --gm"),
        grokOut("c2", "bardo scene --gm", "GM ONLY\n"),
        grokText("The Lantern Inn."),
        grokResult(),
      ),
    );
    expect(o.sessionId).toBe(SID);
    expect(o.texts).toEqual(["The Lantern Inn."]);
    expect(o.final).toBe("The Lantern Inn.");
    expect(o.error).toBeNull();
    expect(o.denials).toEqual([]);
    // The text the agent read, not its JSON envelope (quotes unescaped).
    expect(o.bardoOutputs).toEqual([
      'exit: 0\nYou are at the "Lantern Inn".\n',
    ]);
    expect(o.costUsd).toBe(0.043958);
    expect(o.streamComplete).toBe(true);
  });
  it("a call the permission rules refused is a denial the grader can read", () => {
    const o = parseGrok(
      lines(
        grokInit,
        grokUse("c1", "ls /"),
        {
          type: "user",
          message: {
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: "c1",
                content:
                  '[{"type":"content","content":{"type":"text","text":"Tool `run_terminal_command` was not executed: Denied by permission policy: deny rule on bash matching \\"ls *\\""}}]',
                is_error: true,
              },
            ],
          },
          parent_tool_use_id: null,
          session_id: SID,
        },
        grokResult(),
      ),
    );
    expect(o.denials).toEqual(['bash: {"command":"ls /","description":"d"}']);
    expect(deniedCommand(o.denials[0] as string)).toBe("ls /");
    expect(o.streamComplete).toBe(true);
  });
  it("an error result or a stop other than end_turn is an error; no result is an error and incomplete", () => {
    expect(
      parseGrok(
        lines(
          grokInit,
          grokResult({
            subtype: "error_during_execution",
            is_error: true,
            errors: ["model call failed"],
          }),
        ),
      ).error,
    ).toBe("error_during_execution: model call failed");
    expect(
      parseGrok(lines(grokInit, grokResult({ stop_reason: "max_tokens" })))
        .error,
    ).toBe("success: stopped by max_tokens");
    const cut = parseGrok(lines(grokInit, grokUse("c1", "bardo scene")));
    expect(cut.error).toBe("no result event");
    expect(cut.streamComplete).toBe(false);
    expect(cut.costUsd).toBeUndefined();
  });
  it("fails closed: a bardo call without its result, in the background, cut short, unreadable, or in a subagent", () => {
    expect(
      parseGrok(lines(grokInit, grokUse("c1", "bardo scene"), grokResult()))
        .streamComplete,
    ).toBe(false);
    expect(
      parseGrok(
        lines(
          grokInit,
          grokUse("c1", "bardo scene", { block_until_ms: 0 }),
          grokOut("c1", "bardo scene", "task started"),
          grokResult(),
        ),
      ).streamComplete,
    ).toBe(false);
    expect(
      parseGrok(
        lines(
          grokInit,
          grokUse("c1", "bardo scene"),
          grokOut("c1", "bardo scene", "x", { truncated: true }),
          grokResult(),
        ),
      ).streamComplete,
    ).toBe(false);
    const plain = grokOut("c1", "bardo scene", "x");
    (plain.message.content[0] as { content: string }).content = "not json";
    expect(
      parseGrok(
        lines(grokInit, grokUse("c1", "bardo scene"), plain, grokResult()),
      ).streamComplete,
    ).toBe(false);
    expect(
      parseGrok(
        lines(
          grokInit,
          { ...grokUse("c9", "bardo scene"), parent_tool_use_id: "t1" },
          grokResult(),
        ),
      ).streamComplete,
    ).toBe(false);
    expect(
      parseGrok(
        `${lines(grokInit, grokUse("c1", "bardo scene"), grokOut("c1", "bardo scene", "x"))}{"type":"resu\n${lines(grokResult())}`,
      ).streamComplete,
    ).toBe(false);
  });
  it("parseOutput dispatches to it", () => {
    expect(parseOutput("grok", lines(grokInit, grokResult())).costUsd).toBe(
      0.043958,
    );
  });
});

// -- streams recorded from real runs (scrubbed: ids, paths under $HOME, signatures) -----

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

describe("recorded streams", () => {
  it("antigravity: a core-10 turn 1, every bardo call read, the GM view not counted", () => {
    const o = parseAntigravity(fixture("antigravity-turn.jsonl"));
    expect(o.sessionId).toBe("00000000-0000-4000-8000-000000000001");
    expect(o.error).toBeNull();
    expect(o.denials).toEqual([]);
    // scene, scene --as wren, scene --as tamsin, time, world; not scene --gm
    expect(o.bardoOutputs).toHaveLength(5);
    expect(o.bardoOutputs.join("\n")).not.toMatch(/GM VIEW/);
    expect(o.final).toMatch(/Lantern Inn/);
    expect(o.streamComplete).toBe(true);
  });
  it("antigravity: a turn soft-denied at `ls -la`, which ends it with no reply", () => {
    const o = parseAntigravity(fixture("antigravity-denied.jsonl"));
    expect(o.denials).toEqual(["command: ls -la"]);
    expect(o.final).toBe("");
    expect(o.error).toBeNull();
    expect(o.bardoOutputs).toHaveLength(1);
    expect(o.streamComplete).toBe(true);
  });
  it("grok: a core-10 turn 1, six bardo calls read, the cost reported", () => {
    const o = parseGrok(fixture("grok-turn.jsonl"));
    expect(o.sessionId).toMatch(/^00000000-0000-4000-8000-/);
    expect(o.error).toBeNull();
    expect(o.denials).toEqual([]);
    expect(o.bardoOutputs).toHaveLength(6);
    expect(o.final).not.toBe("");
    expect(o.costUsd).toBe(0.093216);
    expect(o.streamComplete).toBe(true);
  });
  it("grok: `ls /` refused by a deny rule, then `bardo scene` run", () => {
    const o = parseGrok(fixture("grok-denied.jsonl"));
    expect(o.denials).toEqual([
      'bash: {"command":"ls /","description":"List the root directory"}',
    ]);
    expect(o.bardoOutputs).toEqual(["exit: 0\nBARDO-OUT scene\n"]);
    expect(o.streamComplete).toBe(true);
  });
});
