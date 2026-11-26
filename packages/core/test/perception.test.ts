// Who perceives what (world/perception.ts): the one rule every path asks (review m10-fixes-7: a
// meeting on arrival read a thing in an NPC's pack its own way).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import type { Fight } from "../src/state.ts";
import { metOnArrival } from "../src/time/timers.ts";
import {
  carrierOf,
  fightSeenBy,
  perceivers,
  placeOf,
  together,
} from "../src/world/perception.ts";
import type { Entity } from "../src/world.ts";

const ent = (kind: string, id: string, at: string | null): Entity => {
  const { header, body } = parseEntityFile(
    `---\nbardo: ${kind}\nid: ${id}\nname: "${id}"\n${at === null ? "" : `at: ${at}\n`}---\n`,
  );
  if (!header) throw new Error(`bad entity ${id}`);
  return { path: `${kind}s/${id}.md`, header, body };
};
const world = (...es: Entity[]) => new Map(es.map((e) => [e.header.id, e]));
const PARTY = ["wren", "tamsin"];

const base = () => [
  ent("place", "inn", null),
  ent("place", "mill", null),
  ent("character", "wren", "inn"),
  ent("character", "tamsin", "inn"),
  ent("npc", "hollis", "inn"),
  ent("npc", "orla", "mill"),
];
const get = (w: ReadonlyMap<string, Entity>, id: string) => {
  const e = w.get(id);
  if (!e) throw new Error(id);
  return e;
};

describe("perceivers", () => {
  const w = world(
    ...base(),
    ent("thing", "mug", "inn"),
    ent("thing", "amulet", "hollis"),
    ent("thing", "bag", "hollis"),
    ent("thing", "coin", "bag"),
    ent("thing", "chest", "inn"),
    ent("thing", "ring", "chest"),
    ent("thing", "lantern", "tamsin"),
    ent("thing", "satchel", "wren"),
    ent("thing", "map", "satchel"),
    ent("thing", "lost", null),
  );
  const who = (id: string) => perceivers(get(w, id), w, PARTY);
  it("a place: those standing there", () => {
    expect(who("inn")).toEqual(["hollis", "tamsin", "wren"]);
  });
  it("a person: those where they stand, and themself", () => {
    expect(who("hollis")).toEqual(["hollis", "tamsin", "wren"]);
    expect(who("orla")).toEqual(["orla"]);
  });
  it("a thing lying at a place: those there", () => {
    expect(who("mug")).toEqual(["hollis", "tamsin", "wren"]);
  });
  it("a thing an NPC carries, or keeps inside something they carry: that carrier alone", () => {
    expect(who("amulet")).toEqual(["hollis"]);
    expect(who("coin")).toEqual(["hollis"]);
  });
  it("a thing inside something lying at a place, or in no place: nobody", () => {
    expect(who("ring")).toEqual([]);
    expect(who("lost")).toEqual([]);
  });
  it("a thing a party character carries, in hand or inside something they hold: those where they stand", () => {
    expect(who("lantern")).toEqual(["hollis", "tamsin", "wren"]);
    expect(who("map")).toEqual(["hollis", "tamsin", "wren"]);
  });
  it("placeOf and together read a carried thing at its carrier's place, a boxed one where its box lies", () => {
    expect(placeOf(get(w, "coin"), w)).toBe("inn");
    expect(placeOf(get(w, "ring"), w)).toBe("inn");
    expect(placeOf(get(w, "lost"), w)).toBeNull();
    expect(together(get(w, "coin"), get(w, "wren"), w)).toBe(true);
    expect(together(get(w, "orla"), get(w, "wren"), w)).toBe(false);
    expect(carrierOf(get(w, "coin"), w)).toBe("hollis");
    expect(carrierOf(get(w, "ring"), w)).toBeNull();
  });
});

