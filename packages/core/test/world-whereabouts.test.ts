// Routines in front matter, the effective place of an NPC, and the simulation's replay identity.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type CalendarDef,
  DEFAULT_PACK,
  type EconomyProfile,
  type Entity,
  effectivePlace,
  formatSlot,
  parseEntityFile,
  parseSlot,
  routineOf,
  routineWhere,
  serializeEntityFile,
  simulate,
  standingAt,
  witnessesOf,
} from "../src/index.ts";

const ent = (text: string, path = "x.md"): Entity => {
  const { header, body } = parseEntityFile(text);
  if (!header) throw new Error("not an entity");
  return { path, header, body };
};
const place = (id: string) =>
  ent(`---\nbardo: place\nid: ${id}\nname: "${id}"\n---\n`, `places/${id}.md`);
const HOLLIS = `---
bardo: npc
id: hollis
name: "Hollis"
at: inn
routine:
  home: inn
  - 08:00-18:00 square
  - 18:00-20:00 mill Moonday, Restday
---
The innkeeper.
`;
const cal: CalendarDef = {
  months: [{ name: "M", days: 30 }],
  weekdays: ["Moonday", "Hearthday", "Restday"],
  leap: null,
  hoursPerDay: 24,
  start: { year: 1, month: 0, day: 1 },
  seasons: [],
  moonPeriodDays: null,
};
const world = () =>
  new Map<string, Entity>(
    [
      place("inn"),
      place("square"),
      place("mill"),
      ent(HOLLIS, "npcs/hollis.md"),
    ].map((e) => [e.header.id, e]),
  );
const H = 60;

describe("routine front matter", () => {
  it("parses, and writes back byte for byte", () => {
    const { header, body } = parseEntityFile(HOLLIS);
    expect(header?.routine).toEqual({
      home: "inn",
      slots: [
        { from: 8 * H, to: 18 * H, place: "square" },
        {
          from: 18 * H,
          to: 20 * H,
          place: "mill",
          days: ["Moonday", "Restday"],
        },
      ],
    });
    expect(serializeEntityFile(header as never, body)).toBe(HOLLIS);
    const pinned = HOLLIS.replace("at: inn\n", "at: inn\npinned: true\n");
    const p = parseEntityFile(pinned);
    expect(p.header?.pinned).toBe(true);
    expect(serializeEntityFile(p.header as never, p.body)).toBe(pinned);
  });

  it("refuses a malformed routine by line, and a routine or pinned outside NPCs", () => {
    const bad = (t: string) => {
      try {
        parseEntityFile(t);
        return null;
      } catch (e) {
        return (e as { code: string }).code;
      }
    };
    expect(bad(HOLLIS.replace("08:00-18:00", "8-18"))).toBe("BAD_ROUTINE");
    expect(bad(HOLLIS.replace("08:00-18:00", "18:00-08:00"))).toBe(
      "BAD_ROUTINE",
    );
    expect(bad(HOLLIS.replace("08:00-18:00", "08:61-18:00"))).toBe(
      "BAD_ROUTINE",
    );
    expect(bad(HOLLIS.replace("  home: inn\n", ""))).toBe("BAD_ROUTINE");
    expect(bad(HOLLIS.replace("square", "Square"))).toBe("BAD_ROUTINE");
    expect(bad(HOLLIS.replace("at: inn\n", "at: inn\npinned: yes\n"))).toBe(
      "BAD_VALUE",
    );
    expect(bad(HOLLIS.replace("bardo: npc", "bardo: character"))).toBe(
      "BAD_ROUTINE",
    );
  });

  it("slots: the command-line form equals the file form", () => {
    for (const t of [
      "08:00-18:00 square",
      "00:00-24:00 mill Moonday, Restday",
    ]) {
      const s = parseSlot(t);
      expect(s && formatSlot(s)).toBe(t);
    }
    expect(parseSlot("08:00-18:00 square Moon|day")).toBeNull();
  });

  it("is checked against the calendar: day length, weekdays, overlaps", () => {
    const r = parseEntityFile(HOLLIS).header?.routine;
    if (!r) throw new Error("routine");
    expect(routineOf("hollis", r, cal).ok).toBe(true);
    expect(routineOf("hollis", r, null)).toEqual({
      ok: false,
      code: "NO_CALENDAR",
    });
    expect(routineOf("hollis", r, { ...cal, weekdays: ["A", "B"] })).toEqual({
      ok: false,
      code: "UNKNOWN_WEEKDAY",
    });
    expect(routineOf("hollis", r, { ...cal, hoursPerDay: 19 })).toEqual({
      ok: false,
      code: "BAD_SLOT",
    });
    const overlap = {
      ...r,
      slots: [...r.slots, { from: 9 * H, to: 10 * H, place: "mill" }],
    };
    expect(routineOf("hollis", overlap, cal)).toEqual({
      ok: false,
      code: "OVERLAP",
    });
  });
});

