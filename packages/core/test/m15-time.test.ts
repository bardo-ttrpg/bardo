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
    expect(s.schedule.pending[0]).toMatchObject({
      due: 60,
      every: DAY,
      until: 9 * DAY,
      left: 5,
      n: 1,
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

  it("property: every occurrence fires once, in time order, as many as --count and --until allow, whatever the advances", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            in: fc.integer({ min: 1, max: 3000 }),
            every: fc.integer({ min: 1, max: 900 }),
            count: fc.option(fc.integer({ min: 1, max: 40 }), {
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
          const expected = new Map<string, number[]>();
          for (const x of specs) {
            const until = x.until === undefined ? undefined : x.in + x.until;
            const p = schedule(s, {
              in: `${x.in}m`,
              every: `${x.every}m`,
              ...(until === undefined
                ? {}
                : {
                    until: `day ${Math.floor(until / DAY) + 1} ${String(Math.floor((until % DAY) / 60)).padStart(2, "0")}:${String(until % 60).padStart(2, "0")}`,
                  }),
              ...(x.count === undefined ? {} : { count: x.count }),
              gm: x.gm,
            });
            const st = ok(p).state as EngineState;
            const c = st.schedule.pending.at(-1);
            if (!c) throw new Error("not scheduled");
            const times: number[] = [];
            for (
              let t = c.due;
              (c.until === undefined || t <= c.until) &&
              (c.left === undefined || times.length < c.left) &&
              t <= 40_000;
              t += c.every ?? 1
            )
              times.push(t);
            expected.set(c.id, times);
            s = st;
          }
          const made = new Map(s.schedule.pending.map((c) => [c.id, c]));
          const c0 = (id: string) => made.get(id);
          const got = new Map<string, number[]>();
          let last = -1;
          let seq = 10;
          const run = (minutes: number) => {
            const p = ok(advance(s, { d: `${minutes}m` }, seq++));
            const fired = (
              p.output as {
                fired: { id: string; n?: number; due: number; gm: boolean }[];
              }
            ).fired;
            for (const gm of [false, true])
              expect(
                fired.filter((f) => f.gm === gm).length,
              ).toBeLessThanOrEqual(MAX_FIRED_PER_ADVANCE);
            const byTime = fired.map((f) => f.due);
            expect(byTime).toEqual([...byTime].sort((a, b) => a - b));
            for (const f of fired) {
              expect(f.due).toBeLessThanOrEqual((p.state as EngineState).clock);
              got.set(f.id, [...(got.get(f.id) ?? []), f.due]);
              expect(f.n).toBe(got.get(f.id)?.length);
            }
            last = Math.max(last, ...byTime);
            s = p.state as EngineState;
          };
          for (const m of steps) run(m);
          // what is due by now fired, or waits (deferred past the cap), never lost
          for (const [id, times] of expected) {
            const fired = got.get(id) ?? [];
            expect(fired).toEqual(times.slice(0, fired.length));
            const pending = s.schedule.pending.find((c) => c.id === id);
            if (fired.length < times.length)
              expect(pending?.due).toBe(times[fired.length]);
            else if (c0(id)?.until !== undefined || c0(id)?.left !== undefined)
              expect(pending).toBeUndefined();
          }
        },
      ),
      { numRuns: 60 },
    );
  });

  it("each occurrence is its own claim and session line, so a long jump that fires one many times teaches each", () => {
    const s = ok(schedule(defaultEngine, { in: "1h", every: "1d", count: 3 }))
      .state as EngineState;
    const p = ok(advance(s, { d: "5d" }));
    const fired = (p.output as { fired: { id: string; n?: number }[] }).fired;
    expect(fired.map((f) => [f.id, f.n])).toEqual([
      ["c1", 1],
      ["c1", 2],
      ["c1", 3],
    ]);
    expect((p.state as EngineState).schedule.pending).toEqual([]);
    const k = p.changes.find((c) => c.path === "knowledge/wren.md");
    const text = k && "content" in k ? String(k.content) : "";
    expect(text.match(/about:event:ev-9\.c1\.\d/g)?.length ?? 0).toBe(3);
    const session = p.changes.find((c) => c.path.startsWith("sessions/"));
    const lines =
      session && "content" in session ? String(session.content) : "";
    expect(lines).toContain("ev-9 c1.1 -->");
    expect(lines).toContain("ev-9 c1.3 -->");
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
    expect(fired[0]).not.toHaveProperty("n");
    expect(p.data.fired).toEqual([
      expect.not.objectContaining({ n: expect.anything() }),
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
      { every: 0, n: 1 },
      { every: 60 },
      { every: 60, n: 0 },
      { every: 60, n: 1, until: 10 },
      { every: 60, n: 1, left: 0 },
      { n: 1 },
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
