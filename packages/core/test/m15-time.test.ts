// M15 part 3: long jumps, --until, recurring consequences, and old schedules.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import type { Plan } from "../src/commands/plan.ts";
import {
  advanceSpan,
  decideSchedule,
  decideTimeAdvance,
} from "../src/commands/time.ts";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import { isRefusal, type Refusal } from "../src/errors.ts";
import {
  defaultEngine,
  type EngineState,
  engineFields,
  MAX_CLOCK_MINUTES,
  parseEngine,
  readableEngine,
} from "../src/state.ts";
import type { CalendarDef } from "../src/time/calendar.ts";
import { clockView, parseClockDate } from "../src/time/clock.ts";
import { MAX_JUMP_DAYS } from "../src/time/duration.ts";
import { MAX_FIRED_PER_ADVANCE } from "../src/time/schedule.ts";
import type { CommitContext, Entity, Knowledge } from "../src/world.ts";

const ok = (r: unknown): Plan => {
  if (isRefusal(r)) throw new Error(`${r.code}: ${r.message}`);
  return r as Plan;
};
const code = (r: unknown) => (isRefusal(r) ? (r as Refusal).code : "OK");
const ent = (text: string): Entity => {
  const { header, body } = parseEntityFile(text);
  return { path: `${header!.kind}s/${header!.id}.md`, header: header!, body };
};
const entities = new Map(
  [
    ent('---\nbardo: place\nid: inn\nname: "Inn"\n---\n'),
    ent('---\nbardo: character\nid: wren\nname: "Wren"\nat: inn\n---\n'),
  ].map((e) => [e.header.id, e]),
);
const noKnowledge = (holder: string): Knowledge => ({
  path: `knowledge/${holder}.md`,
  holder,
  text: null,
  claims: [],
});
const world = {
  config: { ...defaultConfig("T"), party: ["wren"] },
  entities,
  calendar: null,
  knowledge: noKnowledge,
  session: null,
};
const ctx = (seq: number, state: EngineState): CommitContext => ({
  seq,
  ts: "2026-11-19T10:00:00.000Z",
  today: "2026-11-19",
  minute: state.clock,
  state,
});
const schedule = (
  state: EngineState,
  input: {
    in: string;
    every?: string;
    until?: string;
    count?: number;
    gm?: boolean;
  },
) =>
  decideSchedule(
    {
      text: "The bell tolls.",
      at: null,
      gm: input.gm ?? false,
      in: input.in,
      every: input.every ?? null,
      until: input.until ?? null,
      count: input.count ?? null,
    },
    world,
    ctx(2, state),
  );
const advance = (
  state: EngineState,
  input: { d?: string; until?: string },
  seq = 9,
) =>
  decideTimeAdvance(
    { duration: input.d ?? null, until: input.until ?? null, reason: null },
    world,
    ctx(seq, state),
  );
const DAY = 1440;
const calendar: CalendarDef = {
  months: [
    { name: "Thaw", days: 30 },
    { name: "Sowing", days: 30 },
    { name: "Harvest", days: 30 },
  ],
  weekdays: ["Moonday", "Restday", "Marketday"],
  leap: { every: 4, month: 2 },
  hoursPerDay: 24,
  start: { year: 412, month: 1, day: 14 },
  seasons: [{ name: "Spring", startDay: 0 }],
  moonPeriodDays: null,
};

