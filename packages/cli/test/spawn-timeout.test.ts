// A synchronous spawn blocks the worker, so vitest's own timeout cannot fire while it waits: a
// test that runs the bin with spawnSync must give it a timeout of its own, or a hung bin hangs
// the run (review m10-fixes-9 P3-5).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { spawnBounded } from "./helpers.ts";

describe("spawning the bin in a test", () => {
  it("spawnBounded kills a child that outlives its timeout, and says so", () => {
    const began = Date.now();
    const r = spawnBounded(
      process.execPath,
      ["-e", "setInterval(() => {}, 1000)"],
      {},
      300,
    );
    expect(r.signal).toBe("SIGTERM");
    expect((r.error as NodeJS.ErrnoException | undefined)?.code).toBe(
      "ETIMEDOUT",
    );
    expect(Date.now() - began).toBeLessThan(10_000);
  });
  it("the README and bin tests spawn only through it", () => {
    for (const file of ["readme.test.ts", "bin.test.ts"]) {
      const src = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(src, file).not.toMatch(/\bspawnSync\(/);
      expect(src, file).toMatch(/spawnBounded\(/);
    }
  });
});
