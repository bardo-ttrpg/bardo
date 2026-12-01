// readWorld: what the world is, from the texts of its files alone (refactor m5-world-reader).
// The default pack when pack.json is absent, when a file counts as broken, markets read
// against the pack's goods, and the warnings views show.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  CALENDAR_PATH,
  DEFAULT_MINUTES_PER_STAGE,
  DEFAULT_PACK,
  GEOGRAPHY_PATH,
  HISTORY_PATH,
  MARKETS_PATH,
  NEUTRAL_PACK,
  PACK_PATH,
  parseMarkets,
  readCalendar,
  readWorld,
  serializeGeography,
  serializeHistory,
  serializeMarkets,
  serializePack,
  type WorldTexts,
} from "../src/index.ts";

const geography = serializeGeography({
  places: [
    { id: "north", kind: "region", parent: null, terrain: "plains", name: "N" },
    {
      id: "ashford",
      kind: "settlement",
      parent: "north",
      terrain: "plains",
      name: "Ashford",
    },
  ],
  routes: [],
});
const markets = serializeMarkets([
  { settlementId: "ashford", size: 2, produces: ["grain"], needs: ["salt"] },
]);
const history = serializeHistory([
  {
    id: "founded_0123456789abcdef0123",
    kind: "founded",
    year: 5,
    settlementId: "ashford",
    otherId: null,
    causes: [],
  },
]);
const calendar = `# Calendar
<!-- bardo:calendar v1 -->
hours per day: 24
start: 412 | 2 | 14
leap: none

## Months
- Thawmonth | 30
- Sowing | 30

## Weekdays
- Moonday
- Hearthday

## Seasons
- Spring | 0
- Summer | 30
`;
const NONSENSE = "nonsense\n";
const none: WorldTexts = {
  pack: null,
  calendar: null,
  geography: null,
  history: null,
  markets: null,
};
const read = (
  t: Partial<WorldTexts>,
  settings?: Parameters<typeof readWorld>[1],
) => readWorld({ ...none, ...t }, settings);
const warned = (path: string, what: string) => ({
  code: "BAD_WORLD_FILE",
  message: `${path} does not read (${what}), so the world is left out. Run bardo check.`,
  path,
});

describe("readWorld: the default world", () => {
  it("with no file at all is the default pack and nothing else, not broken, no warning", () => {
    const r = read({});
    expect(r.world).toEqual({
      seed: null,
      pack: DEFAULT_PACK,
      calendar: null,
      geography: null,
      markets: null,
      history: null,
      atlas: null,
      minutesPerStage: DEFAULT_MINUTES_PER_STAGE,
    });
    expect(r.broken).toBe(false);
    expect(r.warnings).toEqual([]);
    expect(r.packExists).toBe(false);
    expect(r.calendarExists).toBe(false);
    expect(r.parsed).toEqual({
      pack: null,
      calendar: null,
      geography: null,
      history: null,
      markets: null,
      atlas: null,
    });
  });

  it("takes the seed and the minutes per stage from bardo.json's world", () => {
    expect(
      read({}, { seed: "deadbeef", minutesPerStage: 30 }).world,
    ).toMatchObject({ seed: "deadbeef", minutesPerStage: 30 });
    expect(read({}, { seed: "deadbeef" }).world).toMatchObject({
      seed: "deadbeef",
      minutesPerStage: DEFAULT_MINUTES_PER_STAGE,
    });
    expect(read({}, {}).world.seed).toBeNull();
  });
});

describe("readWorld: each file", () => {
  it("reads every file that reads", () => {
    const r = read({
      pack: serializePack(NEUTRAL_PACK),
      calendar,
      geography,
      history,
      markets: markets.replace(/grain/g, "food"),
    });
    expect(r.broken).toBe(false);
    expect(r.warnings).toEqual([]);
    expect(r.packExists).toBe(true);
    expect(r.calendarExists).toBe(true);
    expect(r.world.pack.name).toBe("neutral");
    expect(r.world.calendar?.start).toBeDefined();
    expect(r.world.geography?.places).toHaveLength(2);
    expect(r.world.history).toHaveLength(1);
    expect(r.world.markets?.[0]?.produces).toEqual(["food"]);
  });

  it("a pack that does not read leaves the world out and stands the default pack in", () => {
    for (const text of ["{ nope", "{}"]) {
      const r = read({ pack: text, geography });
      expect(r.broken).toBe(true);
      expect(r.world.pack).toBe(DEFAULT_PACK);
      expect(r.world.geography).not.toBeNull();
      expect(r.warnings).toEqual([
        warned(PACK_PATH, "its schema does not hold"),
      ]);
      expect(r.packExists).toBe(true);
      expect(r.parsed.pack?.ok).toBe(false);
    }
  });

  it("a geography, history or markets file that does not read is left out, with its issues", () => {
    for (const [slot, path] of [
      ["geography", GEOGRAPHY_PATH],
      ["history", HISTORY_PATH],
      ["markets", MARKETS_PATH],
    ] as const) {
      const r = read({ [slot]: NONSENSE });
      expect(r.broken, slot).toBe(true);
      expect(r.world[slot], slot).toBeNull();
      expect(r.warnings, slot).toEqual([
        warned(path, "BAD_HEADER, UNKNOWN_LINE"),
      ]);
      expect(r.parsed[slot]?.ok, slot).toBe(false);
    }
  });

  it("a calendar that does not read is a warning, not a broken world", () => {
    const r = read({ calendar: NONSENSE, geography });
    expect(r.broken).toBe(false);
    expect(r.world.calendar).toBeNull();
    expect(r.world.geography).not.toBeNull();
    expect(r.calendarExists).toBe(true);
    expect(r.warnings).toEqual([
      {
        code: "BAD_CALENDAR",
        message: `${CALENDAR_PATH} does not read (BAD_FIELD, BAD_HEADER), so time shows as Day N, HH:MM. Run bardo check.`,
        path: CALENDAR_PATH,
      },
    ]);
    expect(r.parsed.calendar?.ok).toBe(false);
  });

  it("history is left out when the caller passes no text for it, and warns of nothing", () => {
    const r = read({ geography, markets });
    expect(r.world.history).toBeNull();
    expect(r.broken).toBe(false);
  });

  it("warns in a fixed order: calendar, pack, geography, markets, history", () => {
    const r = read({
      pack: "{}",
      calendar: NONSENSE,
      geography: NONSENSE,
      history: NONSENSE,
      markets: NONSENSE,
    });
    expect(r.warnings.map((w) => w.path)).toEqual([
      CALENDAR_PATH,
      PACK_PATH,
      GEOGRAPHY_PATH,
      MARKETS_PATH,
      HISTORY_PATH,
    ]);
  });
});