describe("where an NPC is now", () => {
  const w = world();
  const hollis = w.get("hollis") as Entity;
  // day 0 is a Moonday, day 1 a Hearthday, day 2 a Restday
  const at = (day: number, hour: number, entities = w) =>
    effectivePlace(
      entities.get("hollis") as Entity,
      entities,
      cal,
      (day * 24 + hour) * H,
    );

  it("follows the slot for the time of day and weekday, else home", () => {
    expect(at(0, 7)).toBe("inn");
    expect(at(0, 8)).toBe("square");
    expect(at(0, 17)).toBe("square");
    expect(at(0, 18)).toBe("mill");
    expect(at(1, 18)).toBe("inn"); // not on a Hearthday
    expect(at(2, 19)).toBe("mill");
    expect(at(0, 20)).toBe("inn");
  });

  it("stays at its at: when pinned, and without a routine", () => {
    const pinned = new Map(w);
    pinned.set("hollis", {
      ...hollis,
      header: { ...hollis.header, at: "mill", pinned: true },
    });
    expect(at(0, 9, pinned)).toBe("mill");
    const plain = new Map(w);
    const { routine: _r, ...header } = hollis.header;
    plain.set("hollis", { ...hollis, header });
    expect(at(0, 9, plain)).toBe("inn");
  });

  it("outside every slot: the routine's home when it is a place, else at:; pinned wins over both (M3 fix 3)", () => {
    // at: and home differ, so the rule shows which one wins
    const away = (header: Partial<Entity["header"]>) => {
      const m = new Map(w);
      m.set("hollis", { ...hollis, header: { ...hollis.header, ...header } });
      return m;
    };
    const atMill = away({ at: "mill" });
    expect(at(0, 7, atMill)).toBe("inn"); // home
    expect(at(0, 9, atMill)).toBe("square"); // the slot
    // a routine with no home (none set, or one that names no place) falls back to at:
    for (const home of ["", "gone", "hollis"]) {
      const noHome = away({
        at: "mill",
        routine: { home, slots: hollis.header.routine?.slots ?? [] },
      });
      expect(at(0, 7, noHome), home).toBe("mill");
      expect(at(0, 9, noHome), home).toBe(home === "" ? "mill" : "square");
    }
    // pinned: at:, in a slot and outside every slot
    const pinned = away({ at: "mill", pinned: true });
    expect(at(0, 7, pinned)).toBe("mill");
    expect(at(0, 9, pinned)).toBe("mill");
  });

  it("the witness rule uses it: an event at 08:00 at the square is witnessed by Hollis", () => {
    const standing = standingAt(w, cal, 8 * H);
    expect(
      witnessesOf(standing, { place: "square", gm: false, who: null }),
    ).toEqual({
      holders: ["hollis"],
    });
    expect(
      witnessesOf(standingAt(w, cal, 20 * H), {
        place: "square",
        gm: false,
        who: null,
      }),
    ).toEqual({ holders: [] });
    expect(routineWhere(w, cal)(8 * H)("hollis")).toBe("square");
    // the files are never rewritten by it
    expect(standing.get("hollis")?.header.at).toBe("square");
    expect(w.get("hollis")?.header.at).toBe("inn");
  });

  it("always names a place that exists (property)", () => {
    const ID = fc.constantFrom(
      "inn",
      "square",
      "mill",
      "gone",
      "hollis",
      "nowhere-1",
    );
    const slot = fc
      .tuple(
        fc.integer({ min: 0, max: 23 }),
        fc.integer({ min: 1, max: 24 }),
        ID,
      )
      .filter(([a, b]) => b > a)
      .map(([a, b, p]) => ({ from: a * H, to: b * H, place: p }));
    fc.assert(
      fc.property(
        ID,
        fc.array(slot, { maxLength: 4 }),
        fc.boolean(),
        fc.integer({ min: 0, max: 24 * 60 * 10 }),
        (home, slots, pinned, minute) => {
          const e: Entity = {
            ...hollis,
            header: {
              ...hollis.header,
              routine: { home, slots },
              ...(pinned ? { pinned: true as const } : {}),
            },
          };
          const m = new Map(w);
          m.set("hollis", e);
          const p = effectivePlace(e, m, cal, minute);
          expect(p).not.toBeNull();
          expect(m.get(p as string)?.header.kind).toBe("place");
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe("offscreen simulation (property)", () => {
  const profiles: EconomyProfile[] = [
    {
      settlementId: "a-1",
      size: 3,
      produces: ["grain", "tools"],
      needs: ["salt"],
    },
    {
      settlementId: "b-2",
      size: 1,
      produces: ["fish"],
      needs: ["ore", "wool"],
    },
  ];
  it("replays: days a..c equal a..b followed by b..c", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1500 }),
        fc.integer({ min: 0, max: 1500 }),
        fc.integer({ min: 0, max: 1500 }),
        fc.stringMatching(/^[a-z]{1,12}$/),
        (x, y, z, region) => {
          const [a, b, c] = [x, y, z].sort((p, q) => p - q) as [
            number,
            number,
            number,
          ];
          const whole = simulate(region, profiles, a, c, DEFAULT_PACK);
          const left = simulate(region, profiles, a, b, DEFAULT_PACK);
          const right = simulate(region, profiles, b, c, DEFAULT_PACK);
          if (!whole.ok || !left.ok || !right.ok) throw new Error("simulate");
          expect([...left.events, ...right.events]).toEqual(whole.events);
        },
      ),
      { numRuns: 200 },
    );
    const a = simulate("r", profiles, 0, 100, DEFAULT_PACK);
    const b = simulate("r", profiles, 0, 50, DEFAULT_PACK);
    const c = simulate("r", profiles, 50, 100, DEFAULT_PACK);
    if (!a.ok || !b.ok || !c.ok) throw new Error("simulate");
    expect([...b.events, ...c.events]).toEqual(a.events);
  });
});
