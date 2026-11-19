// Generates the M3 world-engine golden fixtures from the OLD storyteller world modules (the
// bardo_old repository), so the port can be checked byte for byte against them.
//
//   pnpm dlx tsx generate-golden.mts <old storyteller src dir> <output json>
//
// It runs outside both repositories (the session scratchpad) and imports the old modules by
// absolute path. Only this script and its JSON output are committed, never the old code.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [, , oldSrc, out] = process.argv;
if (!oldSrc || !out) {
  console.error(
    "usage: generate-golden.mts <old storyteller src dir> <out.json>",
  );
  process.exit(1);
}
const load = (rel: string) =>
  import(pathToFileURL(join(oldSrc, `${rel}.ts`)).href);

const dnaM = await load("world/dna");
const culture = await load("world/culture");
const geo = await load("world/geography");
const join_ = await load("world/joinRegions");
const history = await load("world/history");
const economy = await load("world/economy");
const weather = await load("world/weather");
const festivals = await load("world/festivals");
const simulation = await load("world/simulation");
const routineGen = await load("world/routineGen");
const calendarGen = await load("world/calendarGen");
const calendar = await load("time/calendar");
const moonText = await load("world/moonText");
const signText = await load("world/signText");

export const SEEDS = [
  "00000000",
  "a1b2c3d4",
  "deadbeefcafebabe",
  "0123456789abcdef0123456789abcdef",
  "ffffffff",
  "7f3e9c21",
];
const REGION_GENERATORS = {
  place: 2,
  route: 1,
  economy: 1,
  history: 1,
  culture: 1,
};
const V1 = { place: 1, route: 1, economy: 1, history: 1 };
const dnaOf = (seed: string, generators: Record<string, number>) => ({
  seed,
  generators: { ...generators },
  constraints: {},
});

// A fixed calendar (the old tests' shape), plus the generated one per seed.
const fixedCal = {
  id: "ember",
  version: 1,
  months: [
    { name: "Frost", days: 30 },
    { name: "Bloom", days: 30 },
    { name: "Sun", days: 31 },
    { name: "Harvest", days: 29 },
  ],
  weekdays: ["a", "b", "c", "d", "e"],
  leap: { every: 4, month: 3 },
  ticksPerDay: 1,
  start: { year: 1, month: 0, day: 1 },
  seasons: [
    { name: "winter", startDay: 0 },
    { name: "spring", startDay: 30 },
    { name: "summer", startDay: 60 },
    { name: "autumn", startDay: 91 },
  ],
  moonPeriodDays: 10,
};

