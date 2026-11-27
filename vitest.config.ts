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
    maxWorkers: 8,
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
