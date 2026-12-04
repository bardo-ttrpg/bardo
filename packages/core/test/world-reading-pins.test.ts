// How check's world section and validateWrite read the world's files today (refactor
// m5-world-reader): pinned before they are built on one reader. Pure, no store.
import { describe, expect, it } from "vitest";
import { validateWrite } from "../src/campaign/fileKinds.ts";
import { checkCampaign } from "../src/commands/check.ts";
import { sha256Hex } from "../src/hash.ts";
import {
  CALENDAR_PATH,
  GEOGRAPHY_PATH,
  HISTORY_PATH,
  MARKETS_PATH,
  NEUTRAL_PACK,
  PACK_PATH,
  serializeGeography,
  serializeHistory,
  serializeMarkets,
  serializePack,
} from "../src/index.ts";
import { type DiceLine, type EventLine, parseLog } from "../src/log/events.ts";

const file = (path: string, text: string) => ({
  path,
  text,
  hash: sha256Hex(text),
});
const config = JSON.stringify({
  bardo: 1,
  name: "T",
  party: [],
  dice: null,
  style: { tone: null, narration: null },
});
const place = (id: string) =>
  file(`places/${id}.md`, `---\nbardo: place\nid: ${id}\nname: "${id}"\n---\n`);
const logs = {
  events: parseLog<EventLine>("", () => null),
  dice: parseLog<DiceLine>("", () => null),
};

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
const NONSENSE = "nonsense\n";

type World = {
  geography?: string;
  history?: string;
  markets?: string;
  calendar?: string;
  pack?: string | null;
};
const checked = (w: World) => {
  const files = [
    place("ashford"),
    ...(w.geography !== undefined ? [file(GEOGRAPHY_PATH, w.geography)] : []),
    ...(w.history !== undefined ? [file(HISTORY_PATH, w.history)] : []),
    ...(w.markets !== undefined ? [file(MARKETS_PATH, w.markets)] : []),
    ...(w.calendar !== undefined ? [file(CALENDAR_PATH, w.calendar)] : []),
  ];
  const r = checkCampaign({
    configText: config,
    files,
    ...logs,
    ...(w.pack === undefined ? {} : { packText: w.pack }),
  });
  const world = (i: { code: string }) => i.code !== "DANGLING_EXIT";
  return {
    errors: r.errors.filter(world),
    warnings: r.warnings.filter(world),
  };
};
const codes = (xs: readonly { code: string }[]) => xs.map((x) => x.code);

