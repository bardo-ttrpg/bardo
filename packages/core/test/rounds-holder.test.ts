// Who takes part in the running fight, for a duration in rounds (fight/roundsHolder.ts, review
// m10-fixes-9 P2-3): a person in it, a place someone in it stands at, a thing lying at such a
// place or carried by someone in it.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import {
  type FightPart,
  outOfFight,
  roundsRefusal,
  takesPart,
} from "../src/fight/roundsHolder.ts";
import type { Fight, Timer } from "../src/state.ts";
import type { Entity } from "../src/world.ts";

const ent = (kind: string, id: string, at: string | null): Entity => {
  const { header, body } = parseEntityFile(
    `---\nbardo: ${kind}\nid: ${id}\nname: "${id}"\n${at === null ? "" : `at: ${at}\n`}---\n`,
  );
  if (!header) throw new Error(`bad entity ${id}`);
  return { path: `${kind}s/${id}.md`, header, body };
};
const fightOf = (...ids: string[]): Fight => ({
  started: 1,
  startedAt: 0,
  round: 1,
  current: 0,
  turns: 0,
  order: ids.map((id) => ({ id, init: null, left: null })),
});
const WORLD = [
  ent("place", "inn", null),
  ent("place", "mill", null),
  ent("character", "wren", "inn"),
  ent("character", "tamsin", "mill"),
  ent("npc", "hollis", "inn"),
  // a combatant who stands at no place (story fiat)
  ent("npc", "ghost", null),
  ent("thing", "key", "wren"),
  ent("thing", "bag", "hollis"),
  ent("thing", "coin", "bag"),
  ent("thing", "cup", "inn"),
  ent("thing", "rope", "mill"),
  ent("thing", "veil", "ghost"),
];
const standing = new Map(WORLD.map((e) => [e.header.id, e]));
const get = (id: string) => standing.get(id) as Entity;

describe("takesPart", () => {
  it("a person in it, a place someone in it stands at, a thing lying there or carried by someone in it", () => {
    const f = fightOf("wren", "ghost");
    const part = WORLD.filter((e) => takesPart(f, e, standing)).map(
      (e) => e.header.id,
    );
    expect(part.sort()).toEqual(
      ["coin", "bag", "cup", "ghost", "inn", "key", "veil", "wren"].sort(),
    );
  });
  it("one who left is no part of it, nor what only they carry", () => {
    const f: Fight = {
      ...fightOf("wren", "ghost"),
      order: [
        { id: "wren", init: null, left: null },
        { id: "ghost", init: null, left: { reason: "fled" } },
      ],
    };
    expect(takesPart(f, get("ghost"), standing)).toBe(false);
    expect(takesPart(f, get("veil"), standing)).toBe(false);
  });
  it("whoever fights, a place takes part exactly when one still in it stands there (property)", () => {
    const people = ["wren", "tamsin", "hollis", "ghost"];
    fc.assert(
      fc.property(fc.subarray(people, { minLength: 1 }), (ids) => {
        const f = fightOf(...ids);
        for (const place of ["inn", "mill"])
          expect(takesPart(f, get(place), standing)).toBe(
            ids.some((id) => get(id).header.at === place),
          );
      }),
    );
  });
});

describe("roundsRefusal", () => {
  const world = (fight: Fight | null) => ({
    fight,
    clock: 0,
    entities: standing,
    calendar: null,
    party: ["wren", "tamsin"],
  });
  it("is NO_FIGHT in the same words whether no fight runs or one runs out of the party's sight", () => {
    const far = fightOf("hollis", "ghost");
    // and one far off that the place it is held at takes part in
    const inn = {
      ...get("hollis"),
      header: { ...get("hollis").header, at: "mill" },
    };
    const w = {
      ...world(far),
      entities: new Map([...standing, ["hollis", inn]]),
    };
    // no fight, and a fight of someone who stands nowhere, which no party member perceives
    const none = roundsRefusal(
      get("inn"),
      world(null),
      "A duration in rounds",
      "hint",
    );
    expect(none?.code).toBe("NO_FIGHT");
    const ghostly = roundsRefusal(
      get("cup"),
      world(fightOf("ghost")),
      "A duration in rounds",
      "hint",
    );
    expect(ghostly).toEqual(none);
    expect(
      roundsRefusal(get("rope"), w, "A duration in rounds", "hint"),
    ).toBeNull();
  });
  it("is NOT_IN_FIGHT, naming the id, where the party sees a fight the holder takes no part in", () => {
    const r = roundsRefusal(
      get("rope"),
      world(fightOf("wren", "hollis")),
      "A duration in rounds",
      "hint",
    );
    expect(r?.code).toBe("NOT_IN_FIGHT");
    expect(r?.message).toMatch(/“rope” takes no part in the running fight/);
  });
});

