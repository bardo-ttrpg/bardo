// The M12 NI40 run: a noninterference property that ran past its time kept rolling from the
// shared dice in its worker. A run whose test is over cannot run a command or draw the dice.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cleanup, lines } from "./helpers.ts";
import { Run } from "./noninterference/play.ts";

describe("a property that ran past its time", () => {
  let old: Run | null = null;
  it("makes a run", () => {
    old = new Run();
  });
  it("cannot run a command, or draw the dice, once its test is over", async () => {
    const r = old;
    if (r === null) throw new Error("no run");
    try {
      await expect(r.seed(1).run("late", ["roll", "1d6"])).rejects.toThrow(
        "ran past its time",
      );
      expect(lines(join(r.dir, ".bardo/events.jsonl"))).toEqual([]);
    } finally {
      cleanup(join(r.dir, ".."));
    }
  });
});