describe("check's world section", () => {
  it("passes a sound world and a campaign with no world files", () => {
    const sound = checked({ geography, history, markets });
    expect(sound).toEqual({ errors: [], warnings: [] });
    expect(checked({})).toEqual({ errors: [], warnings: [] });
    expect(checked({ pack: null })).toEqual({ errors: [], warnings: [] });
  });

  it("BAD_PACK is an error, at the pack's path, and the pack's fields are named", () => {
    const { errors, warnings } = checked({ pack: "{}" });
    expect(warnings).toEqual([]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ code: "BAD_PACK", path: PACK_PATH });
    expect(errors[0]?.message).toMatch(
      /^The world pack does not read: bardo must be 1; .*\. Fix it, or run bardo world pack use default\.$/,
    );
    expect(codes(checked({ pack: "{ nope" }).errors)).toEqual(["BAD_PACK"]);
  });

  it("BAD_WORLD_FILE is an error per file, at its path", () => {
    for (const [key, path, what] of [
      ["geography", GEOGRAPHY_PATH, "The world geography does not read"],
      ["history", HISTORY_PATH, "The world history does not read"],
      ["markets", MARKETS_PATH, "The world markets do not read"],
    ] as const) {
      const { errors } = checked({ [key]: NONSENSE });
      expect(errors, key).toEqual([
        {
          code: "BAD_WORLD_FILE",
          message: `${what} (BAD_HEADER, UNKNOWN_LINE).`,
          path,
        },
      ]);
    }
  });

  it("BAD_CALENDAR is an error", () => {
    const { errors } = checked({ calendar: NONSENSE });
    expect(errors).toEqual([
      {
        code: "BAD_CALENDAR",
        message:
          "The calendar does not read (BAD_FIELD, BAD_HEADER); time shows as Day N, HH:MM until it is fixed.",
        path: CALENDAR_PATH,
      },
    ]);
  });

  it("markets are read without the pack's goods: a lacking good is PACK_LACKS_GOOD at the pack, not BAD_WORLD_FILE", () => {
    const pack = serializePack(NEUTRAL_PACK); // lacks grain
    const { errors } = checked({ geography, markets, pack });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({
      code: "PACK_LACKS_GOOD",
      path: PACK_PATH,
    });
    expect(errors[0]?.message).toContain("(grain)");
    // a pack that does not read is reported alone: its goods cannot be asked about
    expect(
      codes(checked({ geography, markets, pack: "{ nope" }).errors),
    ).toEqual(["BAD_PACK"]);
  });

  it("the other findings keep their severity", () => {
    const swamp = serializeGeography({
      places: [
        {
          id: "north",
          kind: "region",
          parent: null,
          terrain: "swamp",
          name: "N",
        },
        {
          id: "ashford",
          kind: "settlement",
          parent: "ghost",
          terrain: "plains",
          name: "Ashford",
        },
      ],
      routes: [],
    });
    const r = checked({ geography: swamp });
    expect(codes(r.warnings)).toEqual(["UNKNOWN_TERRAIN"]);
    expect(codes(r.errors)).toEqual(["UNKNOWN_REFERENCE"]);
    // a history or market naming a settlement the geography lacks
    const other = checked({
      geography,
      history,
      markets: markets.replace(/ashford/g, "elsewhere"),
    });
    expect(codes(other.warnings)).toEqual(["UNKNOWN_REFERENCE"]);
    expect(codes(checked({ history }).warnings)).toEqual(["BAD_HISTORY"]);
    // a settlement with no place file under places/
    const lone = serializeGeography({
      places: [
        {
          id: "north",
          kind: "region",
          parent: null,
          terrain: "plains",
          name: "N",
        },
        {
          id: "bree",
          kind: "settlement",
          parent: "north",
          terrain: "plains",
          name: "B",
        },
      ],
      routes: [],
    });
    expect(codes(checked({ geography: lone }).warnings)).toEqual([
      "WORLD_PLACE_MISSING",
    ]);
  });
});

describe("validateWrite of the world's files", () => {
  it("accepts files that read, and reads markets without the pack's goods", () => {
    expect(validateWrite(GEOGRAPHY_PATH, geography)).toBeNull();
    expect(validateWrite(HISTORY_PATH, history)).toBeNull();
    expect(validateWrite(MARKETS_PATH, markets)).toBeNull();
    expect(
      validateWrite(MARKETS_PATH, markets.replace(/grain/g, "not-in-any-pack")),
    ).toBeNull();
    expect(validateWrite(PACK_PATH, serializePack(NEUTRAL_PACK))).toBeNull();
    expect(validateWrite(GEOGRAPHY_PATH, null)).toBeNull();
  });

  it("refuses BAD_INPUT with the path and the issues", () => {
    for (const path of [GEOGRAPHY_PATH, HISTORY_PATH, MARKETS_PATH])
      expect(validateWrite(path, NONSENSE), path).toMatchObject({
        code: "BAD_INPUT",
        message: `${path} would not read back: BAD_HEADER, UNKNOWN_LINE.`,
      });
    expect(validateWrite(PACK_PATH, "{ nope")).toMatchObject({
      code: "BAD_INPUT",
      message: `${PACK_PATH} would not read back: is not valid JSON.`,
    });
    expect(validateWrite(PACK_PATH, "{}")).toMatchObject({
      code: "BAD_INPUT",
    });
  });

  it("refuses TOO_LARGE for a world file over 1 MB", () => {
    const big = `${geography}\n${"x".repeat(1024 * 1024)}`;
    for (const path of [GEOGRAPHY_PATH, HISTORY_PATH, MARKETS_PATH])
      expect(validateWrite(path, big), path).toMatchObject({
        code: "TOO_LARGE",
        message: `${path} would be larger than 1 MB.`,
      });
  });

  it("does not check the calendar, which has no parser here", () => {
    expect(validateWrite(CALENDAR_PATH, NONSENSE)).toBeNull();
  });
});
