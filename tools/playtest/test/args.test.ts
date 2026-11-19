import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DEFAULT_MODELS, parseOptions } from "../src/args.ts";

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
      /claude\|codex\|opencode\|scripted/,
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
