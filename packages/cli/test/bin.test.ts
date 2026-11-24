// Runs the built bin (pnpm build first; `pnpm check` does). The help snapshot fails when an
// effect/cli upgrade changes what users and agents see, so API drift is noticed.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SETUP_QUESTIONS } from "@bardo/core";
import { describe, expect, it } from "vitest";
import pkg from "../package.json" with { type: "json" };
import { answerIds } from "./helpers.ts";

// setup done needs a main quest as well as the answers.
const SMOKE_MAIN_QUEST = [
  "quest",
  "add",
  "Smoke",
  "--kind",
  "main",
  "--goal",
  "See the bin run.",
];
const SMOKE_MAIN_QUEST_EVENTS = 1;
const bin = fileURLToPath(new URL("../dist/bardo.mjs", import.meta.url));
const run = (...args: string[]) =>
  spawnSync(process.execPath, [bin, ...args], { encoding: "utf8" });

describe.skipIf(!existsSync(bin))("bardo bin", () => {
  it("prints its version", () => {
    const out = run("--version");
    expect(out.status).toBe(0);
    expect(out.stdout.trim()).toBe(`bardo v${pkg.version}`);
  });

  it("keeps a stable help text", () => {
    const out = run("--help");
    expect(out.status).toBe(0);
    expect(out.stdout).toMatchSnapshot();
  });

  it("creates a campaign and rolls dice (smoke)", () => {
    const dir = mkdtempSync(join(tmpdir(), "bardo-smoke-"));
    try {
      const init = spawnSync(process.execPath, [bin, "init", "--json"], {
        cwd: dir,
        encoding: "utf8",
      });
      expect(init.status, init.stderr).toBe(0);
      const inDir = (...args: string[]) =>
        spawnSync(process.execPath, [bin, ...args], {
          cwd: dir,
          encoding: "utf8",
        });
      const waiting = inDir("record", "Smoke rises.", "--json");
      expect(waiting.status).toBe(2);
      expect(JSON.parse(waiting.stdout).error.code).toBe("SETUP_PENDING");
      for (const q of SETUP_QUESTIONS)
        expect(
          inDir("setup", "answer", q.id, ...answerIds(q.id), "--you-decide")
            .status,
        ).toBe(0);
      expect(inDir(...SMOKE_MAIN_QUEST).status).toBe(0);
      expect(inDir("setup", "done").status).toBe(0);
      const roll = spawnSync(
        process.execPath,
        [bin, "roll", "2d6+1", "--reason", "smoke", "--json"],
        {
          cwd: dir,
          encoding: "utf8",
        },
      );
      expect(roll.status, roll.stderr).toBe(0);
      const out = JSON.parse(roll.stdout);
      expect(out).toMatchObject({
        ok: true,
        command: "roll",
        revision: SETUP_QUESTIONS.length + 3 + SMOKE_MAIN_QUEST_EVENTS,
        data: { expr: "2d6+1" },
      });
      expect(out.data.total).toBeGreaterThanOrEqual(3);
      expect(out.data.total).toBeLessThanOrEqual(13);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("finds the campaign through BARDO_CAMPAIGN and reports usage errors with exit 1", () => {
    const dir = mkdtempSync(join(tmpdir(), "bardo-env-"));
    try {
      expect(
        spawnSync(process.execPath, [bin, "init", dir], { encoding: "utf8" })
          .status,
      ).toBe(0);
      const env = { ...process.env, BARDO_CAMPAIGN: dir };
      const scene = spawnSync(process.execPath, [bin, "scene", "--json"], {
        cwd: tmpdir(),
        env,
        encoding: "utf8",
      });
      expect(scene.status, scene.stdout).toBe(0);
      expect(JSON.parse(scene.stdout)).toMatchObject({
        ok: true,
        command: "scene",
      });
      const bad = spawnSync(process.execPath, [bin, "roll", "--json"], {
        cwd: tmpdir(),
        env,
        encoding: "utf8",
      });
      expect(bad.status).toBe(1);
      expect(JSON.parse(bad.stdout)).toMatchObject({
        ok: false,
        error: { code: "USAGE" },
      });
      const inEnv = (...args: string[]) =>
        spawnSync(process.execPath, [bin, ...args], {
          cwd: tmpdir(),
          env,
          encoding: "utf8",
        });
      // In session zero, play waits whatever the dice say.
      expect(inEnv("record", "Smoke rises.").stderr).toContain(
        "error SETUP_PENDING",
      );
      for (const q of SETUP_QUESTIONS)
        expect(
          inEnv("setup", "answer", q.id, ...answerIds(q.id), "--you-decide")
            .status,
        ).toBe(0);
      expect(inEnv(...SMOKE_MAIN_QUEST).status).toBe(0);
      expect(inEnv("setup", "done").status).toBe(0);
      const text = inEnv("roll", "2x6");
      expect(text.status).toBe(1);
      expect(text.stderr).toContain("error BAD_DICE");
      const help = spawnSync(process.execPath, [bin, "roll", "--help"], {
        encoding: "utf8",
      });
      expect(help.status).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
