// playRun's own guards, which hold before any folder, build or sandbox is touched, and the run's
// reported cost.
import { describe, expect, it } from "vitest";
import { playRun, runCost } from "../src/run.ts";
import { loadScript } from "../src/script.ts";

describe("playRun refuses the private rulebook for antigravity and grok", () => {
  for (const agent of ["antigravity", "grok"] as const)
    it(`${agent} setup-24xx: refused before the run folder is made`, async () => {
      await expect(
        playRun(
          {
            agent,
            script: "setup-24xx",
            model: "m",
            runs: 1,
            turns: null,
            timeoutSec: 60,
          },
          loadScript("setup-24xx"),
          // No runs folder, no rulebook, no bwrap: the refusal comes first.
          { PATH: "", HOME: "/nonexistent" },
        ),
      ).rejects.toThrow(/private rulebook is not sent/);
    });
});

describe("runCost", () => {
  it("sums the turns that reported a cost; null when none did", () => {
    expect(runCost([])).toBeNull();
    expect(runCost([{}, {}])).toBeNull();
    expect(runCost([{ costUsd: 0.1 }, {}, { costUsd: 0.2 }])).toBe(0.3);
    expect(runCost([{ costUsd: 0 }])).toBe(0);
  });
});