describe("long jumps", () => {
  it("advances up to MAX_JUMP_DAYS in one event, and no further", () => {
    const p = ok(advance(defaultEngine, { d: `${MAX_JUMP_DAYS}d` }));
    expect((p.state as EngineState).clock).toBe(MAX_JUMP_DAYS * DAY);
    expect(code(advance(defaultEngine, { d: `${MAX_JUMP_DAYS + 1}d` }))).toBe(
      "BAD_DURATION",
    );
    expect(code(advance(defaultEngine, { d: "101d" }))).toBe("OK");
  });

  it("--until runs the clock to a date or to a consequence's next firing", () => {
    expect(
      advanceSpan(
        { duration: null, until: "day 3 08:00" },
        defaultEngine,
        null,
      ),
    ).toEqual({
      minutes: 2 * DAY + 480,
    });
    const s = ok(schedule(defaultEngine, { in: "5h" })).state as EngineState;
    expect(advanceSpan({ duration: null, until: "c1" }, s, null)).toEqual({
      minutes: 300,
    });
    const fired = ok(advance(s, { until: "c1" }));
    expect((fired.output as { fired: unknown[] }).fired).toHaveLength(1);
    for (const [until, want] of [
      ["c9", "UNKNOWN_CONSEQUENCE"],
      ["day 1", "BAD_DATE"],
      ["tomorrow", "BAD_DATE"],
      [`day ${MAX_JUMP_DAYS + 2}`, "BAD_DURATION"],
    ] as const)
      expect(code(advance(s, { until })), until).toBe(want);
    expect(code(advance(s, { d: "1h", until: "day 2" }))).toBe("USAGE");
    expect(code(advance(s, {}))).toBe("USAGE");
  });

  it("reads a date as the clock prints it", () => {
    const now = 0;
    for (let m = 0; m < 3 * 365 * DAY; m += 7919 * 13) {
      const text = clockView(m, calendar).text;
      const at = parseClockDate(text, calendar, now);
      expect(at, text).toBe(m);
    }
    // without a year: the next such date; without a time: its first minute
    expect(parseClockDate("15 Sowing", calendar, 0)).toBe(DAY);
    expect(parseClockDate("13 Sowing", calendar, 0)).toBe(
      parseClockDate("13 Sowing year 413", calendar, 0),
    );
    expect(parseClockDate("14 Sowing year 412 25:00", calendar, 0)).toBeNull();
    expect(parseClockDate("31 Sowing", calendar, 0)).toBeNull();
    expect(parseClockDate("1 Sowing year 412", calendar, 0)).toBeNull();
    expect(parseClockDate("day 2", null, 0)).toBe(DAY);
    // review m15 P3-2: a yearless date that is now is next year's; a wrong weekday is no date
    expect(parseClockDate("14 Sowing", calendar, 0)).toBe(
      parseClockDate("14 Sowing year 413", calendar, 0),
    );
    expect(parseClockDate("14 Sowing 08:00", calendar, 0)).toBe(480);
    const today = clockView(0, calendar).text;
    const weekday = today.split(" ")[0] ?? "";
    expect(parseClockDate(`${weekday} 14 Sowing year 412`, calendar, 0)).toBe(
      0,
    );
    const other = calendar.weekdays.find((w) => w !== weekday) ?? "";
    expect(
      parseClockDate(`${other} 14 Sowing year 412`, calendar, 0),
    ).toBeNull();
    expect(parseClockDate("2 Sowing", null, 0)).toBeNull();
    fc.assert(
      fc.property(fc.string(), (t) => {
        parseClockDate(t, calendar, 0);
        parseClockDate(t, null, 0);
      }),
    );
  });
});

