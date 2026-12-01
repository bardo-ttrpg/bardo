// Review m14 round 3 P3-3: undo decides the files of an event that runs the clock by the firings
// its sight shows (commands/undo.ts PASSES_TIME). Every event kind that writes what time passing
// writes (a fired consequence's journal, quest and knowledge) must be in that set, or the undo of
// its stand-in would read otherwise than the undo of time advance.
import { describe, expect, it } from "vitest";
import { PASSES_TIME } from "../src/commands/undo.ts";
import { EVENT_SPECS } from "../src/log/registry.ts";

describe("the events that run the clock", () => {
  it("are every kind that writes what a fired consequence writes", () => {
    const passing = new Set(
      EVENT_SPECS.filter(
        (k) =>
          k.writes !== "*" &&
          ["session-log", "quests", "knowledge"].every((w) =>
            (k.writes as readonly string[]).includes(w),
          ),
      ).map((k) => k.command),
    );
    for (const c of passing) expect(PASSES_TIME.has(c), c).toBe(true);
    // and the fight's turn, whose rounds may run the clock
    expect(PASSES_TIME.has("fight")).toBe(true);
  });
});
