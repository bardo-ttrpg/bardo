// The README's quick start runs verbatim against the built bin: every command in its sh blocks,
// in order, from a fresh folder, each exiting 0 (review m6 P2-2).
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { BIN, cleanup, hasBin, spawnBounded, tempDir } from "./helpers.ts";

const README = fileURLToPath(new URL("../../../README.md", import.meta.url));
const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});

/** The command lines of the sh blocks between "## Quick start" and the next section. */
export const quickStart = (text: string) => {
  const start = text.indexOf("## Quick start");
  const end = text.indexOf("\n## ", start + 3);
  const section = text.slice(start, end < 0 ? undefined : end);
  return [...section.matchAll(/```sh\n([\s\S]*?)```/g)].flatMap((m) =>
    (m[1] ?? "").split("\n").filter((l) => l.trim() !== ""),
  );
};

/**
 * The quick start starts the bin about two dozen times, at 140 to 180 ms each alone and slower
 * beside the other test files: it tests what the README says, not how fast, so it has room.
 */
export const README_TIMEOUT = 60_000;

describe.skipIf(!hasBin() || process.platform === "win32")(
  "the README quick start",
  () => {
    it(
      "runs verbatim, every step exiting 0, the last a record",
      () => {
        const lines = quickStart(readFileSync(README, "utf8"));
        expect(lines.at(-1)).toMatch(/^bardo record /);
        expect(lines.some((l) => l.includes("bardo setup done"))).toBe(true);
        const root = tempDir();
        made.push(root);
        const bin = join(root, "bin");
        mkdirSync(bin);
        writeFileSync(
          join(bin, "bardo"),
          `#!/bin/sh\nexec "${process.execPath}" "${BIN}" "$@"\n`,
        );
        chmodSync(join(bin, "bardo"), 0o755);
        const script = ["set -e", ...lines].join("\n");
        // killed before vitest's own timeout, which cannot fire while a spawn blocks
        const r = spawnBounded(
          "sh",
          ["-c", script],
          {
            cwd: root,
            env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
          },
          README_TIMEOUT - 5_000,
        );
        expect(
          r.error,
          "the quick start did not finish in time",
        ).toBeUndefined();
        expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
        expect(r.stdout).toMatch(/Recorded ev-\d+ at The Lantern Inn/);
      },
      README_TIMEOUT,
    );
  },
);
