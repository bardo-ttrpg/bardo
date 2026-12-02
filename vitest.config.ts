import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";
import { SLOW } from "./packages/cli/test/slow.ts";

export default defineConfig({
  test: {
    env: process.argv.includes("--coverage") ? { BARDO_COVERAGE: "1" } : {},
    // The playtest harness is Linux-only by design (bubblewrap, /proc, sh shims).
    include: [
      "packages/*/test/**/*.test.ts",
      ...(process.platform === "linux" ? ["tools/*/test/**/*.test.ts"] : []),
    ],
    // the noninterference properties' parts are checked together once they have all run
    globalSetup: ["packages/cli/test/noninterference/tallies.ts"],
    pool: "forks",
    // Many tests run dozens of commands, a second's work alone that passed 5 s on a loaded
    // runner (macOS in CI run 46957674472, Ubuntu in 46947375594). A timeout fails a hang.
    testTimeout: 15_000 * SLOW,
    hookTimeout: 10_000 * SLOW,
    // Each test starts many bardo processes; more workers than cores (CI runners have 3 or 4)
    // slows every test past its timeout.
    maxWorkers: Math.min(8, availableParallelism()),
    coverage: {
      provider: "v8",
      include: ["packages/*/src/**"],
      exclude: [
        "**/test/**",
        "**/*.test.ts",
        "**/dist/**",
        "tools/playtest/**",
      ],
      reporter: ["text-summary", "html"],
      reportsDirectory: "coverage",
    },
  },
});
