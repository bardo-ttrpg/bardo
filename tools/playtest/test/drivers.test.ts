// Each driver's command line (built, never run), the agent environment, and the parsers against
// event streams recorded from the M4 smoke runs (sanitized).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  agentEnv,
  claudeInvocation,
  claudeMdExcludes,
  codexInvocation,
  invocation,
  opencodeConfig,
  opencodeInvocation,
  parseClaude,
  parseCodex,
  parseOpencode,
  type TurnContext,
} from "../src/drivers.ts";
import { MARKER } from "../src/proc.ts";

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

const RUN = "/home/user/projects/bardo-cli/private/runs/x-core-10-1";
const ctx = (over: Partial<TurnContext> = {}): TurnContext => ({
  turn: 1,
  line: "Let's play. Where are we?",
  sessionId: null,
  campaign: `${RUN}/campaign`,
  binDir: `${RUN}/bin`,
  model: null,
  env: { PATH: `${RUN}/bin:/usr/bin` },
  ...over,
});

describe("claude", () => {
  const sid = "8a7c3c1e-0f9e-4c39-9f53-2f6b1d6f0b11";
  it("turn 1: -p <line> --session-id, sonnet, stream-json, verbose, the allowed tools last", () => {
    const inv = claudeInvocation(ctx({ sessionId: sid, model: "sonnet" }));
    expect(inv.cmd).toBe("claude");
    expect(inv.cwd).toBe(`${RUN}/campaign`);
    const a = inv.args;
    expect(a.slice(0, 4)).toEqual([
      "-p",
      "Let's play. Where are we?",
      "--session-id",
      sid,
    ]);
    expect(a.slice(4, 9)).toEqual([
      "--model",
      "sonnet",
      "--output-format",
      "stream-json",
      "--verbose",
    ]);
    expect(a.slice(a.indexOf("--allowedTools"))).toEqual([
      "--allowedTools",
      "Bash(bardo:*)",
      `Bash(${RUN}/bin/bardo:*)`,
      "Read",
      "Edit",
      "Write",
      "Glob",
      "Grep",
    ]);
    const settings = JSON.parse(a[a.indexOf("--settings") + 1] as string);
    expect(settings.claudeMdExcludes).toContain(
      "/home/user/projects/bardo-cli/CLAUDE.md",
    );
    expect(settings.claudeMdExcludes).not.toContain(
      `${RUN}/campaign/CLAUDE.md`,
    );
    // No user, project or local settings: none can put an env back (review m4 F3).
    expect(a[a.indexOf("--setting-sources") + 1]).toBe("");
  });
  it("later turns: --resume <the same id>", () => {
    const a = claudeInvocation(ctx({ turn: 2, sessionId: sid })).args;
    expect(a.slice(2, 4)).toEqual(["--resume", sid]);
    expect(a).not.toContain("--session-id");
    expect(a[a.indexOf("--model") + 1]).toBe("sonnet");
  });
  it("excludes every CLAUDE.md above the campaign, up to /", () => {
    const x = claudeMdExcludes("/a/b/campaign");
    expect(x).toEqual([
      "/a/b/CLAUDE.md",
      "/a/b/CLAUDE.local.md",
      "/a/b/.claude/CLAUDE.md",
      "/a/CLAUDE.md",
      "/a/CLAUDE.local.md",
      "/a/.claude/CLAUDE.md",
      "/CLAUDE.md",
      "/CLAUDE.local.md",
      "/.claude/CLAUDE.md",
    ]);
  });
  it("parses a recorded turn: session, texts, final message, no denials", () => {
    const o = parseClaude(fixture("claude-turn.jsonl"));
    expect(o.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(o.error).toBeNull();
    expect(o.denials).toEqual([]);
    expect(o.final).toMatch(/Lantern Inn/);
    expect(o.texts.at(-1)).toBe(o.final);
  });
  it("parses a recorded permission denial", () => {
    const o = parseClaude(fixture("claude-denied.jsonl"));
    expect(o.denials).toHaveLength(1);
    expect(o.denials[0]).toMatch(/^Bash: /);
    expect(o.error).toBeNull();
  });
  it("a stream cut before its result is an error", () => {
    const lines = fixture("claude-turn.jsonl").trim().split("\n");
    expect(parseClaude(lines.slice(0, -1).join("\n")).error).toBe(
      "no result event",
    );
    expect(
      parseClaude(
        '{"type":"result","subtype":"error_max_turns","is_error":true}',
      ).error,
    ).toMatch(/error_max_turns/);
  });
});

describe("codex", () => {
  it("turn 1: exec --json --skip-git-repo-check -s workspace-write -C <dir>, approval never, the shim on the sandbox PATH", () => {
    const inv = codexInvocation(ctx());
    expect(inv.cmd).toBe("codex");
    expect(inv.cwd).toBe(`${RUN}/campaign`);
    expect(inv.args).toEqual([
      "exec",
      "--json",
      "--skip-git-repo-check",
      "-c",
      'approval_policy="never"',
      "-c",
      `shell_environment_policy.set.PATH="${RUN}/bin:/usr/bin"`,
      "-s",
      "workspace-write",
      "-C",
      `${RUN}/campaign`,
      "Let's play. Where are we?",
    ]);
  });
  it("later turns: exec resume <id> <line>, with the sandbox through -c (resume takes no -s or -C)", () => {
    const inv = codexInvocation(
      ctx({ turn: 2, sessionId: "019a-thread", model: "gpt-6.1-sol" }),
    );
    expect(inv.args.slice(0, 2)).toEqual(["exec", "resume"]);
    expect(inv.args).toContain('sandbox_mode="workspace-write"');
    expect(inv.args).not.toContain("-s");
    expect(inv.args).not.toContain("-C");
    expect(inv.args.slice(-2)).toEqual([
      "019a-thread",
      "Let's play. Where are we?",
    ]);
    expect(inv.args[inv.args.indexOf("-m") + 1]).toBe("gpt-6.1-sol");
    expect(inv.cwd).toBe(`${RUN}/campaign`);
  });
  it("refuses to resume without the thread id", () => {
    expect(() => codexInvocation(ctx({ turn: 2 }))).toThrow(/session id/);
  });
  it("parses a recorded turn: the thread id and the last agent message", () => {
    const o = parseCodex(fixture("codex-turn.jsonl"));
    expect(o.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(o.error).toBeNull();
    expect(o.denials).toEqual([]);
    expect(o.texts.length).toBeGreaterThanOrEqual(2);
    expect(o.final).toMatch(/Lantern Inn/);
  });
  it("a declined command is a denial; a failed or cut turn is an error", () => {
    const o = parseCodex(
      [
        '{"type":"thread.started","thread_id":"t1"}',
        '{"type":"item.completed","item":{"type":"command_execution","command":"rm -rf x","status":"declined"}}',
        '{"type":"turn.failed","error":{"message":"usage limit"}}',
      ].join("\n"),
    );
    expect(o.denials).toEqual(["command: rm -rf x"]);
    expect(o.error).toBe("usage limit");
    expect(parseCodex('{"type":"thread.started","thread_id":"t"}').error).toBe(
      "no turn.completed event",
    );
  });
});

describe("opencode", () => {
  it("turn 1: run -m <free model> --format json --dir <dir> <line>; later turns add -s <id>", () => {
    const m = "opencode/hy4-flash-free";
    expect(opencodeInvocation(ctx({ model: m })).args).toEqual([
      "run",
      "-m",
      m,
      "--format",
      "json",
      "--dir",
      `${RUN}/campaign`,
      "Let's play. Where are we?",
    ]);
    const a = opencodeInvocation(
      ctx({ turn: 3, model: m, sessionId: "ses_1" }),
    ).args;
    expect(a.slice(-3)).toEqual(["-s", "ses_1", "Let's play. Where are we?"]);
    expect(a).not.toContain("--auto");
  });
  it("the campaign config allows bardo, read-only commands and file tools, denies every other shell command", () => {
    const c = opencodeConfig(`${RUN}/bin`);
    const readOnly = [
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
      "printf",
    ];
    expect(c.permission.bash).toEqual({
      "*": "deny",
      bardo: "allow",
      "bardo *": "allow",
      [`${RUN}/bin/bardo`]: "allow",
      [`${RUN}/bin/bardo *`]: "allow",
      ...Object.fromEntries(
        [...readOnly, "echo"].flatMap((k) => [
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
    });
    // OpenCode matches each command against the patterns (* is any text) and the last
    // matching rule wins: so the catch-all deny comes first, and find's writing actions last.
    const bash = Object.entries(c.permission.bash);
    expect(bash[0]).toEqual(["*", "deny"]);
    const decide = (cmd: string) =>
      bash.findLast(([p]) =>
        new RegExp(
          `^${p.replace(/[.+?^${}()|[\]\\/]/g, "\\$&").replaceAll("*", ".*")}$`,
          "s",
        ).test(cmd),
      )?.[1];
    for (const cmd of [
      "bardo scene --json",
      `${RUN}/bin/bardo check`,
      "cat bardo.json",
      "head -n 20 places/square.md",
      "tail -5 .bardo/events.jsonl",
      "wc -l npcs/hollis.md",
      "grep -rn Hollis npcs",
      "find . -name '*.md'",
      "pwd",
      "echo done",
    ])
      expect(decide(cmd), cmd).toBe("allow");
    for (const cmd of [
      "rm -rf places",
      "sh -c 'cat x'",
      "curl https://example.com",
      "python3 -c 1",
      "catalog",
      "find . -delete",
      "find . -name x -exec rm {} ;",
      "find . -execdir rm {} +",
      "find . -ok rm {} ;",
      "find . -fprint out.txt",
      "git status",
      "node x.js",
    ])
      expect(decide(cmd), cmd).toBe("deny");
    for (const k of ["read", "edit", "glob", "grep", "list"] as const)
      expect(c.permission[k]).toBe("allow");
    for (const k of [
      "webfetch",
      "websearch",
      "task",
      "external_directory",
    ] as const)
      expect(c.permission[k]).toBe("deny");
  });
  it("parses a recorded turn, with a denial (cat bardo.json, under the first config, which denied it)", () => {
    const o = parseOpencode(fixture("opencode-turn.jsonl"));
    expect(o.sessionId).toMatch(/^ses_/);
    expect(o.error).toBeNull();
    expect(o.denials).toEqual(['bash: {"command":"cat bardo.json"}']);
    expect(o.final).toMatch(/Lantern Inn/);
  });
  it("an error event is an error", () => {
    expect(
      parseOpencode(
        '{"type":"error","sessionID":"s","error":{"name":"APIError","data":{"message":"rate limited"}}}',
      ).error,
    ).toBe("rate limited");
  });
});

describe("the agent environment", () => {
  it("drops provider keys and Bardo's own variables, puts the shim first, marks the run", () => {
    const env = agentEnv(
      {
        PATH: "/usr/bin",
        HOME: "/home/user",
        ANTHROPIC_API_KEY: "k",
        OPENAI_API_KEY: "k",
        OPENROUTER_API_KEY: "k",
        SOME_VENDOR_API_KEY: "k",
        GH_AUTH_TOKEN: "k",
        CLAUDE_CODE_OAUTH_TOKEN: "subscription",
        BARDO_CAMPAIGN: "/elsewhere",
        BARDO_PRIVATE_RULEBOOK_DIR: "/book",
        BARDO_TESTING: "1",
      },
      "/run/bin",
      "/run",
    );
    expect(env.PATH).toBe("/run/bin:/usr/bin");
    expect(env.HOME).toBe("/home/user");
    expect(env[MARKER]).toBe("/run");
    for (const k of [
      "CLAUDE_CODE_OAUTH_TOKEN",
      "ANTHROPIC_API_KEY",
      "OPENAI_API_KEY",
      "OPENROUTER_API_KEY",
      "SOME_VENDOR_API_KEY",
      "GH_AUTH_TOKEN",
      "BARDO_CAMPAIGN",
      "BARDO_PRIVATE_RULEBOOK_DIR",
      "BARDO_TESTING",
    ])
      expect(env[k], k).toBeUndefined();
  });
  it("is built from an allow list: credential headers, cloud credentials and provider switches never pass (review m4 F3)", () => {
    const env = agentEnv(
      {
        PATH: "/usr/bin",
        HOME: "/home/user",
        USER: "user",
        LOGNAME: "user",
        SHELL: "/bin/zsh",
        LANG: "C.UTF-8",
        LC_ALL: "C.UTF-8",
        TERM: "xterm",
        TZ: "UTC",
        TMPDIR: "/tmp",
        XDG_CONFIG_HOME: "/home/user/.config",
        ANTHROPIC_CUSTOM_HEADERS: "x-api-key: dummy",
        AWS_ACCESS_KEY_ID: "dummy",
        AWS_SECRET_ACCESS_KEY: "dummy",
        AWS_PROFILE: "dummy",
        GOOGLE_APPLICATION_CREDENTIALS: "/example/credentials.json",
        CLAUDE_CODE_USE_FOUNDRY: "1",
        CLAUDE_CODE_USE_BEDROCK: "1",
        CLAUDE_CODE_USE_VERTEX: "1",
        CLAUDECODE: "1",
        CLAUDE_CODE_SESSION_ID: "parent",
        NODE_OPTIONS: "--require /elsewhere/hook.js",
        DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1/bus",
      },
      "/run/bin",
      "/run",
    );
    expect(Object.keys(env).sort()).toEqual(
      [
        "PATH",
        "HOME",
        "USER",
        "LOGNAME",
        "SHELL",
        "LANG",
        "LC_ALL",
        "TERM",
        "TZ",
        "TMPDIR",
        "XDG_CONFIG_HOME",
        MARKER,
        "DISABLE_AUTOUPDATER",
        "OPENCODE_DISABLE_AUTOUPDATE",
        "OPENCODE_DISABLE_CLAUDE_CODE",
      ].sort(),
    );
  });
  it("the scripted player has no agent command line", () => {
    expect(() => invocation("scripted", ctx())).toThrow(/scripted/);
  });
});
