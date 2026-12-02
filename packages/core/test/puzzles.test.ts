// M14 part 3: puzzles in core: how an answer is compared, and that the solution is in no fact
// and no player line, whatever it is.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  decidePuzzleAdd,
  decidePuzzleAttempt,
  decidePuzzleHint,
} from "../src/commands/puzzle.ts";
import { isRefusal } from "../src/errors.ts";
import { defaultEngine, readableEngine } from "../src/state.ts";
import { puzzleAnswer, solves } from "../src/story/puzzles.ts";
import type { CommitContext } from "../src/world.ts";

const ctx = (seq: number, state = defaultEngine): CommitContext => ({
  seq,
  ts: "2026-11-26T00:00:00.000Z",
  today: "2026-11-26",
  minute: 0,
  state,
});
const world = { party: ["wren"], quests: [] };

describe("an answer", () => {
  it("is read in lower case, without accents, punctuation, spacing or a leading article", () => {
    expect(puzzleAnswer("  The Moon!  ")).toBe("moon");
    expect(puzzleAnswer("Ça, c'est l'été")).toBe("ca c est l ete");
    expect(puzzleAnswer("an echo")).toBe("echo");
    expect(solves({ solution: "a clock|the sundial" }, "SUNDIAL")).toBe(true);
    expect(solves({ solution: "moon" }, "moons")).toBe(false);
    expect(solves({ solution: "moon" }, "!!!")).toBe(false);
  });

  it("reads the same read twice, and a solution always solves itself (property)", () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1, maxLength: 40 }), (s) => {
        const once = puzzleAnswer(s);
        expect(puzzleAnswer(once)).toBe(once);
        if (once !== "" && !s.includes("|"))
          expect(solves({ solution: s }, s)).toBe(true);
      }),
      { numRuns: 500 },
    );
    // the property's counterexample (seed 60369862): two articles in a row
    expect(puzzleAnswer("A A A ")).toBe(puzzleAnswer(puzzleAnswer("A A A ")));
  });
});

describe("the solution", () => {
  const word = fc.stringMatching(/^[a-z]{4,12}$/);
  it("is in no fact, no output and no summary of add, hint and attempt, and state reads back (property)", () => {
    fc.assert(
      fc.property(word, word, (solution, tried) => {
        fc.pre(puzzleAnswer(tried) !== puzzleAnswer(solution));
        const add = decidePuzzleAdd(
          {
            id: "door",
            text: "What walks at night?",
            solution: `zz${solution}`,
            gm: false,
            quest: null,
            step: null,
            clue: null,
          },
          world,
          ctx(1),
        );
        if (isRefusal(add)) throw new Error(add.message);
        const s1 = add.state ?? defaultEngine;
        expect(readableEngine(s1)).toBe(true);
        const hint = decidePuzzleHint(
          { id: "door", text: "It is dark." },
          world,
          ctx(2, s1),
        );
        if (isRefusal(hint)) throw new Error(hint.message);
        const s2 = hint.state ?? defaultEngine;
        const miss = decidePuzzleAttempt(
          { id: "door", answer: tried, by: "wren" },
          world,
          ctx(3, s2),
        );
        if (isRefusal(miss)) throw new Error(miss.message);
        expect(miss.output.solvedNow).toBe(false);
        for (const p of [add, hint, miss])
          expect(JSON.stringify([p.data, p.output, p.summary])).not.toContain(
            `zz${solution}`,
          );
        const hit = decidePuzzleAttempt(
          { id: "door", answer: `ZZ${solution}`, by: null },
          world,
          ctx(4, miss.state),
        );
        if (isRefusal(hit)) throw new Error(hit.message);
        expect(hit.output).toMatchObject({
          solvedNow: true,
          puzzleStatus: "solved",
          puzzleAttempts: 2,
        });
        expect(readableEngine(hit.state ?? defaultEngine)).toBe(true);
      }),
      { numRuns: 200 },
    );
  });
});
