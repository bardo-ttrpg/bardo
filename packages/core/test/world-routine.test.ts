// Ported from the old world-routine test. The clock is minutes now and always runs, so the
// cases about an absent or frozen clock are gone; the weekday comes from the calendar.
import { describe, expect, it } from "vitest";
import {
  type DayShape,
  MAX_SLOTS,
  type Routine,
  validateRoutine,
  whereIs,
} from "../src/index.ts";

const day: DayShape = { minutesPerDay: 8, weekdays: 5 };
// The weekday of an elapsed minute, as a calendar starting on weekday 0 gives it.
const at = (r: Routine, t: number) =>
  whereIs(r, day, t, Math.floor(t / day.minutesPerDay) % day.weekdays);
const baker: Routine = {
  npc: "baker",
  home: "house",
  slots: [
    { from: 1, to: 3, place: "oven" },
    { from: 3, to: 6, place: "market", weekdays: [0, 1, 2, 3] },
    { from: 3, to: 6, place: "chapel", weekdays: [4] },
  ],
};

describe("npc routine", () => {
  it("follows the slots through the day and falls back to home", () => {
    expect(at(baker, 0)).toMatchObject({ place: "house", scheduled: false });
    expect(at(baker, 1)).toMatchObject({ place: "oven", scheduled: true });
    expect(at(baker, 2)).toMatchObject({ place: "oven" });
    expect(at(baker, 3)).toMatchObject({ place: "market" });
    expect(at(baker, 5)).toMatchObject({ place: "market" });
    expect(at(baker, 6)).toMatchObject({ place: "house" });
    expect(at(baker, 7)).toMatchObject({ place: "house" });
  });

  it("depends on the weekday as well as the time of day", () => {
    const on = (n: number, minute: number) => at(baker, n * 8 + minute);
    expect(on(3, 4)).toMatchObject({ place: "market" });
    expect(on(4, 4)).toMatchObject({ place: "chapel" });
    expect(on(5, 4)).toMatchObject({ place: "market" }); // weekday 0 again
  });

  it("is a pure function of the clock (replay and period)", () => {
    for (let t = 0; t < 200; t++) {
      expect(at(baker, t)).toEqual(at(baker, t));
      // the pattern repeats every weekday cycle (5 days)
      expect(at(baker, t)).toEqual(at(baker, t + 5 * 8));
    }
  });

  it("a slot limited to weekdays never applies without a weekday (no calendar)", () => {
    expect(whereIs(baker, day, 4, null)).toMatchObject({ place: "house" });
    expect(whereIs(baker, day, 1, null)).toMatchObject({ place: "oven" });
  });

  it("validates ids, slot ranges, weekdays, count and overlaps by code", () => {
    const v = (slots: Routine["slots"], extra: Partial<Routine> = {}) =>
      validateRoutine({ ...baker, slots, ...extra }, day);
    expect(v(baker.slots)).toEqual([]);
    expect(v([], { npc: "Bad Id" })).toContain("BAD_ID");
    expect(v([{ from: 3, to: 3, place: "x" }])).toEqual(["BAD_SLOT"]);
    expect(v([{ from: 0, to: 9, place: "x" }])).toEqual(["BAD_SLOT"]);
    expect(v([{ from: 0.5, to: 2, place: "x" }])).toEqual(["BAD_SLOT"]);
    expect(v([{ from: 0, to: 2, place: "X" }])).toEqual(["BAD_SLOT"]);
    expect(v([{ from: 0, to: 2, place: "x", weekdays: [] }])).toEqual([
      "BAD_SLOT",
    ]);
    expect(v([{ from: 0, to: 2, place: "x", weekdays: [5] }])).toEqual([
      "BAD_SLOT",
    ]);
    expect(
      v([
        { from: 0, to: 4, place: "a" },
        { from: 3, to: 6, place: "b" },
      ]),
    ).toEqual(["OVERLAP"]);
    // overlapping times on different weekdays are fine; touching edges are fine
    expect(
      v([
        { from: 0, to: 4, place: "a", weekdays: [0] },
        { from: 3, to: 6, place: "b", weekdays: [1] },
        { from: 4, to: 6, place: "c", weekdays: [0] },
      ]),
    ).toEqual([]);
    expect(
      v(
        Array.from({ length: MAX_SLOTS + 1 }, () => ({
          from: 0,
          to: 1,
          place: "a",
        })),
      ),
    ).toContain("TOO_MANY_SLOTS");
    expect(validateRoutine(baker, { ...day, minutesPerDay: 0 })).toEqual([
      "BAD_CALENDAR",
    ]);
  });

  it("an invalid routine never answers where someone is", () => {
    const bad = { ...baker, slots: [{ from: 5, to: 2, place: "x" }] };
    expect(at(bad, 3)).toEqual({ ok: false, code: "BAD_SLOT" });
  });
});
