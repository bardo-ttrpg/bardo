// A player view counts a fight's rounds and turns from the turn events it was shown alone
// (fight/viewCount.ts, review m10-fixes-9 P2-1 and P2-2): rounds no viewer perceived count for
// nothing, an undone event never gives sight, and no later event changes the count of a line.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { joinFight, leaveFight, nextTurn } from "../src/fight/tracker.ts";
import { fightLog, viewCount } from "../src/fight/viewCount.ts";
import type { EventLine } from "../src/log/events.ts";
import type { Fight } from "../src/state.ts";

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

/**
 * A fight of c0…c{size-1} played through the tracker: turns, leaves and joins `--after`. The
 * first `starting` begin it; the others are newcomers when they join.
 */
type Op =
  | { readonly kind: "turn"; readonly seen: boolean }
  | { readonly kind: "leave"; readonly who: number; readonly seen: boolean }
  | {
      readonly kind: "join";
      readonly who: number;
      readonly after: number;
      readonly seen: boolean;
    };
const played = (size: number, ops: readonly Op[], starting = size) => {
  const ids = Array.from({ length: size }, (_, i) => `c${i}`);
  const first = ids.slice(0, starting);
  let f: Fight = {
    started: 0,
    startedAt: 0,
    round: 1,
    current: 0,
    turns: 0,
    order: first.map((id) => ({ id, init: null, left: null })),
  };
  const w = (seen: boolean) => (seen ? ["a", "wren"] : ["a"]);
  const events = [
    line(1, { action: "start", combatants: first, witnesses: w(true) }),
  ];
  for (const op of ops) {
    const seq = events.length + 1;
    if (op.kind === "turn") {
      const next = nextTurn(f);
      if (next === null) continue;
      f = next;
      events.push(
        line(seq, {
          action: "turn",
          round: f.round,
          who: f.order[f.current]?.id,
          witnesses: w(op.seen),
        }),
      );
    } else if (op.kind === "leave") {
      const id = ids[op.who % size] as string;
      if (f.order.find((c) => c.id === id)?.left !== null) continue;
      f = leaveFight(f, id, null);
      events.push(line(seq, { action: "leave", id, witnesses: w(op.seen) }));
    } else {
      const id = ids[op.who % size] as string;
      const after = ids[op.after % size] as string;
      if (f.order.find((c) => c.id === id)?.left === null || after === id)
        continue;
      f = joinFight(f, id, after);
      events.push(
        line(seq, { action: "join", id, after, witnesses: w(op.seen) }),
      );
    }
  }
  return { events, fight: f };
};
const opArb = fc.oneof(
  fc.record({ kind: fc.constant("turn" as const), seen: fc.boolean() }),
  fc.record({
    kind: fc.constant("leave" as const),
    who: fc.nat(5),
    seen: fc.boolean(),
  }),
  fc.record({
    kind: fc.constant("join" as const),
    who: fc.nat(5),
    after: fc.nat(5),
    seen: fc.boolean(),
  }),
);

describe("viewCount reads the orders it saw, never the truth's round (review m10-fixes-11 P3-1)", () => {
  it("a leave and a join again behind the turn, unseen, count no round (the review's z7-round-rejoin.sh)", () => {
    // Orla, Vask, a scarred man, Hollis; Wren sees the start and Vask's turn, then is away
    const t = (seen = false): Op => ({ kind: "turn", seen });
    const rejoin: Op[] = [
      { kind: "leave", who: 1, seen: false },
      { kind: "join", who: 1, after: 3, seen: false },
    ];
    const t1 = played(4, [t(true), t(), ...rejoin, t()]);
    const t2 = played(4, [t(true), t(), t(), t(), ...rejoin, t(), t()]);
    expect(t1.fight.round).toBe(1);
    expect(t2.fight.round).toBe(2);
    // back: Hollis's turn in the same order, Orla, the scarred man, Hollis, Vask, in both
    for (const { events } of [t1, t2])
      expect(count(events, null)).toEqual({ round: 1, turns: 1 });
  });
  it("the order it saw at a turn is the order as it last saw it then: a newcomer who joined in front of it counts (the unseen-detail pin)", () => {
    // Bram and Orla start; Orsk joins unseen; Wren sees a join and a leave at Bram's turn, then
    // is away while the turn passes to Orla, two whole rounds run in the second, Bram leaves and
    // joins again behind Orsk, and the turn passes to Orsk
    const t = (seen = false): Op => ({ kind: "turn", seen });
    const open: Op[] = [
      { kind: "join", who: 2, after: 1, seen: false },
      { kind: "join", who: 3, after: 2, seen: true },
      { kind: "leave", who: 3, seen: true },
      t(),
    ];
    const behind: Op[] = [
      { kind: "leave", who: 0, seen: false },
      { kind: "join", who: 0, after: 2, seen: false },
      t(),
    ];
    const a = played(4, [...open, ...behind], 2);
    const b = played(4, [...open, t(), t(), t(), t(), t(), t(), ...behind], 2);
    expect([a.fight.round, b.fight.round]).toEqual([1, 3]);
    for (const { events } of [a, b])
      expect(count(events, null)).toEqual({ round: 1, turns: 0 });
  });
  it("the same fight with any rounds written on the turns no viewer saw counts the same (property)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 5 }),
        fc.array(opArb, { maxLength: 30 }),
        fc.array(fc.integer({ min: 1, max: 9 }), {
          minLength: 1,
          maxLength: 30,
        }),
        (size, ops, noise) => {
          const { events } = played(size, ops);
          // a turn the view did not see: its round is the truth's alone
          const scrambled = events.map((e, i) =>
            e.data.action === "turn" &&
            !(e.data.witnesses as string[]).includes("wren")
              ? { ...e, data: { ...e.data, round: noise[i % noise.length] } }
              : e,
          );
          for (const e of events)
            expect(count(scrambled, e.seq)).toEqual(count(events, e.seq));
          expect(count(scrambled, null)).toEqual(count(events, null));
        },
      ),
    );
  });
  it("a turn the view saw pass reads a new round exactly when the truth's began (property)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 5 }),
        fc.array(opArb, { maxLength: 30 }),
        (size, ops) => {
          // every event seen: the view's count is the truth's, joins and leaves and all
          const all = ops.map((o) => ({ ...o, seen: true }));
          const { events, fight } = played(size, all);
          expect(count(events, null)?.round).toBe(fight.round);
        },
      ),
    );
  });
});
