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

describe("review r2 R5: each roll records whether a secret stat fed into it", () => {
  const secretWits = (dir: string) => {
    edit(dir, "characters/wren.md", "  wits: 2", "  wits: 9731");
    edit(
      dir,
      "characters/wren.md",
      "---\n\nA wiry",
      "secret:\n  wits: 9731\n---\n\nA wiry",
    );
  };
  it("in the dice log, for plain rolls, checks and initiative", async () => {
    const dir = campaign();
    secretWits(dir);
    await bardoIn(dir, "roll", "d2+WITS", "--who", "wren", "--reason", "A");
    await bardoIn(dir, "roll", "d2+GRIT", "--who", "wren", "--reason", "B");
    await bardoIn(dir, "roll", "d6", "--reason", "C");
    await bardoIn(
      dir,
      "fight",
      "start",
      "wren",
      "tamsin",
      "--initiative",
      "d6+WITS",
    );
    const dice = lines(join(dir, ".bardo/dice.jsonl"));
    expect(dice.map((d) => [d.reason, d.who, d.secretStat])).toEqual([
      ["A", "wren", true],
      ["B", "wren", false],
      ["C", null, false],
      ["initiative", "wren", true],
      ["initiative", "tamsin", false],
    ]);
  });
  // a number is never hidden by value (issue #67): an old line's total shows unless a stat the
  // roller now keeps secret fed into it (lens.hides)
  it("an old line without it is unknown: its total shows unless a secret stat fed into it", async () => {
    const dir = campaign();
    edit(
      dir,
      "characters/wren.md",
      "---\n\nA wiry",
      "secret:\n  debt: 12\n---\n\nA wiry",
    );
    await bardoIn(dir, "roll", "d2+WITS", "--who", "wren", "--reason", "Old");
    await bardoIn(
      dir,
      "roll",
      "d2>=1+11",
      "--who",
      "wren",
      "--reason",
      "Equal",
    );
    const p = join(dir, ".bardo/dice.jsonl");
    writeFileSync(
      p,
      readFileSync(p, "utf8").replace(/,"secretStat":(true|false)/g, ""),
    );
    const h = await bardoIn(dir, "history", "--rolls", "--json");
    const totals = (
      h.json as unknown as { data: { rolls: { total: unknown }[] } }
    ).data.rolls.map((r) => r.total);
    expect(typeof totals[0]).toBe("number"); // d2+2: no secret then or now
    expect(totals[1]).toBe(12); // equal to a secret number, but no secret stat fed into it
    expect((await bardoIn(dir, "check", "--json")).json?.ok).toBe(true);
  });
});
