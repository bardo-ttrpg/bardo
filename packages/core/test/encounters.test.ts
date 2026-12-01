// M14 part 1: an encounter table's conditions, which table fits a situation, and the checks
// time and travel make: GM-only dice, at most a few, and none where no table fits.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { TableFiles } from "../src/commands/table.ts";
import {
  conditionsFit,
  type EncounterConditions,
  type EncounterSituation,
  encounterValue,
  NO_CONDITIONS,
  serializeConditions,
  TIMES_OF_DAY,
  timeOfDay,
} from "../src/encounters/conditions.ts";
import {
  chanceFor,
  legChecks,
  MAX_ENCOUNTER_CHECKS,
  MAX_TIME_CHECKS,
  makeChecks,
  pickEncounterTable,
  timeChecks,
} from "../src/encounters/encounter.ts";
import { scriptedRng } from "../src/rng.ts";
import { parseTableFile, serializeTable } from "../src/tables/table.ts";
import { validatePack } from "../src/world/pack.ts";
import { DEFAULT_PACK as BUILTIN_PACK } from "../src/world/packs.ts";
import type { Entity } from "../src/world.ts";
import { lcgRng } from "./helpers.ts";

const file = (
  id: string,
  extra: string,
  gm = false,
): [string, NonNullable<ReturnType<TableFiles["get"]>>] => {
  const text = `---\nbardo: table\nid: ${id}\nname: "${id}"\n${gm ? "gm: true\n" : ""}${extra}---\n- a\n- b\n`;
  return [id, { text, parse: parseTableFile(text) }];
};
const files = (...f: ReturnType<typeof file>[]): TableFiles => new Map(f);
const at = (over: Partial<EncounterSituation> = {}): EncounterSituation => ({
  terrain: null,
  place: null,
  region: null,
  time: "morning",
  season: null,
  weather: null,
  ...over,
});
const place = (id: string, facts: Record<string, string> = {}): Entity => ({
  path: `places/${id}.md`,
  header: {
    kind: "place",
    id,
    name: id,
    at: null,
    exits: [],
    facts,
    counters: {},
    conditions: [],
    managed: {},
    secret: {},
    extra: [],
  },
  body: "",
});
const person = (id: string, atPlace: string): Entity => ({
  ...place(id),
  path: `characters/${id}.md`,
  header: { ...place(id).header, kind: "character", at: atPlace },
});

describe("an encounter table's conditions", () => {
  const word = fc.stringMatching(/^[a-z][a-z0-9-]{0,8}$/);
  const list = fc.uniqueArray(word, { minLength: 1, maxLength: 4 });
  const conditions = fc.record({
    terrain: fc.option(list, { nil: null }),
    place: fc.option(list, { nil: null }),
    region: fc.option(list, { nil: null }),
    time: fc.option(
      fc.uniqueArray(fc.constantFrom(...TIMES_OF_DAY), { minLength: 1 }),
      { nil: null },
    ),
    season: fc.option(list, { nil: null }),
    weather: fc.option(list, { nil: null }),
    chance: fc.option(fc.integer({ min: 0, max: 50 }), { nil: null }),
  }) as fc.Arbitrary<EncounterConditions>;

  it("are written and read back the same (property)", () => {
    fc.assert(
      fc.property(conditions, (c) => {
        const text = serializeTable({
          id: "t",
          name: "T",
          dice: null,
          gm: false,
          entries: ["a", "b"],
          text: null,
          encounter: c,
        });
        const p = parseTableFile(text);
        expect(p.ok && p.table.encounter).toEqual(c);
      }),
      { numRuns: 300 },
    );
  });

  it("a plain table has none, and an old table file reads as it did", () => {
    const p = parseTableFile(
      "---\nbardo: table\nid: t\nname: T\n---\n- a\n- b\n",
    );
    expect(p.ok && p.table.encounter).toBeUndefined();
    expect(p.ok && "encounter" in p.table).toBe(false);
  });

  it("refuse what they cannot read", () => {
    expect(encounterValue(NO_CONDITIONS, "chance", "51")).toBe("BAD_CHANCE");
    expect(encounterValue(NO_CONDITIONS, "chance", "-1")).toBe("BAD_CHANCE");
    expect(encounterValue(NO_CONDITIONS, "time", "noon")).toBe(
      "BAD_TIME_OF_DAY",
    );
    expect(encounterValue(NO_CONDITIONS, "terrain", "a, a")).toBe(
      "BAD_CONDITION",
    );
    expect(encounterValue(NO_CONDITIONS, "encounter", "yes")).toBe(
      "BAD_ENCOUNTER",
    );
    expect(serializeConditions(NO_CONDITIONS)).toEqual(["encounter: true"]);
  });

  it("fit a situation only when every condition they give holds its word (property)", () => {
    const sit = fc.record({
      terrain: fc.option(word, { nil: null }),
      place: fc.option(word, { nil: null }),
      region: fc.option(word, { nil: null }),
      time: fc.constantFrom(
        "morning",
        "afternoon",
        "evening",
        "night",
      ) as fc.Arbitrary<EncounterSituation["time"]>,
      season: fc.option(word, { nil: null }),
      weather: fc.option(word, { nil: null }),
    });
    fc.assert(
      fc.property(conditions, sit, (c, s) => {
        const each = (
          ["terrain", "place", "region", "season", "weather"] as const
        ).every(
          (k) =>
            c[k] === null ||
            (s[k] !== null && (c[k] ?? []).includes(s[k] ?? "")),
        );
        const time =
          c.time === null ||
          c.time.includes(s.time) ||
          (c.time.includes("day") &&
            (s.time === "morning" || s.time === "afternoon"));
        expect(conditionsFit(c, s)).toBe(each && time);
        expect(conditionsFit(NO_CONDITIONS, s)).toBe(true);
      }),
      { numRuns: 500 },
    );
  });

  it("read the time of day in quarters of the calendar's day", () => {
    expect(
      [0, 359, 360, 719, 720, 1079, 1080, 1439].map((m) => timeOfDay(m, 1440)),
    ).toEqual([
      "night",
      "night",
      "morning",
      "morning",
      "afternoon",
      "afternoon",
      "evening",
      "evening",
    ]);
    expect(timeOfDay(600 + 6000, 600)).toBe("night");
    expect(timeOfDay(300, 600)).toBe("afternoon");
  });
});

