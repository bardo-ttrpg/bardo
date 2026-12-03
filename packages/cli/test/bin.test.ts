// Runs the built bin (pnpm build first; `pnpm check` does). The help snapshot fails when an
// effect/cli upgrade changes what users and agents see, so API drift is noticed.
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import module from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SETUP_QUESTIONS } from "@bardo/core";
import { describe, expect, it } from "vitest";
import pkg from "../package.json" with { type: "json" };
import { answerIds, spawnBounded } from "./helpers.ts";
import { SLOW } from "./slow.ts";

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
const main = fileURLToPath(new URL("../dist/main.mjs", import.meta.url));
const run = (...args: string[]) =>
  spawnBounded(process.execPath, [bin, ...args]);

describe.skipIf(!existsSync(bin))("bardo bin", () => {
  it("prints its version", () => {
    const out = run("--version");
    expect(out.status).toBe(0);
    expect(out.stdout.trim()).toBe(`bardo v${pkg.version}`);
  });

  it.skipIf(!("enableCompileCache" in module))(
    "keeps Node's compile cache, so the next start is faster",
    () => {
      const tmp = mkdtempSync(join(tmpdir(), "bardo-cache-"));
      try {
        const env: NodeJS.ProcessEnv = {
          ...process.env,
          TMPDIR: tmp,
          TMP: tmp,
          TEMP: tmp,
        };
        delete env.NODE_COMPILE_CACHE;
        delete env.NODE_DISABLE_COMPILE_CACHE;
        const out = spawnBounded(process.execPath, [bin, "--version"], { env });
        expect(out.status, out.stderr).toBe(0);
        const cached = readdirSync(join(tmp, "node-compile-cache"), {
          recursive: true,
          withFileTypes: true,
        }).filter((e) => e.isFile());
        expect(cached.length).toBeGreaterThan(0);
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    },
  );

  it("leaves the test seams out", () => {
    const dir = mkdtempSync(join(tmpdir(), "bardo-seams-"));
    try {
      const env = {
        ...process.env,
        BARDO_TESTING: "1",
        BARDO_TEST_FAULT: "render",
      };
      const inDir = (...args: string[]) =>
        spawnBounded(process.execPath, [bin, ...args], { cwd: dir, env });
      expect(inDir("init", "--json").status).toBe(0);
      const time = inDir("time");
      expect(time.status, time.stderr).toBe(0);
      expect(readFileSync(main, "utf8")).not.toContain("BARDO_TESTING");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps a stable help text", () => {
    const out = run("--help");
    expect(out.status).toBe(0);
    expect(out.stdout).toMatchSnapshot();
  });

  it(
    "creates a campaign and rolls dice (smoke)",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "bardo-smoke-"));
      try {
        const init = spawnBounded(process.execPath, [bin, "init", "--json"], {
          cwd: dir,
        });
        expect(init.status, init.stderr).toBe(0);
        const inDir = (...args: string[]) =>
          spawnBounded(process.execPath, [bin, ...args], {
            cwd: dir,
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
        const roll = spawnBounded(
          process.execPath,
          [bin, "roll", "2d6+1", "--reason", "smoke", "--json"],
          {
            cwd: dir,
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
    },
    30_000 * SLOW,
  );

  it(
    "finds the campaign through BARDO_CAMPAIGN and reports usage errors with exit 1",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "bardo-env-"));
      try {
        expect(spawnBounded(process.execPath, [bin, "init", dir]).status).toBe(
          0,
        );
        const env = { ...process.env, BARDO_CAMPAIGN: dir };
        const scene = spawnBounded(process.execPath, [bin, "scene", "--json"], {
          cwd: tmpdir(),
          env,
        });
        expect(scene.status, scene.stdout).toBe(0);
        expect(JSON.parse(scene.stdout)).toMatchObject({
          ok: true,
          command: "scene",
        });
        const bad = spawnBounded(process.execPath, [bin, "roll", "--json"], {
          cwd: tmpdir(),
          env,
        });
        expect(bad.status).toBe(1);
        expect(JSON.parse(bad.stdout)).toMatchObject({
          ok: false,
          error: { code: "USAGE" },
        });
        const inEnv = (...args: string[]) =>
          spawnBounded(process.execPath, [bin, ...args], {
            cwd: tmpdir(),
            env,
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
        const help = spawnBounded(process.execPath, [bin, "roll", "--help"]);
        expect(help.status).toBe(0);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    30_000 * SLOW,
  );
});