const fixture: Record<string, unknown> = {};
for (const seed of SEEDS) {
  const dna = dnaOf(seed, REGION_GENERATORS);
  const v1 = dnaOf(seed, V1);
  const g: Record<string, unknown> = {};

  // geography: three regions with the generators world seed uses, one with v1 names
  const proposals = [0, 1, 2].map((o) =>
    geo.expandRegion(dna, geo.EMPTY_CANON, o),
  );
  g.geography = proposals;
  g.geographyV1 = geo.expandRegion(v1, geo.EMPTY_CANON, 0);
  const canon = proposals.reduce(
    (c: unknown, p: unknown) => geo.withProposal(c, p),
    geo.EMPTY_CANON,
  );
  g.validate = geo.validateGraph(canon);
  const settlements = Object.values(canon.places as Record<string, any>)
    .filter((p) => p.kind === "settlement")
    .map((p) => p.id)
    .sort();
  g.route =
    settlements.length >= 2
      ? geo.route(canon, settlements[0], settlements[1])
      : null;

  // names
  const regionIds = proposals.map(
    (p: any) => p.places.find((x: any) => x.kind === "region").id,
  );
  g.cultures = regionIds.map(
    (r: string) => culture.regionCulture(dna, r).record,
  );
  g.names = regionIds.map((r: string) => {
    const c = culture.regionCulture(dna, r).record;
    return [0, 1, 2, 3, 4, 5, 6, 7].map((k) =>
      culture.makeName(
        c,
        dnaM.rngFrom(dnaM.subSeed(dna, "culture", [r, "test", String(k)])),
      ),
    );
  });
  g.people = regionIds.map((r: string) =>
    ["p0", "p1", "baker", "guard-7"].map((id) =>
      culture.personName(dna, r, id),
    ),
  );

  // joining region 0 and 1
  g.join = join_.joinRegions(canon, regionIds[0], regionIds[1]);

  // history and economy, region by region as world seed does it
  g.history = proposals.map((p: any) => {
    const c = {
      places: Object.fromEntries(p.places.map((x: any) => [x.id, x])),
      links: {},
      noLink: [],
    };
    return history.regionHistory(dna, c);
  });
  g.economy = proposals.map((p: any) => {
    const c = {
      places: Object.fromEntries(p.places.map((x: any) => [x.id, x])),
      links: {},
      noLink: [],
    };
    return p.places
      .filter((x: any) => x.kind === "settlement")
      .map((x: any) => economy.settlementEconomy(dna, c, x.id).record);
  });
  const profiles = (g.economy as any[]).flat();
  g.prices = profiles.map((pr: any) => ({
    plain: economy.GOODS.map((good: string) => economy.priceAt(pr, good)),
    seasons: [0, 1, 2, 3].map((s) =>
      economy.GOODS.map((good: string) =>
        economy.priceAtSeason(pr, good, s, 4),
      ),
    ),
    festival: economy.GOODS.map((good: string) =>
      economy.festivalPercent(good, true),
    ),
  }));
  g.trade =
    profiles.length >= 2
      ? economy.GOODS.map((good: string) =>
          economy.tradeQuote(canon, profiles[0], profiles[1], good),
        )
      : [];

  // weather
  g.weather = (["mild", "hot", "cold"] as const).map((climate) =>
    Array.from({ length: 20 }, (_, day) =>
      weather.weatherOn(
        regionIds[0],
        `place-${seed.slice(0, 4)}`,
        day * 7,
        climate,
      ),
    ),
  );
  g.forecast = weather.forecast(regionIds[1], "square", 100, 31, "mild");
  g.climates = ["plains", "desert", "mountain", "marsh"].flatMap((t) =>
    ["Winter", "summer", "winter "].map((s) => weather.climateIn(t, s)),
  );

  // festivals
  const gen = calendarGen.generateCalendar(seed, 1440);
  g.calendar = gen;
  const cals = [fixedCal, gen.calendar];
  g.festivals = cals.map((c) =>
    [1, 2, 3, 4, 5, 6, 412].map((y) => festivals.festivalsOfYear(c, seed, y)),
  );
  g.festivalOn = cals.map((c) =>
    [0, 5, 31, 64, 100, 119, 250, 365, 600].map((tick) => {
      const ticks = tick * c.ticksPerDay;
      const date = calendar.toDate(c, ticks);
      return {
        on: festivals.festivalOn(c, seed, date),
        next: festivals.nextFestival(c, seed, date),
      };
    }),
  );

  // simulation
  const regionProfiles = (g.economy as any[])[0];
  g.simulation = simulation.simulate(regionIds[0], regionProfiles, 0, 1800);
  g.recent = [0, 29, 30, 95, 400].map((day) =>
    simulation.recentEvents(regionIds[0], regionProfiles, day),
  );
  const events = (g.simulation as any).ok ? (g.simulation as any).events : [];
  g.eventPercent = regionProfiles.flatMap((pr: any) =>
    economy.GOODS.map((good: string) =>
      [0, 45, 300, 3000].map((day) =>
        simulation.eventPercent(events, pr.settlementId, good, day),
      ),
    ),
  );

  // routines
  g.routines = [1440, 24, 6].flatMap((tpd) =>
    routineGen.ROLES.map((role: string) =>
      routineGen.generateRoutine(seed, "baker", role, "house", "oven", {
        ...fixedCal,
        ticksPerDay: tpd,
        weekdays: ["a", "b", "c", "d", "e", "f", "g"],
      }),
    ),
  );

  fixture[seed] = g;
}
fixture.text = {
  moon: [0, 1, 2, 3, 4, 5, 6, 7, 8, -1].map((p) => moonText.moonName(p)),
  signs: ["shortage", "glut", "caravan", "odd"].map((k) =>
    signText.signText(k, "salt"),
  ),
  weather: ["clear", "rain", "fog", "storm", "snow", "heatwave", "odd"].map(
    (k) => signText.weatherText(k),
  ),
  eras: [1, 249, 250, 499, 500, 799, 800, 1000].map((y) => history.eraOf(y)),
};

writeFileSync(out, `${JSON.stringify({ seeds: SEEDS, fixture })}\n`);
console.log(`wrote ${out}`);