describe("readWorld: markets against the pack's goods", () => {
  it("reads markets whose goods the pack holds", () => {
    expect(read({ markets }).world.markets).toHaveLength(1);
  });

  it("leaves out markets that name a good the pack lacks, as BAD_PROFILE", () => {
    const r = read({ pack: serializePack(NEUTRAL_PACK), markets });
    expect(r.world.markets).toBeNull();
    expect(r.broken).toBe(true);
    expect(r.warnings).toEqual([warned(MARKETS_PATH, "BAD_PROFILE")]);
  });

  it("still shows the file as it reads without the pack, for check and pack use", () => {
    const r = read({ pack: serializePack(NEUTRAL_PACK), markets });
    expect(r.parsed.markets).toEqual(parseMarkets(markets));
    expect(r.parsed.markets?.ok).toBe(true);
  });

  it("checks the goods against the default pack when the pack does not read", () => {
    expect(read({ pack: "{}", markets }).world.markets).toHaveLength(1);
    const odd = markets.replace(/grain/g, "zzgood");
    expect(read({ pack: "{}", markets: odd }).world.markets).toBeNull();
  });

  it("reports a file that is broken twice over with the issues of the read against the goods", () => {
    const twice = `${markets}- ashford | 2 | zzgood | -\n- ashford | 2 | grain | -\n`;
    const r = read({ markets: twice });
    const against = parseMarkets(
      twice,
      DEFAULT_PACK.goods.map((g) => g.name),
    );
    expect(against.ok).toBe(false);
    if (against.ok) return;
    expect(r.warnings).toEqual([
      warned(MARKETS_PATH, against.issues.join(", ")),
    ]);
  });
});

describe("readCalendar", () => {
  it("gives the calendar, or null with no warning when there is no file", () => {
    expect(readCalendar(calendar).calendar).not.toBeNull();
    expect(readCalendar(calendar).warnings).toEqual([]);
    expect(readCalendar(null)).toMatchObject({ calendar: null, warnings: [] });
  });
  it("gives null and BAD_CALENDAR when the file does not read", () => {
    const r = readCalendar(NONSENSE);
    expect(r.calendar).toBeNull();
    expect(r.warnings.map((w) => w.code)).toEqual(["BAD_CALENDAR"]);
  });
});

describe("readWorld: invariants", () => {
  const text = (valid: string) =>
    fc.constantFrom<string | null>(null, valid, NONSENSE, "{ nope");
  const texts = fc.record({
    pack: fc.constantFrom<string | null>(
      null,
      serializePack(NEUTRAL_PACK),
      serializePack(DEFAULT_PACK),
      "{}",
    ),
    calendar: text(calendar),
    geography: text(geography),
    history: text(history),
    markets: text(markets),
  });
  it("is broken exactly when a world file warns; a file that is out is null; the pack falls back to the default", () => {
    fc.assert(
      fc.property(texts, (t) => {
        const r = readWorld(t, undefined);
        const bad = r.warnings.filter((w) => w.code === "BAD_WORLD_FILE");
        expect(r.broken).toBe(bad.length > 0);
        for (const w of r.warnings) expect(w.path).toBeDefined();
        expect(r.warnings.map((w) => w.path)).toEqual(
          [...r.warnings.map((w) => w.path)].sort(
            (a, b) =>
              [
                CALENDAR_PATH,
                PACK_PATH,
                GEOGRAPHY_PATH,
                MARKETS_PATH,
                HISTORY_PATH,
              ].indexOf(a as string) -
              [
                CALENDAR_PATH,
                PACK_PATH,
                GEOGRAPHY_PATH,
                MARKETS_PATH,
                HISTORY_PATH,
              ].indexOf(b as string),
          ),
        );
        if (t.geography === null || t.geography === NONSENSE)
          expect(r.world.geography).toBeNull();
        if (t.history === null || t.history === NONSENSE)
          expect(r.world.history).toBeNull();
        if (t.markets === null || t.markets === NONSENSE)
          expect(r.world.markets).toBeNull();
        if (t.pack === null || t.pack === "{}")
          expect(r.world.pack).toBe(DEFAULT_PACK);
        expect(r.packExists).toBe(t.pack !== null);
        expect(r.calendarExists).toBe(t.calendar !== null);
        expect(readWorld(t, undefined)).toEqual(r);
      }),
    );
  });
});
