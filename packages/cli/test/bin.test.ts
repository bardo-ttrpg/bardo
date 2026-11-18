// Runs the built bin (pnpm build first; `pnpm check` does). The help snapshot fails when an
// effect/cli upgrade changes what users and agents see, so API drift is noticed.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import pkg from "../package.json" with { type: "json" };

const bin = fileURLToPath(new URL("../dist/bardo.mjs", import.meta.url));
const run = (...args: string[]) =>
  spawnSync(process.execPath, [bin, ...args], { encoding: "utf8" });

describe.skipIf(!existsSync(bin))("bardo bin", () => {
  it("prints its version", () => {
    const out = run("--version");
    expect(out.status).toBe(0);
    expect(out.stdout.trim()).toBe(`bardo v${pkg.version}`);
  });

  it("keeps a stable help text", () => {
    const out = run("--help");
    expect(out.status).toBe(0);
    expect(out.stdout).toMatchSnapshot();
  });
});
