// Durations, the calendar file (ported from bardo_old apps/web/tests/unit/calendar-file, with
// ticks per day replaced by hours per day and the seeded corruption loop by fast-check) and the
// clock display.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type CalendarDef, toDate } from "../src/time/calendar.ts";
import {
  CALENDAR_PATH,
  MAX_CALENDAR_FILE_BYTES,
  parseCalendar,
  serializeCalendar,
} from "../src/time/calendarFile.ts";
import { formatClock } from "../src/time/clock.ts";
import {
  formatDuration,
  MAX_ADVANCE_DAYS,
  parseDuration,
} from "../src/time/duration.ts";

describe("durations", () => {
  it("reads minutes, hours and days, in that order of size", () => {
    const m = (s: string) => {
      const r = parseDuration(s);
      return r.ok ? r.minutes : r.code;
    };
    expect(m("30m")).toBe(30);
    expect(m("2h")).toBe(120);
    expect(m("3d")).toBe(3 * 1440);
    expect(m("1d4h")).toBe(1440 + 240);
    expect(m("1h30m")).toBe(90);
    expect(m("90m")).toBe(90);
    expect(m(" 2H ")).toBe(120);
    for (const bad of ["", "0m", "2", "h", "4h1d", "1.5h", "-2h", "2h2h", "x"])
      expect(m(bad)).toBe("BAD_DURATION");
    expect(m(`${MAX_ADVANCE_DAYS + 1}d`)).toBe("BAD_DURATION");
    expect(m(`${MAX_ADVANCE_DAYS}d`)).toBe(MAX_ADVANCE_DAYS * 1440);
  });
  it("a day lasts as long as the calendar's day", () => {
    const r = parseDuration("1d2h", 20 * 60);
    expect(r).toEqual({ ok: true, minutes: 20 * 60 + 120 });
    expect(formatDuration(20 * 60 + 120, 20 * 60)).toBe("1d2h");
  });
  it("never throws on arbitrary strings, and round-trips (property)", () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.string(),
          fc.stringMatching(/^(\d{1,3}d)?(\d{1,3}h)?(\d{1,4}m)?$/),
        ),
        fc.constantFrom(1440, 1200, 600),
        (s, day) => {
          const r = parseDuration(s, day);
          expect(typeof r.ok).toBe("boolean");
          if (r.ok) {
            expect(r.minutes).toBeGreaterThan(0);
            expect(parseDuration(formatDuration(r.minutes, day), day)).toEqual(
              r,
            );
          }
        },
      ),
      { numRuns: 2000 },
    );
    fc.assert(
      fc.property(fc.integer({ min: 1, max: MAX_ADVANCE_DAYS * 1440 }), (n) => {
        expect(parseDuration(formatDuration(n))).toEqual({
          ok: true,
          minutes: n,
        });
      }),
    );
  });
});

const cal: CalendarDef = {
  months: [
    { name: "Frost", days: 30 },
    { name: "Thaw", days: 30 },
    { name: "Bloom", days: 30 },
    { name: "Harvest", days: 30 },
  ],
  weekdays: ["Moonday", "Tideday", "Fireday"],
  leap: { every: 4, month: 1 },
  hoursPerDay: 24,
  start: { year: 1, month: 0, day: 1 },
  seasons: [
    { name: "Winter", startDay: 0 },
    { name: "Summer", startDay: 60 },
  ],
  moonPeriodDays: 28,
};
const issues = (t: string) => {
  const r = parseCalendar(t);
  return r.ok ? [] : r.issues;
};

describe("calendar file", () => {
  it("lives in rules/world/", () => {
    expect(CALENDAR_PATH).toBe("rules/world/calendar.md");
  });
  it("round-trips exactly", () => {
    const text = serializeCalendar(cal);
    const r = parseCalendar(text);
    expect(r).toEqual({ ok: true, calendar: cal });
    expect(serializeCalendar((r as { calendar: CalendarDef }).calendar)).toBe(
      text,
    );
    const plain = {
      ...cal,
      leap: null,
      seasons: [],
      moonPeriodDays: null,
    };
    expect(parseCalendar(serializeCalendar(plain))).toEqual({
      ok: true,
      calendar: plain,
    });
  });
  it("reports each kind of damage and repairs nothing", () => {
    const t = serializeCalendar(cal);
    expect(issues("x".repeat(MAX_CALENDAR_FILE_BYTES + 1))).toEqual([
      "TOO_LARGE",
    ]);
    expect(issues(t.replace(/v1/, "v9"))).toContain("UNSUPPORTED_VERSION");
    expect(issues(t.replace(/<!--.*-->\n/, ""))).toContain("BAD_HEADER");
    expect(issues(`${t}\nrandom words`)).toContain("UNKNOWN_LINE");
    expect(issues(t.replace("- Frost | 30", "- Frost | many"))).toContain(
      "BAD_RECORD",
    );
    expect(
      issues(t.replace("hours per day: 24", "hours per day: x")),
    ).toContain("BAD_FIELD");
    expect(issues(t.replace("hours per day: 24\n", ""))).toContain("BAD_FIELD");
    expect(
      issues(
        t.replace("hours per day: 24", "hours per day: 24\nhours per day: 20"),
      ),
    ).toContain("BAD_FIELD");
    // well-formed but not a usable calendar: seasons must start at day 0
    expect(issues(t.replace("- Winter | 0", "- Winter | 3"))).toEqual([
      "INVALID_CALENDAR",
    ]);
    expect(issues(t.replace("start: 1 | 1 | 1", "start: 1 | 0 | 1"))).toContain(
      "BAD_FIELD",
    );
  });
  it("never throws, or accepts an invalid calendar, under random corruptions (property)", () => {
    const text = serializeCalendar(cal);
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: text.length - 1 }),
        fc.integer({ min: 32, max: 121 }),
        (at, code) => {
          const junk = String.fromCharCode(code);
          const r = parseCalendar(
            text.slice(0, at) + junk + text.slice(at + 1),
          );
          if (r.ok)
            expect(parseCalendar(serializeCalendar(r.calendar))).toEqual(r);
        },
      ),
      { numRuns: 500 },
    );
  });
});

