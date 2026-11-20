import { describe, expect, it } from "vitest";
import {
  type CalendarDef,
  festivalOn,
  festivalsOfYear,
  generateCalendar,
  MAX_LENGTH_DAYS,
  nextFestival,
  DEFAULT_PACK as P,
  toDate,
} from "../src/index.ts";
import { budget, skipTiming } from "./timing.ts";

const cal: CalendarDef = {
  months: [
    { name: "Frost", days: 30 },
    { name: "Bloom", days: 30 },
    { name: "Sun", days: 31 },
    { name: "Harvest", days: 29 },
  ],
  weekdays: ["a", "b", "c", "d", "e"],
  leap: { every: 4, month: 3 },
  hoursPerDay: 24,
  start: { year: 1, month: 0, day: 1 },
  seasons: [
    { name: "winter", startDay: 0 },
    { name: "spring", startDay: 30 },
    { name: "summer", startDay: 60 },
    { name: "autumn", startDay: 91 },
  ],
  moonPeriodDays: 10,
};
const YEAR = 120;

describe("festivals", () => {
  it("each season has one, inside its own season, in every year (property)", () => {
    for (let seed = 0; seed < 30; seed++)
      for (let year = 1; year <= 40; year++) {
        const fs = festivalsOfYear(cal, `s${seed}`, year, P);
        expect(fs).toHaveLength(4);
        fs.forEach((f, i) => {
          const start = cal.seasons[i]!.startDay;
          const end = cal.seasons[i + 1]?.startDay ?? YEAR;
          expect(f.lengthDays).toBeGreaterThanOrEqual(1);
          expect(f.lengthDays).toBeLessThanOrEqual(MAX_LENGTH_DAYS);
          expect(f.firstDayOfYear).toBeGreaterThanOrEqual(start);
          expect(f.firstDayOfYear + f.lengthDays).toBeLessThanOrEqual(end);
          expect(f.season).toBe(cal.seasons[i]!.name);
        });
      }
  });

  it("is deterministic, varies by seed and year, and a day lookup agrees with the list", () => {
    expect(festivalsOfYear(cal, "a", 3, P)).toEqual(
      festivalsOfYear(cal, "a", 3, P),
    );
    const names = new Set<string>();
    const days = new Set<number>();
    for (let y = 1; y <= 30; y++) {
      const f = festivalsOfYear(cal, "a", y, P)[0]!;
      names.add(f.name);
      days.add(f.firstDayOfYear);
    }
    expect(names.size).toBeGreaterThan(2);
    expect(days.size).toBeGreaterThan(2);
    expect(festivalsOfYear(cal, "a", 3, P)).not.toEqual(
      festivalsOfYear(cal, "b", 3, P),
    );

    // Walk three years of real calendar days; every festival day finds exactly its festival.
    let hits = 0;
    for (let day = 0; day < YEAR * 3; day++) {
      const date = toDate(cal, day * 1440)!;
      const f = festivalOn(cal, "a", date, P);
      const expected = festivalsOfYear(cal, "a", date.year, P).filter(
        (x) =>
          date.dayOfYear >= x.firstDayOfYear &&
          date.dayOfYear < x.firstDayOfYear + x.lengthDays,
      );
      expect(expected.length).toBeLessThanOrEqual(1);
      expect(f).toEqual(expected[0] ?? null);
      if (f) hits++;
    }
    expect(hits).toBeGreaterThan(4);
    expect(hits).toBeLessThanOrEqual(4 * MAX_LENGTH_DAYS * 3);
  });

  it("returns nothing for impossible years and tolerates a one-day season", () => {
    for (const y of [0, -1, 1.5, Number.NaN])
      expect(festivalsOfYear(cal, "a", y, P)).toEqual([]);
    const tight = {
      ...cal,
      seasons: [
        { name: "all", startDay: 0 },
        { name: "x", startDay: 119 },
      ],
    };
    const fs = festivalsOfYear(tight, "a", 1, P);
    expect(fs[1]!.lengthDays).toBe(1);
    expect(fs[1]!.firstDayOfYear).toBe(119);
  });
});

