import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { bardoWritten, bardoWrote, type EventLine } from "../src/index.ts";

const PATHS = ["story/limits.md", "story/players.md", "npcs/a.md", "x.md"];
const hash = fc.option(fc.constantFrom("h1", "h2", "h3"), { nil: null });
/** Event logs in any order, each event writing, removing or just recording some of PATHS. */
const logs = fc
  .array(
    fc.array(
      fc.record({ path: fc.constantFrom(...PATHS), before: hash, after: hash }),
      { maxLength: 4 },
    ),
    { maxLength: 30 },
  )
  .chain((files) =>
    fc
      .shuffledSubarray(
        files.map((_, i) => i + 1),
        { minLength: files.length, maxLength: files.length },
      )
      .map((seqs) =>
        files.map(
          (f, i) => ({ seq: seqs[i], files: f }) as unknown as EventLine,
        ),
      ),
  );

/** The rule as it was, one file at a time: the last event that changed it left it there. */
const reference = (events: readonly EventLine[], path: string) => {
  let wrote = false;
  for (const e of [...events].sort((a, b) => a.seq - b.seq))
    for (const f of e.files)
      if (f.path === path && f.before !== f.after) wrote = f.after !== null;
  return wrote;
};

describe("bardoWritten", () => {
  it("holds exactly the files the per-file rule calls Bardo's (property)", () => {
    fc.assert(
      fc.property(logs, (events) => {
        const all = bardoWritten(events);
        for (const p of PATHS) {
          expect(all.has(p), p).toBe(reference(events, p));
          expect(bardoWrote(events, p), p).toBe(reference(events, p));
        }
        expect([...all].every((p) => PATHS.includes(p))).toBe(true);
      }),
      { numRuns: 500 },
    );
  });
});
