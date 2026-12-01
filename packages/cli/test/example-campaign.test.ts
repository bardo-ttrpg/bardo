// The example campaign examples/the-salt-road is built by tools/build-example.ts from Bardo's own
// commands, with the clock and dice fixed: building it again gives the committed copy, byte for
// byte. When a change to Bardo changes it, run pnpm gen:example and commit the result.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { cleanup, hasBin, spawnBounded, tempDir } from "./helpers.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const COMMITTED = join(ROOT, "examples/the-salt-road");
const TIMEOUT = 120_000;

const filesOf = (dir: string): Map<string, string> => {
  const out = new Map<string, string>();
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else
        out.set(
          relative(dir, p).split("\\").join("/"),
          readFileSync(p, "utf8"),
        );
    }
  };
  walk(dir);
  return out;
};

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});

describe.skipIf(!hasBin())("the example campaign", () => {
  it(
    "builds again to the committed copy, byte for byte",
    () => {
      const root = tempDir();
      made.push(root);
      const dir = join(root, "the-salt-road");
      const r = spawnBounded(
        process.execPath,
        [join(ROOT, "tools/build-example.ts"), dir],
        { cwd: ROOT },
        TIMEOUT - 5_000,
      );
      expect(r.error, "the build did not finish in time").toBeUndefined();
      expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
      const built = filesOf(dir);
      const committed = filesOf(COMMITTED);
      const hint = "run pnpm gen:example and commit examples/the-salt-road";
      expect([...built.keys()].sort(), hint).toEqual(
        [...committed.keys()]
          .filter((f) => !f.startsWith(".bardo/index/"))
          .sort(),
      );
      for (const [file, text] of built)
        expect(text, `${file}: ${hint}`).toBe(committed.get(file));
    },
    TIMEOUT,
  );
});