describe("which table fits", () => {
  it("the one that gives the most conditions, then the first by id; a GM-only one only for the GM", () => {
    const f = files(
      file("b-any", "encounter: true\n"),
      file("a-any", "encounter: true\n"),
      file("woods", "terrain: forest\n"),
      file("night-woods", "terrain: forest\ntime: night\n", true),
      file("plain", ""),
    );
    expect(pickEncounterTable(f, at(), false)?.id).toBe("a-any");
    expect(pickEncounterTable(f, at({ terrain: "forest" }), false)?.id).toBe(
      "woods",
    );
    expect(
      pickEncounterTable(f, at({ terrain: "forest", time: "night" }), false)
        ?.id,
    ).toBe("woods");
    expect(
      pickEncounterTable(f, at({ terrain: "forest", time: "night" }), true)?.id,
    ).toBe("night-woods");
    expect(pickEncounterTable(files(file("plain", "")), at(), true)).toBeNull();
  });

  it("a player table that names a GM-only one is weighed only for the GM", () => {
    const f = new Map([
      file("hidden", "", true),
      [
        "near",
        {
          text: "",
          parse: parseTableFile(
            "---\nbardo: table\nid: near\nname: N\nencounter: true\n---\n- {table:hidden}\n- b\n",
          ),
        },
      ],
    ]) as TableFiles;
    expect(pickEncounterTable(f, at(), false)).toBeNull();
    expect(pickEncounterTable(f, at(), true)?.id).toBe("near");
  });

  it("its chance: the table's, else the region's in the pack, else the pack's, else 15", () => {
    const t = (extra: string) => {
      const p = parseTableFile(
        `---\nbardo: table\nid: t\nname: T\n${extra}---\n- a\n- b\n`,
      );
      if (!p.ok) throw new Error(p.issue);
      return p.table;
    };
    const world = {
      seed: "s",
      pack: {
        ...BUILTIN_PACK,
        encounters: { chance: 9, regions: { north: 33 } },
      },
      calendar: null,
      geography: null,
      markets: null,
      history: null,
      minutesPerStage: 60,
    };
    expect(chanceFor(t("chance: 4\n"), at({ region: "north" }), world)).toBe(4);
    expect(
      chanceFor(t("encounter: true\n"), at({ region: "north" }), world),
    ).toBe(33);
    expect(
      chanceFor(t("encounter: true\n"), at({ region: "south" }), world),
    ).toBe(9);
    expect(chanceFor(t("encounter: true\n"), at(), null)).toBe(15);
  });
});

describe("the pack's encounters", () => {
  const base = JSON.parse(JSON.stringify(BUILTIN_PACK));
  it("are optional, and checked when given", () => {
    expect(validatePack(base).ok).toBe(true);
    expect(
      validatePack({
        ...base,
        encounters: { chance: 20, hours: 6, regions: { north: 10 } },
      }).ok,
    ).toBe(true);
    for (const bad of [
      { chance: 51 },
      { hours: 0 },
      { hours: 25 },
      { regions: { North: 5 } },
      { regions: { n: 60 } },
      { often: 1 },
      3,
    ])
      expect(validatePack({ ...base, encounters: bad }).ok).toBe(false);
  });
});

