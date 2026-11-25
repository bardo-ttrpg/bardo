// A synchronous spawn blocks the worker, so vitest's own timeout cannot fire while it waits: a
// test that runs the bin with spawnSync must give it a timeout of its own, or a hung bin hangs
// the run (review m10-fixes-9 P3-5).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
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
  it("every test file spawns synchronously only through it, bardoBin and argv.test.ts included (review m10-fixes-10 P3-5)", () => {
    const here = fileURLToPath(new URL(".", import.meta.url));
    const files = readdirSync(here).filter((f) => f.endsWith(".ts"));
    expect(files).toContain("argv.test.ts");
    for (const file of files) {
      const src = readFileSync(join(here, file), "utf8");
      const calls = src.match(/\bspawnSync\(/g)?.length ?? 0;
      // helpers.ts defines spawnBounded, the one call with a timeout
      expect(calls, file).toBe(file === "helpers.ts" ? 1 : 0);
    }
    const helpers = readFileSync(join(here, "helpers.ts"), "utf8");
    const bin = helpers.slice(helpers.indexOf("export function bardoBin("));
    expect(bin.slice(0, bin.indexOf("\n}\n"))).toMatch(/spawnBounded\(/);
  });
});
