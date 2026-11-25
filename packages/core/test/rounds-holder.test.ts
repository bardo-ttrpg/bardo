// Who takes part in the running fight, for a duration in rounds (fight/roundsHolder.ts, review
// m10-fixes-9 P2-3): a person in it, a place someone in it stands at, a thing lying at such a
// place or carried by someone in it.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import { roundsRefusal, takesPart } from "../src/fight/roundsHolder.ts";
import type { Fight } from "../src/state.ts";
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
