// bardo world seed, decided in core over an in-memory campaign: deterministic, idempotent, never
// writing over an existing file, refusing conflicts whole, and within its caps.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  ATLAS_PATH,
  CALENDAR_PATH,
  type CampaignConfig,
  contentOf,
  DEFAULT_PACK,
  decideWorldSeed,
  type Entity,
  GEOGRAPHY_PATH,
  HISTORY_PATH,
  isRefusal,
  isRemoval,
  isValidId,
  MARKETS_PATH,
  NEUTRAL_PACK,
  PACK_PATH,
  type Plan,
  parseAtlas,
  parseCalendar,
  parseConfig,
  parseEntityFile,
  parseGeography,
  parseHistory,
  parseMarkets,
  parsePack,
  type SeedInput,
  type SeedState,
  serializePack,
  validatePack,
  validateWrite,
  type WorldPack,
} from "../src/index.ts";
import { written } from "./helpers.ts";

type Files = Map<string, string>;

const BASE: [string, string][] = [
  [
    "bardo.json",
    '{"bardo":1,"name":"T","party":["wren"],"dice":null,"style":{"tone":null,"narration":null}}\n',
  ],
  [
    "places/square.md",
    '---\nbardo: place\nid: square\nname: "The Square"\nexits:\n  - inn: 4\n---\nA square.\n',
  ],
  [
    "places/inn.md",
    '---\nbardo: place\nid: inn\nname: "The Inn"\nexits:\n  - square: 4\n---\nAn inn.\n',
  ],
  [
    "characters/wren.md",
    '---\nbardo: character\nid: wren\nname: "Wren"\nat: inn\n---\n',
  ],
  [
    "npcs/hollis.md",
    '---\nbardo: npc\nid: hollis\nname: "Hollis"\nat: inn\n---\nThe innkeeper.\n',
  ],
];
const campaign = (extra: [string, string][] = []): Files =>
  new Map([...BASE, ...extra]);

/** The state world seed decides from, read from the in-memory files. */
function stateOf(files: Files): SeedState {
  const c = parseConfig(files.get("bardo.json") as string);
  if (!c.ok) throw new Error(c.message);
  const entities = new Map<string, Entity>();
  const paths = new Set<string>();
  for (const [path, text] of files)
    if (/^(characters|npcs|places|things)\//.test(path)) {
      paths.add(path);
      const { header, body } = parseEntityFile(text);
      if (header) entities.set(header.id, { path, header, body });
    }
  const packText = files.get(PACK_PATH);
  const parsedPack = packText ? parsePack(packText) : null;
  const pack = parsedPack?.ok ? parsedPack.pack : DEFAULT_PACK;
  const cal = files.get(CALENDAR_PATH);
  const calendar = cal ? parseCalendar(cal) : null;
  const doc = <D>(p: { ok: true; doc: D } | { ok: false } | null) =>
    p?.ok ? p.doc : null;
  const text = (p: string) => files.get(p);
  return {
    config: c.config as CampaignConfig,
    entities,
    paths,
    pack,
    packExists: packText !== undefined,
    calendar: calendar?.ok ? calendar.calendar : null,
    calendarExists: cal !== undefined,
    geography: doc(
      text(GEOGRAPHY_PATH)
        ? parseGeography(text(GEOGRAPHY_PATH) as string, pack)
        : null,
    ),
    history: doc(
      text(HISTORY_PATH)
        ? parseHistory(text(HISTORY_PATH) as string, pack)
        : null,
    ),
    atlas: doc(
      text(ATLAS_PATH) ? parseAtlas(text(ATLAS_PATH) as string) : null,
    ),
    factions: false,
    markets: doc(
      text(MARKETS_PATH) ? parseMarkets(text(MARKETS_PATH) as string) : null,
    ),
  };
}
const input = (over: Partial<SeedInput> = {}): SeedInput => ({
  seed: "a1b2c3d4",
  fresh: "ffffffff",
  regions: 2,
  joins: [],
  routines: false,
  ...over,
});
const seeded = (files: Files, over: Partial<SeedInput> = {}): Plan => {
  const p = decideWorldSeed(input(over), stateOf(files));
  if (isRefusal(p)) throw new Error(`${p.code}: ${p.message}`);
  return p;
};
const apply = (files: Files, p: Plan): Files => {
  const out = new Map(files);
  for (const c of p.changes)
    if (isRemoval(c)) out.delete(c.path);
    else out.set(c.path, c.content);
  return out;
};