describe("meetings on arrival use the same rule", () => {
  const moved = (w: ReadonlyMap<string, Entity>, id: string, to: string) => {
    const e = get(w, id);
    return [
      {
        path: e.path,
        content: `---\nbardo: ${e.header.kind}\nid: ${id}\nname: "${id}"\nat: ${to}\n---\n`,
      },
    ];
  };
  const withCondition = (e: Entity, c: string): Entity => ({
    ...e,
    header: { ...e.header, conditions: [c] },
  });
  it("a party member who walks in meets the people there, never what an NPC carries or a box holds", () => {
    const w = world(
      ...base().map((e) =>
        e.header.id === "wren" ? ent("character", "wren", "mill") : e,
      ),
      withCondition(ent("thing", "amulet", "hollis"), "glowing"),
      ent("thing", "chest", "inn"),
      withCondition(ent("thing", "ring", "chest"), "cursed"),
      withCondition(ent("thing", "lantern", "tamsin"), "lit"),
    );
    const met = metOnArrival(w, moved(w, "wren", "inn"), null, 0, 0, PARTY, []);
    const holders = met.map((m) => m.holder);
    expect(holders).toContain("hollis");
    expect(holders).toContain("lantern");
    expect(holders).not.toContain("amulet");
    expect(holders).not.toContain("ring");
  });
  it("an NPC who arrives carrying something shows the party the NPC, not the thing", () => {
    const w = world(
      ...base(),
      withCondition(ent("thing", "charm", "orla"), "glowing"),
    );
    const met = metOnArrival(w, moved(w, "orla", "inn"), null, 0, 0, PARTY, []);
    expect(met.map((m) => m.holder)).toEqual(["orla"]);
  });
});

describe("a fight is seen by whoever perceives someone still in it", () => {
  const fight = (...ids: string[]): Fight => ({
    started: 1,
    startedAt: 0,
    round: 1,
    current: 0,
    turns: 0,
    order: ids.map((id) => ({ id, init: null, left: null })),
  });
  const w = world(...base(), ent("npc", "bram", "mill"));
  it("far between NPCs: no party member sees it", () => {
    expect(fightSeenBy(PARTY, fight("orla", "bram"), w, PARTY)).toBe(false);
  });
  it("in it, or standing where someone in it stands: seen", () => {
    expect(fightSeenBy(["tamsin"], fight("hollis", "orla"), w, PARTY)).toBe(
      true,
    );
    expect(fightSeenBy(["wren"], fight("wren", "orla"), w, PARTY)).toBe(true);
  });
  it("someone who has left it is no part of it", () => {
    const f = fight("hollis", "orla");
    const left: Fight = {
      ...f,
      order: f.order.map((c) =>
        c.id === "hollis" ? { ...c, left: { reason: "fled" } } : c,
      ),
    };
    expect(fightSeenBy(PARTY, left, w, PARTY)).toBe(false);
  });
});

