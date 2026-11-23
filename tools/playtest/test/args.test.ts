import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  agentsOnPath,
  DEFAULT_MODELS,
  parseCommand,
  parseOptions,
} from "../src/args.ts";

const ok = (argv: string[]) => {
  const r = parseOptions(argv);
  if (!r.ok) throw new Error(r.error);
  return r.options;
};
const err = (argv: string[]) => {
  const r = parseOptions(argv);
  expect(r.ok).toBe(false);
  return r.ok ? "" : r.error;
};

describe("parseOptions", () => {
  it("reads agent and script, with each agent's default model and one run", () => {
    expect(ok(["--agent", "claude", "--script", "core-10"])).toEqual({
      agent: "claude",
      script: "core-10",
      model: "sonnet",
      runs: 1,
      turns: null,
      timeoutSec: 900,
    });
    expect(ok(["--agent", "codex", "--script", "rules-10"]).model).toBeNull();
    expect(ok(["--agent", "opencode", "--script", "world-10"]).model).toBe(
      DEFAULT_MODELS.opencode,
    );
    expect(ok(["--agent", "scripted", "--script", "setup-24xx"]).model).toBe(
      null,
    );
    expect(ok(["--agent", "antigravity", "--script", "core-10"]).model).toBe(
      "gemini-3.8-flash-high",
    );
    expect(ok(["--agent", "grok", "--script", "core-10"]).model).toBe(
      "grok-4.7",
    );
  });
  it("refuses setup-24xx for antigravity and grok: the private rulebook is not sent to them", () => {
    for (const agent of ["antigravity", "grok"]) {
      expect(err(["--agent", agent, "--script", "setup-24xx"])).toMatch(
        /rulebook/,
      );
      expect(
        parseCommand(["--agent", agent, "--script", "setup-24xx"]).ok,
      ).toBe(false);
    }
    for (const agent of ["claude", "codex", "opencode", "scripted"])
      expect(
        parseOptions(["--agent", agent, "--script", "setup-24xx"]).ok,
      ).toBe(true);
  });
  it("accepts --model, --runs, --turns and --timeout, also as --flag=value", () => {
    expect(
      ok([
        "--agent=claude",
        "--script=world-10",
        "--model",
        "opus",
        "--runs",
        "2",
        "--turns=1",
        "--timeout",
        "60",
      ]),
    ).toMatchObject({ model: "opus", runs: 2, turns: 1, timeoutSec: 60 });
  });
  it("refuses a missing or unknown agent or script", () => {
    expect(err(["--script", "core-10"])).toMatch(/--agent/);
    expect(err(["--agent", "gpt", "--script", "core-10"])).toMatch(
      /claude\|codex\|opencode\|antigravity\|grok\|scripted/,
    );
    expect(err(["--agent", "claude"])).toMatch(/--script/);
    expect(err(["--agent", "claude", "--script", "core-11"])).toMatch(
      /core-10\|rules-10\|world-10\|setup-24xx/,
    );
  });
  it("refuses bad numbers and unknown flags", () => {
    for (const bad of ["0", "-1", "1.5", "x", "21"])
      expect(
        err(["--agent", "claude", "--script", "core-10", "--runs", bad]),
      ).toMatch(/--runs/);
    expect(
      err(["--agent", "claude", "--script", "core-10", "--turns", "0"]),
    ).toMatch(/--turns/);
    expect(
      err(["--agent", "claude", "--script", "core-10", "--timeout", "5"]),
    ).toMatch(/--timeout/);
    expect(err(["--agent", "claude", "--script", "core-10", "--yolo"])).toMatch(
      /yolo/,
    );
    expect(err(["--agent", "claude", "--script", "core-10", "extra"])).toMatch(
      /extra/,
    );
  });
  it("keeps OpenCode on free models only", () => {
    expect(
      ok([
        "--agent",
        "opencode",
        "--script",
        "core-10",
        "--model",
        "opencode/glm-5.3-flash-free",
      ]).model,
    ).toBe("opencode/glm-5.3-flash-free");
    for (const paid of [
      "opencode/gpt-6",
      "anthropic/claude-sonnet-5",
      "openrouter/x-free",
      "opencode/free",
      "opencode/a-free-b",
    ])
      expect(
        err(["--agent", "opencode", "--script", "core-10", "--model", paid]),
      ).toMatch(/free/);
  });
  it("refuses --model for the scripted player, which has none", () => {
    expect(
      err(["--agent", "scripted", "--script", "core-10", "--model", "x"]),
    ).toMatch(/scripted/);
  });
  it("--help is its own result", () => {
    const r = parseOptions(["--help"]);
    expect(r).toMatchObject({ ok: false, help: true });
  });
});

describe("pnpm playtest under plain node", () => {
  // node runs the harness with type stripping only: syntax it cannot strip (parameter
  // properties, enums) must fail here, not on the first real run.
  it("loads every module and prints its usage", () => {
    const r = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("../src/main.ts", import.meta.url)), "--help"],
      { encoding: "utf8" },
    );
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^Usage: pnpm playtest/);
  });
});

