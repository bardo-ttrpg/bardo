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
  return r.stdout + r.stderr;
};

describe("the lint", () => {
  // The tests and the release build these folders. With warnings as errors, a file there (the
  // bundled MCP server is over Biome's 1 MiB cap) failed the next local pnpm check.
  it.each(["packages/mcp/build", "packages/cli/build"])(
    "skips %s, as git does",
    (dir) => {
      expect(lint(`${dir}/built.mjs`)).toContain("is ignored");
    },
  );
  it("still lints the sources beside them", () => {
    expect(lint("packages/mcp/src/built.mjs")).not.toContain("is ignored");
  });
});
