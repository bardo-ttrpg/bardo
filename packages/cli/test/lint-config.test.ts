import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { spawnBounded } from "./helpers.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const biome = `${root}node_modules/@biomejs/biome/bin/biome`;

// Biome lints the text on stdin as if it were the file at that path. No file is written: the
// tests delete and rebuild packages/mcp/build while this runs.
const lint = (path: string) => {
  const r = spawnBounded(
    process.execPath,
    [biome, "lint", `--stdin-file-path=${path}`],
    { cwd: root, input: "debugger;\n" },
  );
  return { out: r.stdout + r.stderr, status: r.status };
};

describe("the lint", () => {
  // The tests and the release build these folders. With warnings as errors, a file there (the
  // bundled MCP server is over Biome's 1 MiB cap) failed the next local pnpm check.
  it.each(["packages/mcp/build", "packages/cli/build"])(
    "skips %s, as git does",
    (dir) => {
      expect(lint(`${dir}/built.mjs`)).toMatchObject({
        out: expect.stringContaining("is ignored"),
        status: 0,
      });
    },
  );
  it("still lints the sources beside them", () => {
    // Biome found the debugger statement: a Biome that never ran answers neither
    const r = lint("packages/mcp/src/built.mjs");
    expect(r.status).toBe(1);
    expect(r.out).toContain("The contents aren't fixed");
  });
});
