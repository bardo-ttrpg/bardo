// Invariants of the world generators that used to live in comments (m5 no-comments):
// names stay short, a generated calendar always validates, and a seed plan reports counts only.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_PACK,
  decideWorldSeed,
  generateCalendar,
  isRefusal,
  makeName,
  parseConfig,
  parseEntityFile,
  personName,
  regionCulture,
  rngFrom,
  subSeed,
  validateCalendar,
  type WorldDna,
} from "../src/index.ts";
import { written } from "./helpers.ts";

const dnaOf = (seed: string): WorldDna => ({
  seed,
  generators: { culture: 1 },
  constraints: {},
});
const seedArb = fc.stringMatching(/^[0-9a-f]{8,16}$/);

describe("culture names", () => {
  it("a place name is 14 characters or fewer, a person name 3 to 10, and both are capitalised (property)", () => {
    fc.assert(
      fc.property(seedArb, fc.stringMatching(/^[a-z]{3,8}$/), (seed, id) => {
        const dna = dnaOf(seed);
        const culture = regionCulture(dna, "reg", DEFAULT_PACK).record;
        const rng = rngFrom(subSeed(dna, "culture", [id]));
        for (let i = 0; i < 5; i++) {
          const place = makeName(culture, rng);
          expect(place.length).toBeLessThanOrEqual(14);
          expect(place[0]).toBe(place[0]?.toUpperCase());
        }
        const person = personName(dna, "reg", id, DEFAULT_PACK);
        expect(person.length).toBeGreaterThanOrEqual(3);
        expect(person.length).toBeLessThanOrEqual(10);
        expect(person[0]).toBe(person[0]?.toUpperCase());
      }),
    );
  });
  it("a person's name is fixed by the seed, the region and the person, whatever was drawn before", () => {
    const dna = dnaOf("a1b2c3d4");
    const first = personName(dna, "reg", "p1", DEFAULT_PACK);
    personName(dna, "reg", "p2", DEFAULT_PACK);
    expect(personName(dna, "reg", "p1", DEFAULT_PACK)).toBe(first);
  });
});

describe("a generated calendar", () => {
  it("always validates, has no leap rule, and is fixed by the seed (property)", () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 64 }),
        fc.integer({ min: 1, max: 100 }),
        (seed, hours) => {
          const a = generateCalendar(seed, hours, DEFAULT_PACK);
          expect(a.ok).toBe(true);
          if (!a.ok) return;
          expect(validateCalendar(a.calendar)).toEqual([]);
          expect(a.calendar.leap).toBeNull();
          expect(a.calendar.hoursPerDay).toBe(hours);
          expect(generateCalendar(seed, hours, DEFAULT_PACK)).toEqual(a);
        },
      ),
    );
  });
  it("refuses a bad seed, bad hours or a pack too small, by code", () => {
    expect(generateCalendar("", 24, DEFAULT_PACK)).toEqual({
      ok: false,
      code: "BAD_SEED",
    });
    expect(generateCalendar("x".repeat(65), 24, DEFAULT_PACK)).toEqual({
      ok: false,
      code: "BAD_SEED",
    });
    expect(generateCalendar("s", 0, DEFAULT_PACK)).toEqual({
      ok: false,
      code: "BAD_HOURS",
    });
    expect(generateCalendar("s", 101, DEFAULT_PACK)).toEqual({
      ok: false,
      code: "BAD_HOURS",
    });
    expect(generateCalendar("s", 2.5, DEFAULT_PACK)).toEqual({
      ok: false,
      code: "BAD_HOURS",
    });
    const small = {
      ...DEFAULT_PACK,
      calendar: {
        ...DEFAULT_PACK.calendar,
        months: DEFAULT_PACK.calendar.months.slice(0, 11),
      },
    };
    expect(generateCalendar("s", 24, small)).toEqual({
      ok: false,
      code: "BAD_PACK",
    });
  });
});

describe("a world seed plan", () => {
  const config = parseConfig(
    '{"bardo":1,"name":"T","party":[],"dice":null,"style":{"tone":null,"narration":null}}\n',
  );
  if (!config.ok) throw new Error(config.message);
  const state = {
    config: config.config,
    entities: new Map(),
    paths: new Set<string>(),
  };
  const plan = decideWorldSeed(
    {
      seed: "a1b2c3d4",
      fresh: "ffffffff",
      regions: 2,
      joins: [],
      routines: false,
    },
    {
      ...state,
      pack: DEFAULT_PACK,
      packExists: false,
      calendar: null,
      calendarExists: false,
      geography: null,
      history: null,
      markets: null,
    },
  );
  it("reports counts only: no place name, id or seed in the output, summary or data", () => {
    if (isRefusal(plan)) throw new Error(plan.message);
    expect(
      Object.values(plan.output).every(
        (v) => typeof v === "number" || v === "seed",
      ),
    ).toBe(true);
    const readable = JSON.stringify({
      o: plan.output,
      s: plan.summary,
      d: plan.data,
    });
    expect(readable).not.toContain("a1b2c3d4");
    const names = plan.changes
      .filter((c) => c.path.startsWith("places/"))
      .map((c) => parseEntityFile(written(c)).header?.name as string);
    expect(names.length).toBeGreaterThan(0);
    for (const n of names) expect(readable).not.toContain(n);
  });
});
