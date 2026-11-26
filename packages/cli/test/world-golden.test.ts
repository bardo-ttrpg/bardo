// The world engine against the OLD world modules, byte for byte. golden/world-golden.json was
// produced by golden/generate-golden.mts running the old storyteller code (bardo_old) from a
// scratch folder; this test makes the same calls on the port with the default pack, and the
// JSON of each result must equal the old JSON exactly.
import { readFileSync } from "node:fs";
import {
  type CalendarDef,
  climateIn,
  type EconomyProfile,
  EMPTY_CANON,
  eraOf,
  eventPercent,
  expandRegion,
  festivalOn,
  festivalPercent,
  festivalsOfYear,
  generateCalendar,
  generateRoutine,
  goodNames,
  joinRegions,
  makeName,
  moonName,
  nextFestival,
  DEFAULT_PACK as P,
  type Proposal,
  personName,
  priceAt,
  priceAtSeason,
  ROLES,
  recentEvents,
  regionCulture,
  regionHistory,
  rngFrom,
  route,
  settlementEconomy,
  signText,
  simulate,
  subSeed,
  toDate,
  tradeQuote,
  validateGraph,
  weatherOn,
  weatherText,
  withProposal,
} from "@bardo/core";
import { describe, expect, it } from "vitest";

const golden = JSON.parse(
  readFileSync(new URL("./golden/world-golden.json", import.meta.url), "utf8"),
) as { seeds: string[]; fixture: Record<string, Record<string, unknown>> };
const same = (actual: unknown, expected: unknown) =>
  expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));

