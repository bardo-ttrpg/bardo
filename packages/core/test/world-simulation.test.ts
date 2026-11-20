import { describe, expect, it } from "vitest";
import type { EconomyProfile } from "../src/index.ts";
import {
  EVENT_WINDOWS,
  eventPercent,
  MARKET_SIZES,
  MAX_WINDOWS,
  DEFAULT_PACK as P,
  recentEvents,
  type SimEvent,
  simulate,
  WINDOW_DAYS,
} from "../src/index.ts";
import { budget, skipTiming } from "./timing.ts";

const region = "place_0123456789abcdef0123";
const profiles: EconomyProfile[] = [
  {
    settlementId: "place_a00000000000000000a1",
    size: 2,
    produces: ["grain"],
    needs: ["salt", "ore"],
  },
  {
    settlementId: "place_b00000000000000000b2",
    size: 3,
    produces: ["fish", "wool"],
    needs: ["tools"],
  },
  {
    settlementId: "place_c00000000000000000c3",
    size: 1,
    produces: ["timber"],
    needs: ["cloth"],
  },
];
const run = (from: number, to: number, ps = profiles) => {
  const r = simulate(region, ps, from, to, P);
  if (!r.ok) throw new Error(r.code);
  return r.events;
};

describe("lazy simulation", () => {
  it("is deterministic and independent of profile order", () => {
    const a = run(0, 3000);
    expect(run(0, 3000)).toEqual(a);
    expect(run(0, 3000, [...profiles].reverse())).toEqual(a);
    expect(a.length).toBeGreaterThan(0);
  });

  it("replays: one long span equals any split into shorter spans", () => {
    const whole = run(0, 3000);
    for (const cut of [1, 29, 30, 31, 45, 600, 1499, 2999]) {
      expect([...run(0, cut), ...run(cut, 3000)]).toEqual(whole);
    }
    // many small looks give the same history as one big look
    const pieces: SimEvent[] = [];
    for (let d = 0; d < 3000; d += 37)
      pieces.push(...run(d, Math.min(3000, d + 37)));
    expect(pieces).toEqual(whole);
  });

  it("has quiet windows, valid goods and unique ids", () => {
    const events = run(0, 30 * MAX_WINDOWS);
    const windows = ((30 * MAX_WINDOWS) / WINDOW_DAYS) * profiles.length;
    expect(events.length).toBeLessThan(windows * 0.6);
    expect(new Set(events.map((e) => e.id)).size).toBe(events.length);
    for (const e of events) {
      const p = profiles.find((x) => x.settlementId === e.settlementId)!;
      if (e.kind === "glut") expect(p.produces).toContain(e.good);
      if (e.kind === "caravan") expect(p.needs).toContain(e.good);
      if (e.kind === "shortage") expect(p.produces).not.toContain(e.good);
    }
  });

  it("a different region simulates differently", () => {
    const other = simulate("place_ffffffffffffffffffff", profiles, 0, 3000, P);
    expect(other.ok && other.events).not.toEqual(run(0, 3000));
  });

  it("refuses bad or oversized spans without computing", () => {
    expect(simulate(region, profiles, -1, 10, P)).toEqual({
      ok: false,
      code: "BAD_DAYS",
    });
    expect(simulate(region, profiles, 10, 5, P)).toEqual({
      ok: false,
      code: "BAD_DAYS",
    });
    expect(simulate(region, profiles, 0, 1.5, P)).toEqual({
      ok: false,
      code: "BAD_DAYS",
    });
    expect(
      simulate(region, profiles, 0, WINDOW_DAYS * (MAX_WINDOWS + 1), P),
    ).toEqual({
      ok: false,
      code: "TOO_MANY_WINDOWS",
    });
    expect(simulate(region, profiles, 0, WINDOW_DAYS * MAX_WINDOWS, P).ok).toBe(
      true,
    );
    expect(simulate(region, [], 0, 900, P)).toEqual({ ok: true, events: [] });
  });

  it("price effects last two windows, add up and never go below half", () => {
    const e = (window: number, kind: SimEvent["kind"]): SimEvent => ({
      id: `e${window}${kind}`,
      window,
      settlementId: "s",
      kind,
      good: "grain",
    });
    const at = (events: SimEvent[], day: number) =>
      eventPercent(events, "s", "grain", day);
    expect(at([e(3, "shortage")], 3 * WINDOW_DAYS)).toBe(130);
    expect(at([e(3, "shortage")], (3 + EVENT_WINDOWS - 1) * WINDOW_DAYS)).toBe(
      130,
    );
    expect(at([e(3, "shortage")], (3 + EVENT_WINDOWS) * WINDOW_DAYS)).toBe(100); // expired
    expect(at([e(3, "shortage")], 2 * WINDOW_DAYS)).toBe(100); // not yet
    expect(at([e(3, "shortage"), e(3, "glut")], 3 * WINDOW_DAYS)).toBe(105);
    expect(
      at(
        [e(3, "glut"), e(3, "caravan"), e(4, "glut"), e(4, "glut")],
        4 * WINDOW_DAYS,
      ),
    ).toBe(50);
    expect(eventPercent([e(3, "shortage")], "other", "grain", 90)).toBe(100);
    expect(eventPercent([e(3, "shortage")], "s", "salt", 90)).toBe(100);
  });

  it("recentEvents sees exactly the events that can still matter", () => {
    for (const day of [0, 45, 700, 2999]) {
      const all = run(0, day + WINDOW_DAYS);
      const matter = (e: SimEvent) =>
        e.window <= Math.floor(day / WINDOW_DAYS) &&
        Math.floor(day / WINDOW_DAYS) - e.window < EVENT_WINDOWS;
      expect(
        recentEvents(region, profiles, day, P)
          .map((e) => e.id)
          .sort(),
      ).toEqual(
        all
          .filter(matter)
          .map((e) => e.id)
          .sort(),
      );
    }
  });
});

describe("simulation cost", () => {
  it.skipIf(skipTiming)(
    "a full 10-year span for a large region stays well under a second, and recent events are far cheaper",
    () => {
      const big: EconomyProfile[] = Array.from({ length: 300 }, (_, i) => ({
        settlementId: `place_${String(i).padStart(20, "0")}`,
        size: MARKET_SIZES[i % 5] ?? 1,
        produces: ["grain"],
        needs: ["salt"],
      }));
      const t0 = Date.now();
      const r = simulate(region, big, 0, WINDOW_DAYS * MAX_WINDOWS, P);
      const full = Date.now() - t0;
      expect(r.ok && r.events.length).toBeGreaterThan(0);
      const t1 = Date.now();
      for (let i = 0; i < 20; i++) recentEvents(region, big, 1000 + i, P);
      const recent = (Date.now() - t1) / 20;
      expect(full).toBeLessThan(budget(1500));
      expect(recent).toBeLessThan(full / 10);
    },
  );
});
