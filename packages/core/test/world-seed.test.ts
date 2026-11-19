// bardo world seed, decided in core over an in-memory campaign: deterministic, idempotent, never
// writing over an existing file, refusing conflicts whole, and within its caps.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  CALENDAR_PATH,
  type CampaignConfig,
  DEFAULT_PACK,
  decideWorldSeed,
  type Entity,
  GEOGRAPHY_PATH,
  HISTORY_PATH,
  isRefusal,
  MARKETS_PATH,
  NEUTRAL_PACK,
  PACK_PATH,
  type Plan,
  parseCalendar,
  parseConfig,
  parseEntityFile,
  parseGeography,
  parseHistory,
  parseMarkets,
  parsePack,
  type SeedInput,
  type SeedState,
} from "../src/index.ts";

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
  const pack = packText ? parsePack(packText) : null;
  const cal = files.get(CALENDAR_PATH);
  const calendar = cal ? parseCalendar(cal) : null;
  const doc = <D>(p: { ok: true; doc: D } | { ok: false } | null) =>
    p?.ok ? p.doc : null;
  const text = (p: string) => files.get(p);
  return {
    config: c.config as CampaignConfig,
    entities,
    paths,
    pack: pack?.ok ? pack.pack : DEFAULT_PACK,
    packExists: packText !== undefined,
    calendar: calendar?.ok ? calendar.calendar : null,
    calendarExists: cal !== undefined,
    geography: doc(
      text(GEOGRAPHY_PATH)
        ? parseGeography(text(GEOGRAPHY_PATH) as string)
        : null,
    ),
    history: doc(
      text(HISTORY_PATH) ? parseHistory(text(HISTORY_PATH) as string) : null,
    ),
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
    if (c.content === null) out.delete(c.path);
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
      const { header } = parseEntityFile(c.content as string);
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
      .flatMap((c) => parseEntityFile(c.content as string).header?.exits ?? [])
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
      const b = parseEntityFile(c.content as string).header;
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
    const after = parseEntityFile(square?.content as string);
    expect(after.body).toBe(before.body);
    expect(after.header?.exits.slice(0, 1)).toEqual(before.header?.exits);
    const road = after.header?.exits[1];
    expect(road?.minutes).toBeGreaterThanOrEqual(4 * 60);
    expect(road?.minutes).toBeLessThanOrEqual(8 * 60);
    const other = p.changes.find((c) => c.path === `places/${road?.to}.md`);
    expect(
      parseEntityFile(other?.content as string).header?.exits.map((x) => x.to),
    ).toContain("square");
    // joining again changes nothing
    expect(seeded(apply(once, p), { joins: ["square"] }).changes).toEqual([]);
    const bad = decideWorldSeed(input({ joins: ["hollis"] }), stateOf(once));
    expect(isRefusal(bad) && bad.code).toBe("NOT_A_PLACE");
  });

  it("--routines gives NPCs without one a routine at their place, deterministic", () => {
    const p = seeded(campaign(), { routines: true });
    const hollis = p.changes.find((c) => c.path === "npcs/hollis.md");
    const h = parseEntityFile(hollis?.content as string).header;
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

  it("is deterministic and idempotent, and never modifies an existing file (property): only new files, and the seed in bardo.json", () => {
    const ID = fc.stringMatching(/^[a-z]{3,8}$/);
    fc.assert(
      fc.property(
        fc.uniqueArray(ID, { minLength: 1, maxLength: 6 }),
        fc.stringMatching(/^[0-9a-f]{8}$/),
        fc.integer({ min: 1, max: 3 }),
        (ids, seed, regions) => {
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
              const after = parseConfig(c.content as string);
              if (!before.ok || !after.ok) throw new Error("config");
              const { world, ...rest } = after.config;
              expect(rest).toEqual(before.config);
              expect(world).toEqual({ seed });
              continue;
            }
            expect(files.has(c.path), c.path).toBe(false);
            expect(c.content).not.toBeNull();
          }
          // and the second run creates nothing
          expect(seeded(apply(files, r), { seed, regions }).changes).toEqual(
            [],
          );
        },
      ),
      { numRuns: 25 },
    );
  });
});
