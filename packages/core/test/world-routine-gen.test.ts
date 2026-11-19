// Ported from the old world-routine-gen test: the day is measured in minutes now (any
// length), so the day shapes take the old tick counts as minutes per day.
import { describe, expect, it } from "vitest";
import {
  type DayShape,
  generateRoutine,
  ROLES,
  validateRoutine,
  whereIs,
} from "../src/index.ts";

const cal = (minutesPerDay: number, weekdays = 5): DayShape => ({
  minutesPerDay,
  weekdays,
});

describe("generated routines", () => {
  it("are deterministic and valid for 200 seeds, every role and several day lengths", () => {
    for (const tpd of [4, 6, 8, 24, 1440])
      for (const role of ROLES)
        for (let i = 0; i < 50; i++) {
          const a = generateRoutine(
            `seed${i}`,
            "baker",
            role,
            "house",
            "oven",
            cal(tpd),
          );
          const b = generateRoutine(
            `seed${i}`,
            "baker",
            role,
            "house",
            "oven",
            cal(tpd),
          );
          expect(a).toEqual(b);
          if (!a.ok) throw new Error(`${tpd} ${role} ${i}: ${a.code}`);
          expect(validateRoutine(a.routine, cal(tpd))).toEqual([]);
          expect(a.routine.slots.length).toBeGreaterThan(0);
        }
  });

  it("different people or seeds do not all share one day", () => {
    const starts = new Set(
      Array.from({ length: 40 }, (_, i) => {
        const r = generateRoutine("s", `npc${i}`, "worker", "h", "w", cal(24));
        return r.ok ? r.routine.slots[0]?.from : -1;
      }),
    );
    expect(starts.size).toBeGreaterThan(3);
    const a = generateRoutine("one", "x", "worker", "h", "w", cal(24));
    const b = generateRoutine("two", "x", "worker", "h", "w", cal(24));
    expect(a).not.toEqual(b);
  });

  it("workers rest one weekday at home, guards never leave their post entirely, the devout attend daily", () => {
    const c = cal(1440);
    const placeOn = (role: (typeof ROLES)[number], d: number) => {
      const g = generateRoutine("seed", "n", role, "home", "post", c);
      if (!g.ok) throw new Error(g.code);
      const first = g.routine.slots[0];
      if (!first) throw new Error("no slot");
      const r = whereIs(
        g.routine,
        c,
        d * c.minutesPerDay + first.from,
        d % c.weekdays,
      );
      return r.ok ? r.place : "?";
    };
    const week = (role: (typeof ROLES)[number]) =>
      Array.from({ length: 5 }, (_, d) => placeOn(role, d));
    expect(week("worker").filter((p) => p === "home")).toHaveLength(1);
    expect(week("trader").filter((p) => p === "post")).toHaveLength(4);
    expect(week("guard").every((p) => p === "post")).toBe(true);
    expect(week("devout").every((p) => p === "post")).toBe(true);
  });

  it("refuses bad input by code instead of throwing", () => {
    expect(generateRoutine("s", "Bad", "worker", "h", "w", cal(8))).toEqual({
      ok: false,
      code: "BAD_ID",
    });
    expect(generateRoutine("s", "n", "worker", "h", "W", cal(8))).toEqual({
      ok: false,
      code: "BAD_ID",
    });
    expect(
      generateRoutine("s", "n", "king" as never, "h", "w", cal(8)),
    ).toEqual({
      ok: false,
      code: "BAD_ROLE",
    });
    expect(generateRoutine("s", "n", "worker", "h", "w", cal(3))).toEqual({
      ok: false,
      code: "TOO_COARSE",
    });
    expect(generateRoutine("s", "n", "worker", "h", "w", cal(0))).toEqual({
      ok: false,
      code: "BAD_CALENDAR",
    });
    expect(generateRoutine("s", "n", "worker", "h", "w", {} as never)).toEqual({
      ok: false,
      code: "BAD_CALENDAR",
    });
  });
});
