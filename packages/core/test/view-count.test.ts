// A player view counts a fight's rounds and turns from the turn events it was shown alone
// (fight/viewCount.ts, review m10-fixes-9 P2-1 and P2-2): rounds no viewer perceived count for
// nothing, an undone event never gives sight, and no later event changes the count of a line.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { fightLog, viewCount } from "../src/fight/viewCount.ts";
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
 * A fight of `size` combatants (c0, c1, …, in that order): its start, then one turn per flag, each
 * witnessed by Wren when its flag says so; the start too when `start` says so. Returns the log and
 * each turn's own round.
 */
const fightOf = (size: number, seen: readonly boolean[], start = false) => {
  const order = Array.from({ length: size }, (_, i) => `c${i}`);
  const events = [
    line(1, {
      action: "start",
      combatants: order,
      witnesses: start ? ["a", "wren"] : ["a"],
    }),
  ];
  const rounds: number[] = [];
  seen.forEach((w, i) => {
    const round = Math.floor((i + 1) / size) + 1;
    rounds.push(round);
    events.push(
      line(i + 2, {
        action: "turn",
        round,
        who: order[(i + 1) % size],
        witnesses: w ? ["a", "wren"] : ["a"],
      }),
    );
  });
  return { events, rounds };
};
const count = (events: readonly EventLine[], at: number | null) =>
  viewCount(fightLog(events), ["wren"], at);

describe("viewCount", () => {
  it("is the fight's own count for a view shown every event of it", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 4 }),
        fc.integer({ min: 0, max: 20 }),
        (size, n) => {
          const { events, rounds } = fightOf(
            size,
            Array.from({ length: n }, () => true),
            true,
          );
          expect(count(events, null)).toEqual({
            round: rounds.at(-1) ?? 1,
            turns: n,
          });
        },
      ),
    );
  });
  it("counts the turns the view was shown, and the new rounds among them", () => {
    // size 2: turns 1..5 lead to rounds 1, 2, 2, 3, 3; Wren sees the second and fourth, which
    // begin rounds, and the fifth, which does not
    const { events } = fightOf(2, [false, true, false, true, true]);
    expect(count(events, null)).toEqual({ round: 3, turns: 3 });
    // Wren sees c1's turn in round 2, walks off, and sees the turn pass from c0 to c1: back at
    // an earlier turn than the last she saw (c0 before c1), she can tell the order came round
    const { events: late } = fightOf(2, [false, false, true, false, true]);
    expect(count(late, null)).toEqual({ round: 2, turns: 2 });
    expect(viewCount(fightLog(events), ["tamsin"], null)).toBeNull();
  });
  it("is null where no fight runs, and before the view was shown any of it", () => {
    const { events } = fightOf(2, [false, true]);
    expect(count(events, 2)).toBeNull();
    const ended = [
      ...events,
      line(4, { action: "end", witnesses: ["a", "wren"] }),
      line(5, {}, "record"),
    ];
    expect(count(ended, null)).toBeNull();
    expect(count(ended, 4)).toEqual({ round: 2, turns: 1 });
  });
  it("whole rounds no viewer perceived change no count, before the view saw the fight or while it was away (property)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 4 }),
        fc.array(fc.boolean(), { minLength: 1, maxLength: 16 }),
        fc.array(fc.integer({ min: 0, max: 3 }), {
          minLength: 1,
          maxLength: 17,
        }),
        (size, seen, gaps) => {
          // the same seen turns, with `gaps[i]` whole unseen rounds inserted before the i-th turn
          // when it begins a round (so whose turn it is stays the same)
          const flags: boolean[] = [];
          const mine: number[] = [];
          seen.forEach((w, i) => {
            const gap = (i + 1) % size === 0 ? (gaps[i % gaps.length] ?? 0) : 0;
            for (let k = 0; k < gap * size; k++) flags.push(false);
            mine.push(flags.length);
            flags.push(w);
          });
          const a = fightOf(size, flags);
          const b = fightOf(size, seen);
          seen.forEach((_, i) => {
            const ia = mine[i] as number;
            expect(count(a.events, ia + 2)).toEqual(count(b.events, i + 2));
          });
          expect(count(a.events, null)).toEqual(count(b.events, null));
        },
      ),
    );
  });
  it("no later event changes the count at an event, an undo of it included (property)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 3 }),
        fc.array(fc.boolean(), { minLength: 1, maxLength: 12 }),
        fc.integer({ min: 0, max: 11 }),
        fc.integer({ min: 1, max: 4 }),
        (size, seen, pick, undos) => {
          const { events } = fightOf(size, seen);
          const at = Math.min(pick, seen.length - 1) + 2;
          const before = count(events.slice(0, at), at);
          // undo the last events, newest first, the one at `at` among them
          const later = [...events];
          for (let k = 0; k < undos && events.length - k > 1; k++)
            later.push(
              line(events.length + k + 1, {}, "undo", events.length - k),
            );
          expect(count(later, at)).toEqual(before);
        },
      ),
    );
  });
  it("an undone event gives no sight to the events after it (property)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 3 }),
        fc.array(fc.boolean(), { minLength: 1, maxLength: 10 }),
        fc.array(fc.boolean(), { minLength: 1, maxLength: 10 }),
        fc.boolean(),
        (size, first, then, undoneSeen) => {
          // a seen or unseen turn undone, then more turns: they count as if it never was
          const a = fightOf(size, first);
          const n = a.events.length;
          const undone = [
            ...a.events,
            line(n + 1, {
              action: "turn",
              round: 99,
              witnesses: undoneSeen ? ["a", "wren"] : ["a"],
            }),
            line(n + 2, {}, "undo", n + 1),
          ];
          const whole = fightOf(size, [...first, ...then]);
          const tail = whole.events.slice(n);
          const shifted = tail.map((e) => ({ ...e, seq: e.seq + 2 }));
          const withUndo = [...undone, ...shifted];
          for (let i = 0; i < then.length; i++)
            expect(count(withUndo, n + 3 + i)).toEqual(
              count(whole.events, n + 1 + i),
            );
        },
      ),
    );
  });
});

