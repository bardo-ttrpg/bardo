import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { spawnBounded } from "./helpers.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const biome = `${root}node_modules/@biomejs/biome/bin/biome`;

describe("the lint", () => {
  // The tests and the release build these folders. With warnings as errors, a file there (the
  // bundled MCP server is over Biome's 1 MiB cap) failed the next local pnpm check.
  it.each(["packages/mcp/build", "packages/cli/build"])(
    "skips %s, as git does",
    (dir) => {
      const probe = `${root}${dir}/lint-probe`;
      mkdirSync(probe, { recursive: true });
      writeFileSync(`${probe}/built.mjs`, "debugger;\n");
      try {
        const r = spawnBounded(
          process.execPath,
          [biome, "lint", `${dir}/lint-probe`],
          { cwd: root },
        );
        expect(r.stdout + r.stderr).toContain(
          "These paths were provided but ignored",
        );
      } finally {
        rmSync(probe, { recursive: true, force: true });
      }
    },
  );
});
