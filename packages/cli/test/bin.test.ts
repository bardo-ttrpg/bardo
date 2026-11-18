// Runs the built bin (pnpm build first; `pnpm check` does). The help snapshot fails when an
// effect/cli upgrade changes what users and agents see, so API drift is noticed.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import pkg from "../package.json" with { type: "json" };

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
        revision: 2,
        data: { expr: "2d6+1" },
      });
      expect(out.data.total).toBeGreaterThanOrEqual(3);
      expect(out.data.total).toBeLessThanOrEqual(13);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
