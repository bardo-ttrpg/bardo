// A label marks a separate roll in every view, but it never hides a repeat from the GM:
// labelledRepeatsOf lists the pairs alike in all but their labels (review m10-fixes-9 P3-3).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type DiceLine,
  type EventLine,
  labelledRepeatsOf,
  rerollsOf,
} from "../src/log/events.ts";

const event = (seq: number, command: string): EventLine => ({
  v: 1,
  seq,
  id: `ev-${seq}`,
  ts: "",
  minute: 0,
  command,
  summary: "",
  data: command === "roll" ? { who: "wren" } : { text: "x", witnesses: [] },
  files: [],
  rolls: command === "roll" ? [`r-${seq}`] : [],
  undoes: null,
  undoable: true,
});
const roll = (seq: number, label: string | null, gm: boolean): DiceLine => ({
  v: 1,
  type: "roll",
  id: `r-${seq}`,
  seq,
  ts: "",
  minute: 0,
  expr: "1d6",
  who: "wren",
  reason: "swing",
  check: null,
  terms: [],
  total: 3,
  ...(label === null ? {} : { label }),
  ...(gm ? { gm: true } : {}),
});

describe("labelledRepeatsOf", () => {
  it("lists a --gm peek and a public roll that differ only in a label", () => {
    const events = [event(1, "roll"), event(2, "roll")];
    const dice = [roll(1, "peek", true), roll(2, null, false)];
    expect(rerollsOf(dice, events, { gm: true }).size).toBe(0);
    expect([...labelledRepeatsOf(dice, events)]).toEqual([
      ["r-2", { of: "r-1", reverted: false }],
    ]);
  });
  it("every repeat the GM's label-free key sees is a re-roll or a labelled repeat, never both (property)", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.oneof(
            fc.record({
              kind: fc.constant("roll" as const),
              label: fc.constantFrom(null, "first", "second"),
              gm: fc.boolean(),
            }),
            fc.constant({ kind: "record" as const }),
          ),
          { maxLength: 12 },
        ),
        (steps) => {
          const events = steps.map((s, i) => event(i + 1, s.kind));
          const dice = steps.flatMap((s, i) =>
            s.kind === "roll" ? [roll(i + 1, s.label, s.gm)] : [],
          );
          const keyed = rerollsOf(dice, events, { gm: true });
          const labelled = labelledRepeatsOf(dice, events);
          const free = rerollsOf(dice, events, { gm: true }, null, null, false);
          for (const id of labelled.keys()) expect(keyed.has(id)).toBe(false);
          for (const id of free.keys())
            expect(keyed.has(id) || labelled.has(id), id).toBe(true);
        },
      ),
    );
  });
});
