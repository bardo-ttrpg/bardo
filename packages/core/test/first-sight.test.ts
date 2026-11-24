// A player view counts a fight's rounds and turns from its first sight of it (fight/firstSight.ts,
// review m10-fixes-8 P2-2): how long the fight ran before no viewer saw.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { fightSight, sightedCount, sightLog } from "../src/fight/firstSight.ts";
import type { EventLine } from "../src/log/events.ts";

const line = (
  seq: number,
  data: Record<string, unknown>,
  command = "fight",
  undoes: number | null = null,
): EventLine => ({
  v: 1,
  seq,
  id: `ev-${seq}`,
  ts: "",
  minute: 0,
  command,
  summary: "",
  data,
  files: [],
  rolls: [],
  undoes,
  undoable: true,
});

/**
 * A fight of `size` combatants: its start, then one turn per flag, each witnessed by Wren when
 * its flag says so. Returns the log and each turn's round.
 */
const fightOf = (size: number, seen: readonly boolean[], first = 1) => {
  const events = [line(first, { action: "start", witnesses: ["a", "b"] })];
  const rounds: number[] = [];
  seen.forEach((w, i) => {
    const round = Math.floor((i + 1) / size) + 1;
    rounds.push(round);
    events.push(
      line(first + i + 1, {
        action: "turn",
        round,
        witnesses: w ? ["a", "b", "wren"] : ["a", "b"],
      }),
    );
  });
  return { events, rounds };
};

describe("fightSight", () => {
  it("is the start for a view that saw the fight begin, so it counts as the fight does", () => {
    const events = [
      line(1, { action: "start", witnesses: ["wren", "hollis"] }),
      line(2, { action: "turn", round: 1, witnesses: ["wren", "hollis"] }),
    ];
    expect(fightSight(sightLog(events), ["wren"], null)).toEqual({
      round: 1,
      turns: 0,
    });
  });
  it("is the fight just before the first of its events a viewer saw", () => {
    const { events } = fightOf(2, [false, false, false, true, true]);
    // three turns unseen: round 2, three turns; the fourth turn begins round 3
    expect(fightSight(sightLog(events), ["wren"], null)).toEqual({
      round: 2,
      turns: 3,
    });
    expect(fightSight(sightLog(events), ["tamsin"], null)).toBeNull();
  });
  it("forgets a sight an undo took back, and a fight that ended", () => {
    const { events } = fightOf(2, [false, true]);
    const undone = [...events, line(4, {}, "undo", 3)];
    expect(fightSight(sightLog(undone), ["wren"], null)).toBeNull();
    const ended = [
      ...events,
      line(4, { action: "end", witnesses: ["a", "b"] }),
      line(5, {}, "record"),
    ];
    expect(fightSight(sightLog(ended), ["wren"], null)).toBeNull();
    expect(fightSight(sightLog(ended), ["wren"], 4)).toEqual({
      round: 1,
      turns: 1,
    });
  });
  it("counts alike however many whole rounds ran before any viewer saw (property)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 4 }),
        fc.integer({ min: 0, max: 5 }),
        fc.array(fc.boolean(), { minLength: 1, maxLength: 20 }),
        (size, unseenRounds, seen) => {
          const before = Array.from(
            { length: unseenRounds * size },
            () => false,
          );
          const a = fightOf(size, [...before, ...seen]);
          const b = fightOf(size, seen);
          const la = sightLog(a.events);
          const lb = sightLog(b.events);
          // at each of the shared turns, the count the view gives it is one
          seen.forEach((_, i) => {
            const ia = before.length + i;
            const sa = fightSight(la, ["wren"], ia + 2);
            const sb = fightSight(lb, ["wren"], i + 2);
            expect(sa === null).toBe(sb === null);
            if (sa === null || sb === null) return;
            expect(
              sightedCount({ round: a.rounds[ia] ?? 0, turns: ia + 1 }, sa),
            ).toEqual(
              sightedCount({ round: b.rounds[i] ?? 0, turns: i + 1 }, sb),
            );
          });
        },
      ),
    );
  });
});