describe("recurring consequences", () => {
  it("stores --every, --until and --count, and refuses them without --every or with a bad value", () => {
    const s = ok(
      schedule(defaultEngine, {
        in: "1h",
        every: "1d",
        until: "day 10",
        count: 5,
      }),
    ).state as EngineState;
    expect(s.schedule.pending[0]).toEqual({
      id: "c1",
      text: "The bell tolls.",
      due: 60,
      at: null,
      gm: false,
      made: 2,
      every: DAY,
      until: 9 * DAY,
      left: 5,
    });
    expect(readableEngine(s)).toBe(true);
    expect(code(schedule(defaultEngine, { in: "1h", count: 3 }))).toBe("USAGE");
    expect(code(schedule(defaultEngine, { in: "1h", until: "day 9" }))).toBe(
      "USAGE",
    );
    expect(code(schedule(defaultEngine, { in: "1h", every: "soon" }))).toBe(
      "BAD_DURATION",
    );
    expect(
      code(schedule(defaultEngine, { in: "2d", every: "1d", until: "day 1" })),
    ).toBe("BAD_DATE");
    expect(
      code(schedule(defaultEngine, { in: "1h", every: "1d", count: 0 })),
    ).toBe("USAGE");
  });

  it("property: every time comes in the advance it falls in, in order, one by one up to the budget and the rest summed, never late or lost", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            in: fc.integer({ min: 1, max: 3000 }),
            every: fc.integer({ min: 1, max: 900 }),
            count: fc.option(fc.integer({ min: 1, max: 400 }), {
              nil: undefined,
            }),
            until: fc.option(fc.integer({ min: 0, max: 20_000 }), {
              nil: undefined,
            }),
            gm: fc.boolean(),
          }),
          { minLength: 1, maxLength: 5 },
        ),
        fc.array(fc.integer({ min: 1, max: 6000 }), {
          minLength: 1,
          maxLength: 6,
        }),
        (specs, steps) => {
          let s: EngineState = defaultEngine;
          for (const x of specs) {
            const until = x.until === undefined ? undefined : x.in + x.until;
            const at = (m: number) =>
              `day ${Math.floor(m / DAY) + 1} ${String(Math.floor((m % DAY) / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
            s = ok(
              schedule(s, {
                in: `${x.in}m`,
                every: `${x.every}m`,
                ...(until === undefined ? {} : { until: at(until) }),
                ...(x.count === undefined ? {} : { count: x.count }),
                gm: x.gm,
              }),
            ).state as EngineState;
          }
          const made = new Map(s.schedule.pending.map((c) => [c.id, c]));
          /** Each one's times by `clock`. */
          const timesBy = (id: string, clock: number) => {
            const c = made.get(id);
            if (!c?.every) return 0;
            const last = Math.min(clock, c.until ?? Number.POSITIVE_INFINITY);
            return c.due > last
              ? 0
              : Math.min(
                  Math.floor((last - c.due) / c.every) + 1,
                  c.left ?? Infinity,
                );
          };
          const count = new Map<string, number>();
          let seq = 10;
          for (const m of steps) {
            const from = s.clock;
            const p = ok(advance(s, { d: `${m}m` }, seq++));
            const next = p.state as EngineState;
            const fired = (
              p.output as {
                fired: {
                  id: string;
                  gm: boolean;
                  due: number;
                  firedAt: number;
                  summedtimes?: number;
                }[];
              }
            ).fired;
            const at = fired.map((f) => f.firedAt);
            expect(at).toEqual([...at].sort((a, b) => a - b));
            for (const gm of [false, true])
              expect(
                fired.filter((f) => f.gm === gm && f.summedtimes === undefined)
                  .length,
              ).toBeLessThanOrEqual(MAX_FIRED_PER_ADVANCE);
            for (const f of fired) {
              // at its own time, inside this advance: never late
              expect(f.firedAt).toBeGreaterThan(from);
              expect(f.firedAt).toBeLessThanOrEqual(next.clock);
              count.set(f.id, (count.get(f.id) ?? 0) + (f.summedtimes ?? 1));
            }
            expect(
              next.schedule.pending.filter((c) => c.due <= next.clock),
            ).toEqual([]);
            s = next;
            for (const id of made.keys())
              expect(count.get(id) ?? 0, id).toBe(timesBy(id, s.clock));
          }
        },
      ),
      { numRuns: 60 },
    );
  });

  it("each time is its own claim and session line; past the budget the rest are summed at the last of them", () => {
    const s = ok(schedule(defaultEngine, { in: "1h", every: "1d", count: 3 }))
      .state as EngineState;
    const p = ok(advance(s, { d: "5d" }));
    const fired = (p.output as { fired: { id: string; due: number }[] }).fired;
    expect(fired.map((f) => [f.id, f.due])).toEqual([
      ["c1", 60],
      ["c1", 60 + DAY],
      ["c1", 60 + 2 * DAY],
    ]);
    expect((p.state as EngineState).schedule.pending).toEqual([]);
    const k = p.changes.find((c) => c.path === "knowledge/wren.md");
    const text = k && "content" in k ? String(k.content) : "";
    expect(text.match(/about:event:ev-9\.c1\.t\d+/g)?.length ?? 0).toBe(3);
    const session = p.changes.find((c) => c.path.startsWith("sessions/"));
    const lines =
      session && "content" in session ? String(session.content) : "";
    expect(lines).toContain("ev-9 c1.t60 -->");
    expect(lines).toContain(`ev-9 c1.t${60 + 2 * DAY} -->`);

    const hourly = ok(schedule(defaultEngine, { in: "1h", every: "1h" }))
      .state as EngineState;
    const q = ok(advance(hourly, { d: "10d" }));
    const all = (
      q.output as { fired: { firedAt: number; summedtimes?: number }[] }
    ).fired;
    expect(all).toHaveLength(MAX_FIRED_PER_ADVANCE + 1);
    const sum = all.at(-1);
    expect(sum?.summedtimes).toBe(240 - MAX_FIRED_PER_ADVANCE);
    expect(sum?.firedAt).toBe(240 * 60);
    expect((q.state as EngineState).schedule.pending[0]?.due).toBe(241 * 60);
    // review m15 r2 P3-3: the session line of a sum says how many times, as the claim does
    const qs = q.changes.find((c) => c.path.startsWith("sessions/"));
    expect(qs && "content" in qs ? String(qs.content) : "").toContain(
      `- The bell tolls. (${240 - MAX_FIRED_PER_ADVANCE} times) <!-- ev-9 c1.t${(MAX_FIRED_PER_ADVANCE + 1) * 60}-${240 - MAX_FIRED_PER_ADVANCE} -->`,
    );
    const wk = q.changes.find((c) => c.path === "knowledge/wren.md");
    expect(wk && "content" in wk ? String(wk.content) : "").toContain(
      `The bell tolls. (${240 - MAX_FIRED_PER_ADVANCE} times)`,
    );
  });

  it("review m15 P2-2: a one-off is never crowded out by a recurring one: it fires at its own time in a long jump", () => {
    let s = ok(schedule(defaultEngine, { in: "1h", every: "1d" }))
      .state as EngineState;
    s = ok(
      decideSchedule(
        { text: "The dam bursts.", in: "200d", at: null, gm: false },
        world,
        ctx(3, s),
      ),
    ).state as EngineState;
    const p = ok(advance(s, { d: `${MAX_JUMP_DAYS}d` }));
    const fired = (p.output as { fired: { id: string; firedAt: number }[] })
      .fired;
    expect(fired.find((f) => f.id === "c2")?.firedAt).toBe(200 * DAY);
    expect(p.warnings).toEqual([]);
    expect((p.state as EngineState).schedule.pending.map((c) => c.id)).toEqual([
      "c1",
    ]);
  });

  it("review m15 r2 P3-1: a recurring one ends when its next time would pass the clock's end", () => {
    const near: EngineState = {
      ...defaultEngine,
      clock: MAX_CLOCK_MINUTES - 2000,
      schedule: {
        next: 2,
        pending: [
          {
            id: "c1",
            text: "The bell tolls.",
            due: MAX_CLOCK_MINUTES - 1990,
            at: null,
            gm: false,
            made: 1,
            every: 2 * DAY,
          },
        ],
      },
    };
    const p = ok(advance(near, { d: "1h" }));
    expect((p.output as { fired: unknown[] }).fired).toHaveLength(1);
    const after = p.state as EngineState;
    expect(after.schedule.pending).toEqual([]);
    expect(readableEngine(after)).toBe(true);
    expect(code(advance(after, { d: "1h" }, 10))).toBe("OK");
  });

  it("review m15 P2-3: an endless recurring one keeps a bounded state: its next time, never a growing number", () => {
    let s = ok(schedule(defaultEngine, { in: "10m", every: "1m" }))
      .state as EngineState;
    for (let i = 0; i < 5; i++) {
      s = ok(advance(s, { d: `${MAX_JUMP_DAYS}d` }, 10 + i))
        .state as EngineState;
      expect(readableEngine(s)).toBe(true);
      expect(Object.keys(s.schedule.pending[0] ?? {}).sort()).toEqual([
        "at",
        "due",
        "every",
        "gm",
        "id",
        "made",
        "text",
      ]);
    }
  });
});

describe("old schedules", () => {
  it("a state.json written before M15 (no recurrence fields) reads and fires as before", () => {
    const old = {
      clock: 0,
      schedule: {
        next: 2,
        pending: [
          { id: "c1", text: "Rain.", due: 30, at: null, gm: false, made: 1 },
        ],
      },
    };
    const e = parseEngine(old);
    expect(e).not.toBeNull();
    expect(engineFields(e as EngineState)).toEqual(old);
    const p = ok(advance(e as EngineState, { d: "1h" }));
    const fired = (p.output as { fired: Record<string, unknown>[] }).fired;
    expect(fired).toHaveLength(1);
    expect(fired[0]).not.toHaveProperty("recurs");
    expect(p.data.fired).toEqual([
      expect.not.objectContaining({ recurs: expect.anything() }),
    ]);
  });

  it("refuses a damaged recurrence, as any damaged state", () => {
    const base = {
      id: "c1",
      text: "Rain.",
      due: 30,
      at: null,
      gm: false,
      made: 1,
    };
    for (const bad of [
      { every: 0 },
      { every: 60, until: 10 },
      { every: 60, left: 0 },
      { until: 100 },
      { left: 3 },
    ])
      expect(
        parseEngine({
          clock: 0,
          schedule: { next: 2, pending: [{ ...base, ...bad }] },
        }),
        JSON.stringify(bad),
      ).toBeNull();
  });
});