describe("next festival", () => {
  const cals = [
    {
      months: [
        { name: "A", days: 20 },
        { name: "B", days: 20 },
      ],
      weekdays: ["x", "y", "z"],
      leap: null,
      hoursPerDay: 24,
      start: { year: 1, month: 0, day: 1 },
      seasons: [
        { name: "Cold", startDay: 0 },
        { name: "Warm", startDay: 20 },
      ],
      moonPeriodDays: 9,
    },
    {
      months: [
        { name: "A", days: 15 },
        { name: "B", days: 15 },
        { name: "C", days: 15 },
      ],
      weekdays: ["x", "y"],
      leap: { every: 3, month: 1 },
      hoursPerDay: 24,
      start: { year: 1, month: 0, day: 1 },
      seasons: [
        { name: "S1", startDay: 0 },
        { name: "S2", startDay: 15 },
        { name: "S3", startDay: 30 },
      ],
      moonPeriodDays: 8,
    },
  ];
  it("agrees with a day-by-day walk over several years, leap years included", () => {
    for (const c of cals)
      for (const seed of ["a", "b", "c"]) {
        const days = 5 * 100;
        const dates = Array.from(
          { length: days },
          (_, i) => toDate(c, i * 1440)!,
        );
        for (let i = 0; i < days - 120; i += 7) {
          const got = nextFestival(c, seed, dates[i]!, P);
          let want: { name: string; daysUntil: number } | null = null;
          for (let j = i + 1; j < days && !want; j++) {
            const f = festivalOn(c, seed, dates[j]!, P);
            const prev = festivalOn(c, seed, dates[j - 1]!, P);
            if (f && f.name !== prev?.name)
              want = { name: f.name, daysUntil: j - i };
          }
          if (want)
            expect({
              name: got?.festival.name,
              daysUntil: got?.daysUntil,
            }).toEqual(want);
        }
      }
  });
  it("agrees with a day-by-day walk on generated starter calendars (20 seeds)", () => {
    for (let k = 0; k < 20; k++) {
      const g = generateCalendar(`gen-${k}`, 24, P);
      expect(g.ok).toBe(true);
      if (!g.ok) continue;
      const c = g.calendar;
      const days = 700;
      const dates = Array.from(
        { length: days },
        (_, i) => toDate(c, i * 1440)!,
      );
      for (let i = 0; i < days - 400; i += 11) {
        const got = nextFestival(c, `camp-${k}`, dates[i]!, P);
        let want: { name: string; daysUntil: number } | null = null;
        for (let j = i + 1; j < days && !want; j++) {
          const f = festivalOn(c, `camp-${k}`, dates[j]!, P);
          const prev = festivalOn(c, `camp-${k}`, dates[j - 1]!, P);
          if (f && f.name !== prev?.name)
            want = { name: f.name, daysUntil: j - i };
        }
        if (want)
          expect(
            { name: got?.festival.name, daysUntil: got?.daysUntil },
            `${k}/${i}`,
          ).toEqual(want);
      }
    }
  });
  it("never answers a festival already under way or in the past", () => {
    const c = cals[0]!;
    for (let i = 0; i < 300; i++) {
      const d = toDate(c, i * 1440)!;
      const n = nextFestival(c, "s", d, P);
      expect(n === null || n.daysUntil >= 1).toBe(true);
    }
  });
});

describe("festival cost", () => {
  it.skipIf(skipTiming)(
    "answers on the largest calendar within a few milliseconds, for a far-future date",
    () => {
      const big: CalendarDef = {
        months: Array.from({ length: 24 }, (_, i) => ({
          name: `M${i}`,
          days: 100,
        })),
        weekdays: Array.from({ length: 20 }, (_, i) => `d${i}`),
        leap: { every: 2, month: 3 },
        hoursPerDay: 24,
        start: { year: 1, month: 0, day: 1 },
        seasons: Array.from({ length: 24 }, (_, i) => ({
          name: `S${i}`,
          startDay: i * 100,
        })),
        moonPeriodDays: 30,
      };
      const date = toDate(big, 600_000_000 * 1440)!;
      const t0 = Date.now();
      for (let i = 0; i < 20; i++) {
        festivalOn(big, "seed", date, P);
        nextFestival(big, "seed", date, P);
      }
      const ms = (Date.now() - t0) / 20;
      expect(ms).toBeLessThan(budget(25));
    },
  );
});