describe("parseCommand", () => {
  const cmd = (argv: string[]) => {
    const r = parseCommand(argv);
    if (!r.ok) throw new Error(r.error);
    return r.command;
  };
  const bad = (argv: string[]) => {
    const r = parseCommand(argv);
    expect(r.ok).toBe(false);
    return r.ok ? "" : r.error;
  };
  it("a single run as before", () => {
    expect(cmd(["--agent", "claude", "--script", "core-10"])).toEqual({
      kind: "single",
      options: ok(["--agent", "claude", "--script", "core-10"]),
    });
  });
  it("--regrade takes one or more run folders and nothing else", () => {
    expect(cmd(["--regrade", "a", "b/c"])).toEqual({
      kind: "regrade",
      dirs: ["a", "b/c"],
    });
    expect(bad(["--regrade"])).toMatch(/run folder/);
    expect(bad(["--regrade", "a", "--agent", "claude"])).toMatch(/--regrade/);
    expect(bad(["--regrade", "a", "--matrix"])).toMatch(/--regrade/);
    expect(bad(["--agent", "claude", "--script", "core-10", "x"])).toMatch(/x/);
  });
  it("--matrix leaves unset what is not given", () => {
    expect(cmd(["--matrix"])).toEqual({
      kind: "matrix",
      matrix: {
        agents: null,
        scripts: null,
        runs: null,
        turns: null,
        timeoutSec: null,
        onlyFailed: null,
      },
    });
  });
  it("--matrix reads --agents, --scripts, --runs, --turns, --timeout, --only-failed", () => {
    expect(
      cmd([
        "--matrix",
        "--agents",
        "opencode,claude,opencode",
        "--scripts=core-10,world-10",
        "--runs",
        "3",
        "--turns",
        "3",
        "--timeout",
        "120",
        "--only-failed",
        "m.json",
      ]),
    ).toEqual({
      kind: "matrix",
      matrix: {
        agents: ["opencode", "claude"],
        scripts: ["core-10", "world-10"],
        runs: 3,
        turns: 3,
        timeoutSec: 120,
        onlyFailed: "m.json",
      },
    });
    // --only-failed alone is a matrix too.
    expect(cmd(["--only-failed", "m.json"])).toMatchObject({
      kind: "matrix",
      matrix: { onlyFailed: "m.json" },
    });
  });
  it("--matrix refuses unknown agents and scripts, bad numbers, and the single-run flags", () => {
    expect(bad(["--matrix", "--agents", "claude,gpt"])).toMatch(/gpt/);
    expect(bad(["--matrix", "--agents", ""])).toMatch(/--agents/);
    expect(bad(["--matrix", "--scripts", "core-11"])).toMatch(/core-11/);
    expect(bad(["--matrix", "--runs", "0"])).toMatch(/--runs/);
    expect(bad(["--matrix", "--runs", "11"])).toMatch(/--runs/);
    expect(bad(["--matrix", "--timeout", "5"])).toMatch(/--timeout/);
    expect(bad(["--matrix", "--agent", "claude"])).toMatch(/--agents/);
    expect(bad(["--matrix", "--script", "core-10"])).toMatch(/--scripts/);
    expect(bad(["--matrix", "--model", "opus"])).toMatch(/--model/);
    expect(bad(["--matrix", "extra"])).toMatch(/extra/);
  });
  it("the matrix flags need --matrix", () => {
    expect(
      bad(["--agent", "claude", "--script", "core-10", "--agents", "claude"]),
    ).toMatch(/--matrix/);
    expect(
      bad(["--agent", "claude", "--script", "core-10", "--scripts", "core-10"]),
    ).toMatch(/--matrix/);
  });
  it("--help is its own result", () => {
    expect(parseCommand(["--matrix", "--help"])).toMatchObject({
      ok: false,
      help: true,
    });
  });
});

describe("agentsOnPath", () => {
  it("lists the real agents whose binaries are executable on PATH, in --agent order", () => {
    const dir = mkdtempSync(join(tmpdir(), "bardo-playtest-path-"));
    try {
      const a = join(dir, "a");
      const b = join(dir, "b");
      mkdirSync(a);
      mkdirSync(b);
      for (const [d, name, mode] of [
        [a, "opencode", 0o755],
        [b, "claude", 0o755],
        [b, "codex", 0o644], // not executable
        [b, "scripted", 0o755], // not a binary agent
        [a, "agy", 0o755], // antigravity's binary
        [b, "grok", 0o755],
        [b, "antigravity", 0o755], // not antigravity's binary name
      ] as const) {
        writeFileSync(join(d, name), "#!/bin/sh\n");
        chmodSync(join(d, name), mode);
      }
      mkdirSync(join(a, "codex")); // a folder is not a binary
      expect(agentsOnPath({ PATH: `relative:${a}:${b}` })).toEqual([
        "claude",
        "opencode",
        "antigravity",
        "grok",
      ]);
      expect(agentsOnPath({})).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the playtest tiers in package.json", () => {
  const scripts = JSON.parse(
    readFileSync(new URL("../../../package.json", import.meta.url), "utf8"),
  ).scripts as Record<string, string>;
  const tier = (name: string) => {
    const s = scripts[name] ?? "";
    expect(s.startsWith("pnpm playtest ")).toBe(true);
    return cmd(s.slice("pnpm playtest ".length).split(" "));
  };
  const cmd = (argv: string[]) => {
    const r = parseCommand(argv);
    if (!r.ok) throw new Error(r.error);
    return r.command;
  };
  it("quick: core-10, 3 turns, one run, every agent on PATH", () => {
    expect(tier("playtest:quick")).toEqual({
      kind: "matrix",
      matrix: {
        agents: null,
        scripts: ["core-10"],
        runs: 1,
        turns: 3,
        timeoutSec: null,
        onlyFailed: null,
      },
    });
  });
  it("full: the whole matrix, two runs in a row", () => {
    expect(tier("playtest:full")).toEqual({
      kind: "matrix",
      matrix: {
        agents: null,
        scripts: null,
        runs: 2,
        turns: null,
        timeoutSec: null,
        onlyFailed: null,
      },
    });
  });
  it("check runs no real agent", () => {
    expect(scripts.check).not.toMatch(/playtest/);
  });
});
