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
    testTimeout: 5_000 * SLOW,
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