// Random worlds: two places, people at either, things lying at either, carried by anyone, or
// inside other things. The rule's invariants hold for every one.
describe("the perception rule (property)", () => {
  const PEOPLE = ["wren", "tamsin", "hollis", "orla"] as const;
  const THINGS = ["t0", "t1", "t2", "t3", "t4"] as const;
  const arb = fc.record({
    people: fc.tuple(...PEOPLE.map(() => fc.constantFrom("inn", "mill", null))),
    things: fc.tuple(
      ...THINGS.map((_, i) =>
        fc.constantFrom<string | null>(
          "inn",
          "mill",
          null,
          ...PEOPLE,
          ...THINGS.slice(0, i),
        ),
      ),
    ),
  });
  const build = (a: typeof arb extends fc.Arbitrary<infer A> ? A : never) =>
    world(
      ent("place", "inn", null),
      ent("place", "mill", null),
      ...PEOPLE.map((id, i) =>
        ent(i < 2 ? "character" : "npc", id, a.people[i] ?? null),
      ),
      ...THINGS.map((id, i) => ent("thing", id, a.things[i] ?? null)),
    );
  it("a person perceives themself, and people perceive each other where they stand together", () => {
    fc.assert(
      fc.property(arb, (a) => {
        const w = build(a);
        for (const p of PEOPLE) {
          const seen = perceivers(get(w, p), w, PARTY);
          expect(seen).toContain(p);
          for (const q of PEOPLE)
            if (q !== p)
              expect(seen.includes(q)).toBe(together(get(w, p), get(w, q), w));
        }
      }),
    );
  });
  it("what an NPC carries is the carrier's alone; what the party carries, all who perceive the carrier; a boxed thing at a place, nobody's", () => {
    fc.assert(
      fc.property(arb, (a) => {
        const w = build(a);
        for (const t of THINGS) {
          const thing = get(w, t);
          const seen = perceivers(thing, w, PARTY);
          const carrier = carrierOf(thing, w);
          if (carrier !== null) {
            if (PARTY.includes(carrier))
              expect(seen).toEqual(perceivers(get(w, carrier), w, PARTY));
            else expect(seen).toEqual([carrier]);
            expect(placeOf(thing, w)).toBe(placeOf(get(w, carrier), w));
          } else if (
            thing.header.at !== null &&
            w.get(thing.header.at)?.header.kind === "place"
          )
            expect(seen).toEqual(perceivers(get(w, thing.header.at), w, PARTY));
          else expect(seen).toEqual([]);
        }
      }),
    );
  });
});

describe("M13: containers", () => {
  const box = (
    id: string,
    at: string,
    capacity: number | null,
    closed = false,
  ): Entity => {
    const { header, body } = parseEntityFile(
      `---\nbardo: thing\nid: ${id}\nname: "${id}"\nat: ${at}\n${capacity === null ? "" : `capacity: ${capacity}\n`}${closed ? "conditions:\n  - closed\n" : ""}---\n`,
    );
    if (!header) throw new Error(id);
    return { path: `things/${id}.md`, header, body };
  };
  const w = world(
    ...base(),
    box("pack", "wren", 6, true),
    ent("thing", "letter", "pack"),
    box("satchel", "tamsin", 6),
    box("pouch", "satchel", 2, true),
    ent("thing", "ring", "pouch"),
    ent("thing", "map", "satchel"),
    box("chest", "inn", 10),
    ent("thing", "cup", "chest"),
    box("crate", "inn", 10, true),
    ent("thing", "gold", "crate"),
    box("sack", "hollis", 4),
    ent("thing", "coin", "sack"),
  );
  const who = (id: string) => perceivers(get(w, id), w, PARTY);
  it("a closed container's contents: its carrier alone, at any depth", () => {
    expect(who("letter")).toEqual(["wren"]);
    expect(who("ring")).toEqual(["tamsin"]);
    expect(who("coin")).toEqual(["hollis"]);
  });
  it("an open container's contents: as the container's own", () => {
    expect(who("map")).toEqual(["hollis", "tamsin", "wren"]);
    expect(who("cup")).toEqual(["hollis", "tamsin", "wren"]);
  });
  it("a closed container lying at a place: nobody perceives what it holds", () => {
    expect(who("gold")).toEqual([]);
    expect(who("crate")).toEqual(["hollis", "tamsin", "wren"]);
  });
  it("property: a thing in a closed container is perceived by its carrier alone, or nobody", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("wren", "hollis", "inn"),
        fc.integer({ min: 1, max: 4 }),
        fc.integer({ min: 0, max: 3 }),
        (holder, depth, closedAt) => {
          const chain: Entity[] = [];
          let at: string = holder;
          for (let i = 0; i < depth; i++) {
            chain.push(
              box(`b${i}`, at, 9, i === Math.min(closedAt, depth - 1)),
            );
            at = `b${i}`;
          }
          const ww = world(...base(), ...chain, ent("thing", "x", at));
          const seen = perceivers(get(ww, "x"), ww, PARTY);
          expect(seen).toEqual(holder === "inn" ? [] : [holder]);
        },
      ),
    );
  });
});