describe("the checks", () => {
  const world = (f: TableFiles) => ({
    files: f,
    world: null,
    entities: new Map([
      ["inn", place("inn")],
      ["wood", place("wood", { terrain: "forest" })],
      ["wren", person("wren", "inn")],
      ["tam", person("tam", "wood")],
    ]),
    calendar: null,
  });

  it("time passing checks at each mark of the hours, at every place a party character stands, a few at most (property)", () => {
    const w = world(files());
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100_000 }),
        fc.integer({ min: 1, max: 50_000 }),
        fc.integer({ min: 60, max: 1440 }),
        (from, span, every) => {
          const checks = timeChecks(from, from + span, every, w, [
            "wren",
            "tam",
          ]);
          const marks = new Set(checks.map((c) => c.minute));
          expect(marks.size).toBeLessThanOrEqual(MAX_TIME_CHECKS);
          for (const m of marks) {
            expect(m % every).toBe(0);
            expect(m).toBeGreaterThan(from);
            expect(m).toBeLessThanOrEqual(from + span);
          }
          expect(checks.length).toBe(marks.size * 2);
          expect(checks.every((c) => !c.offscreen)).toBe(true);
        },
      ),
      { numRuns: 300 },
    );
    expect(timeChecks(0, 239, 240, w, ["wren"])).toEqual([]);
    // review m15 r2 P3-2: a ten-year jump's checks spread over all of it, the last at its end
    for (const every of [60, 240, 360]) {
      const span = 3650 * 1440;
      const at = timeChecks(0, span, every, w, ["wren"]).map((c) => c.minute);
      expect(at).toHaveLength(MAX_TIME_CHECKS);
      expect(at[0]).toBe(every);
      expect(at.at(-1)).toBe(Math.floor(span / every) * every);
      const gaps = at.slice(1).map((m, i) => m - (at[i] ?? 0));
      for (const g of gaps)
        expect(Math.abs(g - span / (MAX_TIME_CHECKS - 1))).toBeLessThan(
          every * 2,
        );
    }
    expect(timeChecks(230, 245, 240, w, ["wren"])).toEqual([
      { place: "inn", minute: 240, offscreen: false },
    ]);
  });

  it("travel checks once per leg, where it arrives; off screen without a party character", () => {
    const data = {
      movers: ["hollis"],
      legs: [
        { to: "a", reach: 5 },
        { to: "b", reach: 9 },
      ],
    };
    expect(legChecks(data, ["wren"])).toEqual([
      { place: "a", minute: 5, offscreen: true },
      { place: "b", minute: 9, offscreen: true },
    ]);
    expect(
      legChecks({ ...data, movers: ["wren"] }, ["wren"]).every(
        (c) => !c.offscreen,
      ),
    ).toBe(true);
  });

  it("roll GM-only dice only where a table fits and its chance is above 0; a hit rolls the table (property)", () => {
    const f = files(
      file("woods", "terrain: forest\nchance: 50\n", true),
      file("never", "terrain: forest\ntime: night\nchance: 0\n"),
    );
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            place: fc.constantFrom("inn", "wood"),
            minute: fc.integer({ min: 0, max: 5000 }),
            offscreen: fc.boolean(),
          }),
          { maxLength: 20 },
        ),
        fc.integer({ min: 1, max: 1e6 }),
        (checks, seed) => {
          const made = makeChecks(checks, world(f), 9, 0, lcgRng(seed));
          const fitting = checks
            .slice(0, MAX_ENCOUNTER_CHECKS)
            .filter(
              (c) =>
                c.place === "wood" && timeOfDay(c.minute, 1440) !== "night",
            );
          expect(made.results.length).toBe(fitting.length);
          expect(made.rolls.every((r) => r.gm === true)).toBe(true);
          expect(new Set(made.rolls.map((r) => r.id)).size).toBe(
            made.rolls.length,
          );
          for (const r of made.results) {
            expect(r.table).toBe("woods");
            expect(r.hit).toBe(r.total <= 50);
            expect(r.entry === null).toBe(!r.hit);
          }
        },
      ),
      { numRuns: 200 },
    );
    const none = makeChecks(
      [{ place: "inn", minute: 0, offscreen: false }],
      world(f),
      9,
      0,
      scriptedRng([]),
    );
    expect(none.rolls).toEqual([]);
  });
});