describe("viewCount after the order comes round (review m10-fixes-10 P3-1)", () => {
  it("back at someone earlier in the order than the last turn it saw, the view counts a round", () => {
    // c0, c1: Wren sees the start (c0) and c1's turn, is away for c0's turn of round 2
    const { events } = fightOf(2, [true, false]);
    const seenStart = [
      {
        ...(events[0] as EventLine),
        data: { ...events[0]?.data, witnesses: ["a", "wren"] },
      },
      ...events.slice(1),
    ];
    // now, back: c0's turn, round 2
    expect(count(seenStart, null)).toEqual({ round: 2, turns: 1 });
    // but the line she read stays as it was
    expect(count(seenStart, 2)).toEqual({ round: 1, turns: 1 });
  });
  it("never reads one round twice: between two turns it sighted, back in the order means a round more (property)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 4 }),
        fc.array(fc.boolean(), { minLength: 2, maxLength: 16 }),
        (size, seen) => {
          const { events } = fightOf(size, seen, true);
          // each seen turn's line, with its round as the view reads it
          const read = seen.flatMap((w, i) =>
            w
              ? [
                  {
                    pos: (i + 1) % size,
                    round: count(events, i + 2)?.round ?? 0,
                  },
                ]
              : [],
          );
          for (let k = 1; k < read.length; k++) {
            const [a, b] = [read[k - 1], read[k]] as [
              { pos: number; round: number },
              { pos: number; round: number },
            ];
            // a round never goes down, and the same turn or an earlier one is a later round
            expect(b.round).toBeGreaterThanOrEqual(a.round);
            if (b.pos <= a.pos) expect(b.round).toBeGreaterThan(a.round);
          }
          // and never runs ahead of the truth
          seen.forEach((_, i) => {
            expect(count(events, i + 2)?.round ?? 0).toBeLessThanOrEqual(
              Math.floor((i + 1) / size) + 1,
            );
          });
        },
      ),
    );
  });
});