const GEN = { place: 2, route: 1, economy: 1, history: 1, culture: 1 };
const V1 = { place: 1, route: 1, economy: 1, history: 1 };
const dnaOf = (seed: string, generators: Record<string, number>) => ({
  seed,
  generators,
  constraints: {},
});
// The old fixed calendar, in minutes (one old tick was one day there).
const fixedCal: CalendarDef = {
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

describe("world engine goldens: the default pack equals the old modules byte for byte", () => {
  it("uses at least five seeds", () => {
    expect(golden.seeds.length).toBeGreaterThanOrEqual(5);
  });
  for (const seed of golden.seeds) {
    const g = golden.fixture[seed] as Record<string, unknown>;
    const dna = dnaOf(seed, GEN);
    const proposals: Proposal[] = [0, 1, 2].map((o) =>
      expandRegion(dna, EMPTY_CANON, o, P),
    );
    const canon = proposals.reduce(withProposal, EMPTY_CANON);
    const regionIds = proposals.map(
      (p) => p.places.find((x) => x.kind === "region")?.id as string,
    );
    const regionCanon = (p: Proposal) => ({
      places: Object.fromEntries(p.places.map((x) => [x.id, x])),
      links: {},
      noLink: [],
    });

    describe(`seed ${seed}`, () => {
      it("geography", () => {
        same(proposals, g.geography);
        same(expandRegion(dnaOf(seed, V1), EMPTY_CANON, 0, P), g.geographyV1);
        same(validateGraph(canon, P), g.validate);
        const settlements = Object.values(canon.places)
          .filter((p) => p.kind === "settlement")
          .map((p) => p.id)
          .sort();
        same(
          settlements.length >= 2
            ? route(canon, settlements[0] as string, settlements[1] as string)
            : null,
          g.route,
        );
      });
      it("names", () => {
        same(
          regionIds.map((r) => regionCulture(dna, r, P).record),
          g.cultures,
        );
        same(
          regionIds.map((r) => {
            const c = regionCulture(dna, r, P).record;
            return [0, 1, 2, 3, 4, 5, 6, 7].map((k) =>
              makeName(
                c,
                rngFrom(subSeed(dna, "culture", [r, "test", String(k)])),
              ),
            );
          }),
          g.names,
        );
        same(
          regionIds.map((r) =>
            ["p0", "p1", "baker", "guard-7"].map((id) =>
              personName(dna, r, id, P),
            ),
          ),
          g.people,
        );
      });
      it("joining two regions", () => {
        same(
          joinRegions(canon, regionIds[0] as string, regionIds[1] as string),
          g.join,
        );
      });
      it("history", () => {
        same(
          proposals.map((p) => regionHistory(dna, regionCanon(p))),
          g.history,
        );
      });
      it("economy", () => {
        const economy = proposals.map((p) =>
          p.places
            .filter((x) => x.kind === "settlement")
            .map(
              (x) =>
                settlementEconomy(dna, regionCanon(p), x.id, P)?.record ?? null,
            ),
        );
        same(economy, g.economy);
        const profiles = economy.flat() as EconomyProfile[];
        same(
          profiles.map((pr) => ({
            plain: goodNames(P).map((good) => priceAt(pr, good, P)),
            seasons: [0, 1, 2, 3].map((s) =>
              goodNames(P).map((good) => priceAtSeason(pr, good, s, 4, P)),
            ),
            festival: goodNames(P).map((good) =>
              festivalPercent(good, true, P),
            ),
          })),
          g.prices,
        );
        same(
          profiles.length >= 2
            ? goodNames(P).map((good) =>
                tradeQuote(
                  canon,
                  profiles[0] as EconomyProfile,
                  profiles[1] as EconomyProfile,
                  good,
                  P,
                ),
              )
            : [],
          g.trade,
        );
      });
      it("weather", () => {
        same(
          (["mild", "hot", "cold"] as const).map((climate) =>
            Array.from({ length: 20 }, (_, day) =>
              weatherOn(
                regionIds[0] as string,
                `place-${seed.slice(0, 4)}`,
                day * 7,
                climate,
                P,
              ),
            ),
          ),
          g.weather,
        );
        // the GM's forecast is weatherOn day by day (M14 deleted forecast, which was that loop)
        same(
          {
            ok: true,
            days: Array.from({ length: 31 }, (_, i) => {
              const r = weatherOn(
                regionIds[1] as string,
                "square",
                100 + i,
                "mild",
                P,
              );
              return r.ok ? r.weather : r;
            }),
          },
          g.forecast,
        );
        same(
          ["plains", "desert", "mountain", "marsh"].flatMap((t) =>
            ["Winter", "summer", "winter "].map((s) => climateIn(t, s, P)),
          ),
          g.climates,
        );
      });
      it("a generated calendar", () => {
        const old = g.calendar as {
          ok: true;
          calendar: Omit<CalendarDef, "hoursPerDay">;
        };
        const now = generateCalendar(seed, 24, P);
        expect(now.ok).toBe(true);
        if (!now.ok) return;
        // The old calendar counted ticks and carried an id and a version; the rest is equal.
        const {
          id: _id,
          version: _v,
          ticksPerDay: _t,
          ...rest
        } = old.calendar as unknown as Record<string, unknown>;
        const { hoursPerDay: _h, ...mine } = now.calendar;
        same(mine, rest);
      });
      it("festivals", () => {
        const gen = generateCalendar(seed, 24, P);
        if (!gen.ok) throw new Error("calendar");
        const cals = [fixedCal, gen.calendar];
        same(
          cals.map((c) =>
            [1, 2, 3, 4, 5, 6, 412].map((y) => festivalsOfYear(c, seed, y, P)),
          ),
          g.festivals,
        );
        same(
          cals.map((c) =>
            [0, 5, 31, 64, 100, 119, 250, 365, 600].map((day) => {
              const date = toDate(c, day * 24 * 60);
              if (!date) throw new Error("date");
              return {
                on: festivalOn(c, seed, date, P),
                next: nextFestival(c, seed, date, P),
              };
            }),
          ),
          g.festivalOn,
        );
      });
      it("simulation", () => {
        const profiles = proposals[0]?.places
          .filter((x) => x.kind === "settlement")
          .map(
            (x) =>
              settlementEconomy(
                dna,
                regionCanon(proposals[0] as Proposal),
                x.id,
                P,
              )?.record as EconomyProfile,
          ) as EconomyProfile[];
        const r = regionIds[0] as string;
        const whole = simulate(r, profiles, 0, 1800, P);
        same(whole, g.simulation);
        // seeded replay: two halves give the same events as the whole span
        const a = simulate(r, profiles, 0, 850, P);
        const b = simulate(r, profiles, 850, 1800, P);
        if (!a.ok || !b.ok || !whole.ok) throw new Error("simulate");
        same([...a.events, ...b.events], whole.events);
        same(
          [0, 29, 30, 95, 400].map((day) => recentEvents(r, profiles, day, P)),
          g.recent,
        );
        same(
          profiles.flatMap((pr) =>
            goodNames(P).map((good) =>
              [0, 45, 300, 3000].map((day) =>
                eventPercent(whole.events, pr.settlementId, good, day),
              ),
            ),
          ),
          g.eventPercent,
        );
      });
      it("routines", () => {
        same(
          [1440, 24, 6].flatMap((tpd) =>
            ROLES.map((role) =>
              generateRoutine(seed, "baker", role, "house", "oven", {
                minutesPerDay: tpd,
                weekdays: 7,
              }),
            ),
          ),
          g.routines,
        );
      });
    });
  }
  it("moon, sign, weather and era words", () => {
    const t = golden.fixture.text as Record<string, unknown>;
    same(
      [0, 1, 2, 3, 4, 5, 6, 7, 8, -1].map((p) => moonName(p, P)),
      t.moon,
    );
    same(
      ["shortage", "glut", "caravan", "odd"].map((k) => signText(k, "salt", P)),
      t.signs,
    );
    same(
      ["clear", "rain", "fog", "storm", "snow", "heatwave", "odd"].map((k) =>
        weatherText(k, P),
      ),
      t.weather,
    );
    same(
      [1, 249, 250, 499, 500, 799, 800, 1000].map((y) => eraOf(y, P)),
      t.eras,
    );
  });
});
