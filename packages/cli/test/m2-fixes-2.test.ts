// Regression tests for the second M2 review (m2-codex-r2.md) that are not leak scans: those
// are in leaks-all.test.ts. In-process runs only, so no child process is left behind.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample, lines } from "./helpers.ts";

const made: string[] = [];
const campaign = () => {
  const d = copyExample();
  made.push(join(d, ".."));
  return d;
};
afterAll(() => {
  for (const d of made) cleanup(d);
});
const edit = (dir: string, file: string, from: string, to: string) => {
  const p = join(dir, file);
  const t = readFileSync(p, "utf8");
  if (!t.includes(from)) throw new Error(`${file} lacks ${from}`);
  writeFileSync(p, t.replace(from, to));
};
void edit;
void lines;

/** Runs bardo in this process with the test seam BARDO_TEST_FAULT=<step> set. */
const withFault = async (step: string, dir: string, ...args: string[]) => {
  const saved = {
    t: process.env.BARDO_TESTING,
    f: process.env.BARDO_TEST_FAULT,
  };
  process.env.BARDO_TESTING = "1";
  process.env.BARDO_TEST_FAULT = step;
  try {
    return await bardoIn(dir, ...args);
  } finally {
    if (saved.t === undefined) delete process.env.BARDO_TESTING;
    else process.env.BARDO_TESTING = saved.t;
    if (saved.f === undefined) delete process.env.BARDO_TEST_FAULT;
    else process.env.BARDO_TEST_FAULT = saved.f;
  }
};

describe("review r2 R6: output that fails after a commit", () => {
  it("is reported as recorded, so a retry does not advance a fight twice", async () => {
    const dir = campaign();
    const start = await bardoIn(
      dir,
      "fight",
      "start",
      "wren",
      "hollis",
      "--json",
    );
    expect(start.json?.ok).toBe(true);
    // An agent that retries what failed: once with the render fault, again without it.
    let r = await withFault("render", dir, "fight", "turn", "--json");
    const first = r.json as {
      ok: boolean;
      revision: number;
      warnings: { code: string; message: string }[];
    };
    if (!r.json?.ok) r = await bardoIn(dir, "fight", "turn", "--json");
    expect(first.ok).toBe(true);
    expect(first.revision).toBe((start.json?.revision as number) + 1);
    expect(first.warnings.map((w) => w.code)).toEqual(["OUTPUT_FAILED"]);
    expect(first.warnings[0]?.message).toMatch(/Do not run the command again/);
    const status = await bardoIn(dir, "fight", "--json");
    expect(status.json?.data).toMatchObject({ turns: 1, round: 1 });
    // Text too: an acknowledgement, exit 0, never INTERNAL.
    const text = await withFault("render", dir, "fight", "turn");
    expect(text.code).toBe(0);
    expect(text.stdout).toMatch(/Recorded \(event \d+\)/);
    expect(text.stderr).not.toMatch(/error INTERNAL/);
    expect((await bardoIn(dir, "fight", "--json")).json?.data).toMatchObject({
      turns: 2,
    });
  });

  it("a read whose output fails is still an error", async () => {
    const dir = campaign();
    const r = await withFault("render", dir, "time", "--json");
    expect(r.json?.ok).toBe(false);
    expect(r.json?.error).toMatchObject({ code: "INTERNAL" });
  });
});
