import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";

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
    // Each test starts many bardo processes; more workers than cores (CI runners have 2 to 4)
    // slows every test past its timeout.
    maxWorkers: Math.max(1, Math.min(8, availableParallelism() - 1)),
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