describe("world seed", () => {
  it("creates places with exits, the world files, the pack, a calendar and the seed", () => {
    const p = seeded(campaign());
    const paths = p.changes.map((c) => c.path);
    for (const f of [
      GEOGRAPHY_PATH,
      HISTORY_PATH,
      MARKETS_PATH,
      PACK_PATH,
      CALENDAR_PATH,
      "bardo.json",
    ])
      expect(paths).toContain(f);
    const places = p.changes.filter((c) => c.path.startsWith("places/"));
    expect(places.length).toBeGreaterThan(3);
    for (const c of places) {
      const { header } = parseEntityFile(written(c));
      expect(header?.kind).toBe("place");
      expect(c.path).toBe(`places/${header?.id}.md`);
      expect(header?.exits.length).toBeGreaterThan(0);
      for (const x of header?.exits ?? [])
        expect(x.minutes).toBeGreaterThanOrEqual(60);
    }
    const after = apply(campaign(), p);
    expect(parseConfig(after.get("bardo.json") as string)).toMatchObject({
      ok: true,
      config: { world: { seed: "a1b2c3d4" } },
    });
    // every world file reads back, and every exit leads to a place
    const st = stateOf(after);
    expect(
      st.geography && st.history && st.markets && st.calendar,
    ).toBeTruthy();
    for (const e of st.entities.values())
      for (const x of e.header.exits)
        expect(st.entities.get(x.to)?.header.kind).toBe("place");
  });

  it("is deterministic: the same seed and pack give byte-identical files", () => {
    expect(seeded(campaign()).changes).toEqual(seeded(campaign()).changes);
    const other = seeded(campaign(), { seed: "a1b2c3d5" }).changes;
    expect(other).not.toEqual(seeded(campaign()).changes);
  });

  it("uses the campaign's pack, and minutesPerStage for exit minutes", () => {
    const neutral = campaign([
      [PACK_PATH, `${JSON.stringify(NEUTRAL_PACK, null, 2)}\n`],
    ]);
    const p = seeded(neutral);
    expect(p.changes.map((c) => c.path)).not.toContain(PACK_PATH);
    expect(p.changes).not.toEqual(seeded(campaign()).changes);
    const slow = campaign();
    slow.set(
      "bardo.json",
      '{"bardo":1,"name":"T","party":["wren"],"dice":null,"world":{"minutesPerStage":5},"style":{"tone":null,"narration":null}}\n',
    );
    const minutes = seeded(slow)
      .changes.filter((c) => c.path.startsWith("places/"))
      .flatMap((c) => parseEntityFile(written(c)).header?.exits ?? [])
      .map((x) => x.minutes as number);
    expect(Math.min(...minutes)).toBe(5);
    expect(minutes.every((m) => m % 5 === 0)).toBe(true);
  });

  it("is idempotent: a second run creates nothing", () => {
    const once = apply(campaign(), seeded(campaign()));
    expect(seeded(once).changes).toEqual([]);
    expect(seeded(once, { regions: null, seed: null }).changes).toEqual([]);
    const withRoutines = apply(once, seeded(once, { routines: true }));
    expect(seeded(withRoutines, { routines: true }).changes).toEqual([]);
  });

  it("grows the world when asked for more regions, writing only new files and new roads", () => {
    const one = apply(campaign(), seeded(campaign(), { regions: 1 }));
    const p = seeded(one, { regions: 3 });
    for (const c of p.changes) {
      const before = one.get(c.path);
      if (before === undefined || c.path.startsWith("rules/world/")) continue;
      // an existing place only gains exits, appended
      const a = parseEntityFile(before).header;
      const b = parseEntityFile(written(c)).header;
      expect(b?.exits.slice(0, a?.exits.length)).toEqual(a?.exits);
      expect({ ...b, exits: [] }).toEqual({ ...a, exits: [] });
    }
  });

  it("refuses a seed that differs from bardo.json's", () => {
    const once = apply(campaign(), seeded(campaign()));
    const r = decideWorldSeed(input({ seed: "00000000" }), stateOf(once));
    expect(isRefusal(r) && r.code).toBe("WORLD_CONFLICT");
  });

  it("refuses the whole run when a generated id or path is already used", () => {
    const p = seeded(campaign());
    const first = p.changes.find((c) => c.path.startsWith("places/")) as {
      path: string;
    };
    const id = first.path.slice("places/".length, -3);
    // the same id held by an NPC
    const npc = campaign([
      [
        `npcs/${id}.md`,
        `---\nbardo: npc\nid: ${id}\nname: "X"\nat: inn\n---\n`,
      ],
    ]);
    const r = decideWorldSeed(input(), stateOf(npc));
    expect(isRefusal(r) && r.code).toBe("WORLD_CONFLICT");
    expect(isRefusal(r) && r.message).toContain(id);
    // a note (no bardo header) at the path
    const note = campaign([[first.path, "Just notes.\n"]]);
    const n = decideWorldSeed(input(), stateOf(note));
    expect(isRefusal(n) && n.code).toBe("WORLD_CONFLICT");
  });

  it("refuses an unrelated place at a generated id: only this world's places and --join targets change (M3 fix 2)", () => {
    const p = seeded(campaign());
    const generated = p.changes
      .map((c) => c.path)
      .filter((path) => path.startsWith("places/"));
    expect(generated.length).toBeGreaterThan(1);
    for (const path of generated) {
      const id = path.slice("places/".length, -3);
      const vault = `---\nbardo: place\nid: ${id}\nname: "Handwritten vault"\n---\n\nMy prose.\n`;
      for (const joins of [[], [id], ["square"]]) {
        const files = campaign([[path, vault]]);
        const r = decideWorldSeed(input({ joins }), stateOf(files));
        expect(isRefusal(r) && r.code, `${path} ${joins}`).toBe(
          "WORLD_CONFLICT",
        );
        expect(isRefusal(r) && r.message).toContain(path);
      }
    }
    // the same place, once the saved geography lists it, is this world's own and may grow
    const once = apply(campaign(), p);
    const grown = seeded(once, { regions: 3 });
    expect(
      grown.changes.some(
        (c) => c.path.startsWith("places/") && once.has(c.path),
      ),
    ).toBe(true);
  });

  it("joins a hand-made place by road, adding an exit at both ends and nothing else", () => {
    const once = apply(campaign(), seeded(campaign()));
    const p = seeded(once, { joins: ["square"] });
    const square = p.changes.find((c) => c.path === "places/square.md");
    expect(square).toBeDefined();
    const before = parseEntityFile(once.get("places/square.md") as string);
    const after = parseEntityFile(written(square));
    expect(after.body).toBe(before.body);
    expect(after.header?.exits.slice(0, 1)).toEqual(before.header?.exits);
    const road = after.header?.exits[1];
    expect(road?.minutes).toBeGreaterThanOrEqual(4 * 60);
    expect(road?.minutes).toBeLessThanOrEqual(8 * 60);
    const other = p.changes.find((c) => c.path === `places/${road?.to}.md`);
    expect(
      parseEntityFile(written(other)).header?.exits.map((x) => x.to),
    ).toContain("square");
    // joining again changes nothing
    expect(seeded(apply(once, p), { joins: ["square"] }).changes).toEqual([]);
    const bad = decideWorldSeed(input({ joins: ["hollis"] }), stateOf(once));
    expect(isRefusal(bad) && bad.code).toBe("NOT_A_PLACE");
  });

  it("an exact repeat of a growth with --join changes nothing (M3 review r2)", () => {
    const cases: [number, number, string[], boolean][] = [
      [1, 2, ["square"], false],
      [1, 3, ["square"], false],
      [1, 2, ["inn"], false],
      [1, 2, ["square", "inn"], false],
      [1, 2, ["square"], true],
      [2, 3, ["inn"], true],
    ];
    for (const [from, to, joins, routines] of cases) {
      const label = `${from}->${to} ${joins} ${routines}`;
      const once = apply(campaign(), seeded(campaign(), { regions: from }));
      const g = { regions: to, joins, routines };
      const first = seeded(once, g);
      const grown = apply(once, first);
      // each target gained exactly one road into the world
      for (const to of joins) {
        const exits = (f: Files) =>
          parseEntityFile(f.get(`places/${to}.md`) as string).header?.exits
            .length ?? 0;
        expect(exits(grown) - exits(once), label).toBe(1);
      }
      expect(seeded(grown, g).changes, label).toEqual([]);
      expect(
        seeded(grown, { ...g, regions: null, seed: null }).changes,
      ).toEqual([]);
    }
  });

  it("a saved road from a join target into the world satisfies a later --join, even while the world grows", () => {
    const once = apply(
      campaign(),
      seeded(campaign(), { regions: 1, joins: ["square"] }),
    );
    const g = seeded(once, { regions: 3, joins: ["square"] });
    expect(g.changes.map((c) => c.path)).not.toContain("places/square.md");
    expect(g.output).toMatchObject({ joined: 0 });
    // a target with no road yet is still joined
    const both = seeded(once, { regions: 3, joins: ["square", "inn"] });
    expect(both.output).toMatchObject({ joined: 1 });
    expect(both.changes.map((c) => c.path)).toContain("places/inn.md");
    expect(both.changes.map((c) => c.path)).not.toContain("places/square.md");
  });

  it("--routines gives NPCs without one a routine at their place, deterministic", () => {
    const p = seeded(campaign(), { routines: true });
    const hollis = p.changes.find((c) => c.path === "npcs/hollis.md");
    const h = parseEntityFile(written(hollis)).header;
    expect(h?.routine?.home).toBe("inn");
    expect(h?.routine?.slots.length).toBeGreaterThan(0);
    expect(h?.routine?.slots.every((s) => s.place === "square")).toBe(true);
    expect(seeded(campaign(), { routines: true }).changes).toEqual(p.changes);
  });

  it("keeps the caps: 200 files a run, 2,000 entities", () => {
    const r = decideWorldSeed(input({ regions: 60 }), stateOf(campaign()));
    expect(isRefusal(r) && r.code).toBe("TOO_MANY_FILES");
    const r2 = decideWorldSeed(input({ regions: 401 }), stateOf(campaign()));
    expect(isRefusal(r2) && r2.code).toBe("USAGE");
  });

  it("grows a world whose new place shares an old place's six-hex id piece (CI run 46990968871)", () => {
    // seed abb1ae7b: region 0 makes thirshouford-4da341 and region 2 gaeraefell-4da341, two
    // places whose internal ids start alike; the pack is the same, so growing it is no PACK_IN_USE
    const g = { seed: "abb1ae7b", regions: 3 };
    const once = apply(
      campaign(),
      seeded(campaign(), { seed: g.seed, regions: 2 }),
    );
    const grown = apply(once, seeded(once, g));
    const geography = grown.get(GEOGRAPHY_PATH) as string;
    expect(geography).toContain("thirshouford-4da341");
    expect(geography).toContain("gaeraefell-4da341");
    expect(seeded(grown, g).changes).toEqual([]);
  });

  it("is deterministic and idempotent, and never modifies an existing file (property): only new files, and the seed in bardo.json", () => {
    // a hand-made place's id is a valid one: not a reserved device name such as aux
    const ID = fc.stringMatching(/^[a-z]{3,8}$/).filter(isValidId);
    fc.assert(
      fc.property(
        fc.uniqueArray(ID, { minLength: 1, maxLength: 6 }),
        fc.stringMatching(/^[0-9a-f]{8}$/),
        fc.integer({ min: 1, max: 3 }),
        fc.integer({ min: 0, max: 2 }),
        fc.nat(),
        fc.boolean(),
        (ids, seed, regions, grow, pick, routines) => {
          const extra: [string, string][] = ids
            .filter((id) => !["square", "inn", "wren", "hollis"].includes(id))
            .map((id) => [
              `places/${id}.md`,
              `---\nbardo: place\nid: ${id}\nname: "${id}"\nexits:\n  - square\n---\nHand-made.\n`,
            ]);
          const files = campaign(extra);
          const r = decideWorldSeed(input({ seed, regions }), stateOf(files));
          if (isRefusal(r)) throw new Error(r.message);
          // deterministic: the same seed, pack and campaign give the same files
          expect(
            decideWorldSeed(input({ seed, regions }), stateOf(files)),
          ).toEqual(r);
          for (const c of r.changes) {
            if (c.path === "bardo.json") {
              const before = parseConfig(files.get("bardo.json") as string);
              const after = parseConfig(written(c));
              if (!before.ok || !after.ok) throw new Error("config");
              const { world, ...rest } = after.config;
              expect(rest).toEqual(before.config);
              expect(world).toEqual({ seed, version: 2 });
              continue;
            }
            expect(files.has(c.path), c.path).toBe(false);
            expect(isRemoval(c)).toBe(false);
          }
          // and the second run creates nothing
          const once = apply(files, r);
          expect(seeded(once, { seed, regions }).changes).toEqual([]);
          // growth with --join (and --routines), repeated exactly, also creates nothing
          const targets = [
            "square",
            "inn",
            ...extra.map(([p]) => p.slice(7, -3)),
          ];
          const joins = targets.filter((_, i) => (pick >> i) & 1);
          const g = { seed, regions: regions + grow, joins, routines };
          const grown = apply(once, seeded(once, g));
          expect(seeded(grown, g).changes).toEqual([]);
        },
      ),
      { numRuns: 25 },
    );
  });

  it("refuses good names the markets file cannot hold, naming the field (M3 fix 4)", () => {
    // renames the first good everywhere the pack names it
    const withGood = (name: string) => {
      const old = DEFAULT_PACK.goods[0]?.name as string;
      return validatePack(
        JSON.parse(
          JSON.stringify(DEFAULT_PACK, (_k, v) => (v === old ? name : v)),
        ),
      );
    };
    for (const name of ["-", "", " salt", "a,b", "a|b", "a\u200bb"]) {
      const r = withGood(name);
      expect(r.ok, JSON.stringify(name)).toBe(false);
      if (!r.ok) expect(r.issues.map((i) => i.at)).toContain("goods[0].name");
    }
    const dash = withGood("-");
    expect(
      !dash.ok && dash.issues.find((i) => i.at === "goods[0].name")?.message,
    ).toMatch(/-/);
    expect(withGood("salt-fish").ok).toBe(true);
  });

  it("every pack that check accepts gives files that read back (property, M3 fix 4)", () => {
    const CHARS = [
      ..."ab -,|:#\"'<!>\\*[]é",
      "\u00a0",
      "\u200b",
      "\t",
      "\n",
      "-->",
      "<!--",
    ];
    const tricky = fc
      .array(fc.constantFrom(...CHARS), { minLength: 0, maxLength: 5 })
      .map((a) => a.join(""));
    const word = fc.oneof(tricky, fc.constantFrom("-", "Salt", "none", "x"));
    // Each edit puts a tricky word somewhere in the default pack; a good is renamed everywhere.
    const edit = fc.oneof(
      fc.tuple(fc.constant("good"), fc.nat(7), word),
      fc.tuple(fc.constant("month"), fc.nat(15), word),
      fc.tuple(fc.constant("weekday"), fc.nat(7), word),
      fc.tuple(fc.constant("season"), fc.nat(1), word),
      fc.tuple(fc.constant("stem"), fc.nat(20), word),
      fc.tuple(fc.constant("suffix"), fc.nat(3), word),
      fc.tuple(fc.constant("festival"), fc.nat(10), word),
      fc.tuple(fc.constant("era"), fc.nat(3), word),
    );
    fc.assert(
      fc.property(
        fc.array(edit, { minLength: 1, maxLength: 4 }),
        fc.stringMatching(/^[0-9a-f]{8}$/),
        (edits, seed) => {
          const pack = JSON.parse(JSON.stringify(DEFAULT_PACK)) as WorldPack & {
            [k: string]: unknown;
          };
          const m = pack as unknown as {
            goods: { name: string }[];
            terrains: Record<string, { goods: string[] }>;
            madeGoods: string[];
            festivalGoods: string[];
            calendar: {
              months: string[];
              weekdays: string[];
              seasons: string[][];
            };
            names: { stems: string[]; suffixes: Record<string, string> };
            festivals: string[];
            eras: { name: string }[];
          };
          for (const [what, i, w] of edits) {
            if (what === "good") {
              const g = m.goods[i % m.goods.length] as { name: string };
              const old = g.name;
              const swap = (xs: string[]) => xs.map((x) => (x === old ? w : x));
              g.name = w;
              for (const t of Object.values(m.terrains))
                t.goods = swap(t.goods);
              m.madeGoods = swap(m.madeGoods);
              m.festivalGoods = swap(m.festivalGoods);
            } else if (what === "month")
              m.calendar.months[i % m.calendar.months.length] = w;
            else if (what === "weekday")
              m.calendar.weekdays[i % m.calendar.weekdays.length] = w;
            else if (what === "season")
              (m.calendar.seasons[0] as string[])[i % 2] = w;
            else if (what === "stem")
              m.names.stems[i % m.names.stems.length] = w;
            else if (what === "suffix")
              m.names.suffixes[
                ["region", "subregion", "settlement", "landmark"][
                  i % 4
                ] as string
              ] = w;
            else if (what === "festival")
              m.festivals[i % m.festivals.length] = w;
            else (m.eras[i % m.eras.length] as { name: string }).name = w;
          }
          if (!validatePack(pack).ok) return; // check reports it: nothing to generate
          const files = campaign([[PACK_PATH, serializePack(pack)]]);
          const r = decideWorldSeed(
            input({ seed, regions: 2, routines: true }),
            stateOf(files),
          );
          if (isRefusal(r)) throw new Error(`${r.code}: ${r.message}`);
          const known = pack.goods.map((g) => g.name);
          for (const c of r.changes) {
            expect(validateWrite(c.path, contentOf(c)), c.path).toBeNull();
            if (c.path === CALENDAR_PATH)
              expect(parseCalendar(written(c)).ok, c.path).toBe(true);
            if (c.path === MARKETS_PATH)
              expect(parseMarkets(written(c), known).ok, c.path).toBe(true);
          }
          // and they read back as the next run's input: a second run creates nothing
          expect(
            seeded(apply(files, r), { seed, regions: 2, routines: true })
              .changes,
          ).toEqual([]);
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe("world seed: a deep world (M17) and an older one", () => {
  it("a new seed makes a deep world: version 2, the atlas, and exits that name their kind of way", () => {
    const p = seeded(campaign(), { regions: 4 });
    const files = apply(campaign(), p);
    const cfg = parseConfig(files.get("bardo.json") as string);
    expect(cfg.ok && cfg.config.world).toEqual({
      seed: "a1b2c3d4",
      version: 2,
    });
    const atlas = parseAtlas(files.get(ATLAS_PATH) as string);
    expect(atlas.ok && atlas.doc.polities.length).toBeGreaterThan(0);
    const place = [...files].find(
      ([k]) =>
        k.startsWith("places/") &&
        !["places/square.md", "places/inn.md"].includes(k),
    );
    expect(place?.[1]).toMatch(
      / {2}- [a-z0-9-]+: \d+ (trail|road|river|way=sea)\n/,
    );
    expect(seeded(files, { regions: 4 }).changes).toEqual([]);
    const grown = apply(files, seeded(files, { regions: 6 }));
    const g = parseAtlas(grown.get(ATLAS_PATH) as string);
    expect(g.ok && g.doc.regions.length).toBe(6);
  });

  it("a world seeded before M17 (no version) grows the old way: no atlas, no kinds on exits", () => {
    const old = campaign().set(
      "bardo.json",
      '{"bardo":1,"name":"T","party":["wren"],"dice":null,"style":{"tone":null,"narration":null},"world":{"seed":"a1b2c3d4"}}\n',
    );
    const files = apply(old, seeded(old, { regions: 3 }));
    expect(files.has(ATLAS_PATH)).toBe(false);
    expect(files.get("bardo.json")).toBe(old.get("bardo.json"));
    for (const [k, v] of files)
      if (k.startsWith("places/")) expect(v).not.toMatch(/: \d+ [a-z]/);
    const cal = parseCalendar(files.get(CALENDAR_PATH) as string);
    expect(cal.ok && cal.calendar.moons).toBeUndefined();
  });

  it("with the factions module on, each polity is a faction with a neutral id, and its relations stay in the atlas (review m17 P1-1)", () => {
    const files = campaign();
    const state = { ...stateOf(files), factions: true };
    const p = decideWorldSeed(input({ regions: 8, seed: "0a1b2c3d" }), state);
    if (isRefusal(p)) throw new Error(p.code);
    const out = apply(files, p);
    const atlas = parseAtlas(out.get(ATLAS_PATH) as string);
    if (!atlas.ok) throw new Error("atlas");
    for (const pol of atlas.doc.polities) {
      const f = out.get(`factions/${pol.id}.md`);
      expect(f).toBeDefined();
      const { header } = parseEntityFile(f as string);
      expect(header?.kind).toBe("faction");
      expect(header?.facts).toEqual({});
      expect(pol.id).toMatch(/^polity-[0-9a-f]{6,20}$/);
    }
  });
});