describe("outOfFight (review m10-fixes-10 P2-1)", () => {
  const ids = WORLD.map((e) => e.header.id);
  const timers = (holders: readonly string[]): Timer[] =>
    holders.map((holder) => ({ holder, condition: "lit", round: 3 }));
  const part = (
    fight: Fight | null,
    moves: Readonly<Record<string, string | null>> = {},
  ): FightPart => ({
    fight,
    calendar: null,
    clock: 0,
    entities: new Map(
      WORLD.map((e) => [
        e.header.id,
        Object.hasOwn(moves, e.header.id)
          ? { ...e, header: { ...e.header, at: moves[e.header.id] ?? null } }
          : e,
      ]),
    ),
  });
  const f = fightOf("wren", "hollis");
  it("a thing carried off from the fight's place, by someone not in it", () => {
    const e = { timers: timers(["key", "cup", "inn"]) };
    // Wren leaves the fight but stays: her key still lies where the fight is
    const left: Fight = {
      ...f,
      order: [
        { id: "wren", init: null, left: { reason: null } },
        { id: "hollis", init: null, left: null },
      ],
    };
    expect([...outOfFight(e, part(f), part(left))]).toEqual([]);
    // then walks off with it
    expect([...outOfFight(e, part(f), part(left, { wren: "mill" }))]).toEqual([
      "key",
    ]);
    // walking off still in the fight, she carries it in
    expect([...outOfFight(e, part(f), part(f, { wren: "mill" }))]).toEqual([]);
  });
  it("a place no one in the fight stands at any more, and a person who left", () => {
    const e = { timers: timers(["inn", "hollis", "cup"]) };
    const gone = part(f, { wren: "mill", hollis: "mill" });
    expect([...outOfFight(e, part(f), gone)].sort()).toEqual(["cup", "inn"]);
    const none: Fight = {
      ...f,
      order: f.order.map((c) => ({ ...c, left: { reason: null } })),
    };
    expect([...outOfFight(e, part(f), part(none))].sort()).toEqual(
      ["cup", "hollis", "inn"].sort(),
    );
  });
  it("a holder is out exactly when it took part before and takes none after, in every layer (property)", () => {
    const places = [null, "inn", "mill"] as const;
    fc.assert(
      fc.property(
        fc.subarray(["wren", "tamsin", "hollis", "ghost"], { minLength: 1 }),
        fc.subarray(["wren", "tamsin", "hollis", "ghost"]),
        fc.dictionary(
          fc.constantFrom("wren", "tamsin", "hollis", "ghost", "cup", "key"),
          fc.constantFrom(...places),
        ),
        fc.subarray(ids, { minLength: 1 }),
        fc.constantFrom("timers", "masks", "told"),
        (fighters, leavers, moves, holders, layer) => {
          const before = fightOf(...fighters);
          const after: Fight = {
            ...before,
            order: before.order.map((c) =>
              leavers.includes(c.id) ? { ...c, left: { reason: null } } : c,
            ),
          };
          const held = timers(holders);
          const engine =
            layer === "timers"
              ? { timers: held }
              : layer === "masks"
                ? { masks: held.map((t) => ({ ...t, held: true })) }
                : { told: held.map((t) => ({ ...t, learners: ["wren"] })) };
          const [b, a] = [part(before), part(after, moves)];
          const out = outOfFight(engine, b, a);
          for (const id of holders) {
            const was = takesPart(
              before,
              b.entities.get(id) as Entity,
              b.entities,
            );
            const now = takesPart(
              after,
              a.entities.get(id) as Entity,
              a.entities,
            );
            expect(out.has(id), id).toBe(was && !now);
          }
          for (const id of out) expect(holders).toContain(id);
        },
      ),
    );
  });
  it("a timer on the clock is no business of it, nor is a fight that has ended", () => {
    const e = { timers: [{ holder: "cup", condition: "lit", minute: 9 }] };
    expect([...outOfFight(e, part(f), part(f, { cup: "mill" }))]).toEqual([]);
    expect([
      ...outOfFight({ timers: timers(["cup"]) }, part(null), part(null)),
    ]).toEqual([]);
  });
});
