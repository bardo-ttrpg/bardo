// Vitest scales no timeout a test gives itself: only the default (vitest.config.ts) grows with
// SLOW. A test's own timeout that does not grow too passed 30 or 60 s on slow Windows runners
// (#19, #22, #23), so every one is a multiple of SLOW.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const PACKAGES = fileURLToPath(new URL("../../", import.meta.url));
const testFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? e.name === "node_modules" || e.name === "fixtures"
        ? []
        : testFiles(join(dir, e.name))
      : e.name.endsWith(".test.ts")
        ? [join(dir, e.name)]
        : [],
  );

describe("test timeouts", () => {
  it("every timeout a test gives itself grows with SLOW", () => {
    const files = ["cli", "mcp"].flatMap((p) =>
      testFiles(join(PACKAGES, p, "test")),
    );
    expect(files.length).toBeGreaterThan(100);
    const bare = files.flatMap((f) =>
      [
        ...readFileSync(f, "utf8").matchAll(
          /\}, [0-9][0-9_]*\);|timeout: [0-9][0-9_]*(?![0-9_]| \* SLOW)/g,
        ),
      ].map((m) => `${f.slice(PACKAGES.length)}: ${m[0].replace(/\s+/g, " ")}`),
    );
    expect(bare).toEqual([]);
  });
});