describe("the clock display", () => {
  it("without a calendar: Day N, HH:MM", () => {
    expect(formatClock(0, null)).toBe("Day 1, 00:00");
    expect(formatClock(8 * 60 + 5, null)).toBe("Day 1, 08:05");
    expect(formatClock(1440 * 2 + 61, null)).toBe("Day 3, 01:01");
  });
  it("with a calendar: weekday, day, month, year and the time of day", () => {
    expect(formatClock(0, cal)).toBe("Moonday 1 Frost, year 1, 00:00 (Winter)");
    expect(formatClock(1440 * 31 + 90, cal)).toBe(
      "Tideday 2 Thaw, year 1, 01:30 (Winter)",
    );
    expect(toDate(cal, 1440 * 61)?.month).toBe(2);
    const short = {
      ...cal,
      hoursPerDay: 20,
      seasons: [],
      moonPeriodDays: null,
    };
    expect(formatClock(20 * 60 + 30, short)).toBe(
      "Tideday 2 Frost, year 1, 00:30",
    );
  });
});

// Review m2 F9: an accepted calendar with one-day years and a start year near the cap used to
// loop forever once the date passed year 2,000,000.
describe("calendar dates stay bounded", () => {
  const tiny: CalendarDef = {
    months: [{ name: "Cycle", days: 1 }],
    weekdays: ["Day"],
    leap: null,
    hoursPerDay: 1,
    start: { year: 1_000_000, month: 0, day: 1 },
    seasons: [],
    moonPeriodDays: null,
  };
  it("dates a clock far past year 2,000,000", { timeout: 2000 }, () => {
    const d = toDate(tiny, 7 * 100_000 * 100 * 60);
    expect(d?.year).toBe(1_000_000 + 7 * 100_000 * 100);
    expect(formatClock(7 * 100_000 * 100 * 60, tiny)).toMatch(/year 71000000/);
  });
  it("every valid calendar dates every clock minute, quickly and consistently (property)", {
    timeout: 20_000,
  }, () => {
    const calendar = fc
      .record({
        months: fc.array(
          fc.record({
            name: fc.constantFrom("A", "B", "C"),
            days: fc.integer({ min: 1, max: 100 }),
          }),
          { minLength: 1, maxLength: 24 },
        ),
        leap: fc.option(
          fc.record({
            every: fc.integer({ min: 2, max: 10_000 }),
            month: fc.nat(),
          }),
        ),
        hoursPerDay: fc.integer({ min: 1, max: 100 }),
        year: fc.integer({ min: 1, max: 1_000_000 }),
        month: fc.nat(),
        day: fc.nat(),
      })
      .map(
        (c): CalendarDef => ({
          months: c.months,
          weekdays: ["W"],
          leap: c.leap
            ? { ...c.leap, month: c.leap.month % c.months.length }
            : null,
          hoursPerDay: c.hoursPerDay,
          start: {
            year: c.year,
            month: c.month % c.months.length,
            day:
              1 +
              (c.day %
                (c.months[c.month % c.months.length] as { days: number }).days),
          },
          seasons: [],
          moonPeriodDays: null,
        }),
      );
    fc.assert(
      fc.property(calendar, fc.nat({ max: 2 ** 40 }), (c, minute) => {
        const d = toDate(c, minute);
        if (d === null) return;
        expect(d.month).toBeGreaterThanOrEqual(0);
        expect(d.month).toBeLessThan(c.months.length);
        expect(d.day).toBeGreaterThanOrEqual(1);
        expect(d.year).toBeGreaterThanOrEqual(c.start.year);
        const next = toDate(c, minute + c.hoursPerDay * 60);
        if (next) expect(next.absoluteDay).toBe(d.absoluteDay + 1);
      }),
      { numRuns: 500 },
    );
  });
});
