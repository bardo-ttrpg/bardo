// The player views that sit beside their decisions: a decision's output plus the lens gives the
// data a command shows. The party view never shows a hidden entity's name or id, nor a value a
// secret stat or counter gives away; the GM view shows them.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import {
  type CounterOutput,
  conditionView,
  counterView,
} from "../src/commands/counter.ts";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import { HIDDEN, makeLens } from "../src/views/lens.ts";
import type { Entity } from "../src/world.ts";

const FILES = [
  '---\nbardo: character\nid: wren\nname: "Wren"\nat: inn\nfacts:\n  wits: 2\ncounters:\n  hp: 73142\nsecret:\n  hp: 73142\n---\n',
  '---\nbardo: character\nid: tamsin\nname: "Tamsin"\nat: inn\ncounters:\n  hp: 10\n---\n',
  '---\nbardo: npc\nid: hooded\nname: "Sister Ide"\nshown_as: "a hooded pilgrim"\nat: inn\ncounters:\n  ward: 9731\nsecret:\n  ward: 9731\n---\n',
  '---\nbardo: place\nid: inn\nname: "The Inn"\n---\n',
  '---\nbardo: place\nid: crossing\nname: "Silverbriar"\nshown_as: "a nameless crossing"\n---\n',
];
const entityOf = (text: string): Entity => {
  const { header, body } = parseEntityFile(text);
  if (!header) throw new Error("no header");
  return { path: `x/${header.id}.md`, header, body };
};
const entities: ReadonlyMap<string, Entity> = new Map(
  FILES.map((t) => {
    const e = entityOf(t);
    return [e.header.id, e];
  }),
);
const config = { ...defaultConfig("T"), party: ["wren", "tamsin"] };
const world = { config, entities, claims: [] };
const party = makeLens({ kind: "party" }, world);
const gm = makeLens({ kind: "gm" }, world);

/** What must never reach a party view: hidden names and ids, and the planted secret numbers. */
const HIDDEN_WORDS = [/sister ide/i, /silverbriar/i, /"hooded"/, /"crossing"/];
const leaks = (v: unknown) =>
  HIDDEN_WORDS.filter((re) => re.test(JSON.stringify(v))).map(String);

const counterOut = (o: Partial<CounterOutput> = {}): CounterOutput => ({
  id: "wren",
  counter: "hp",
  before: 73142,
  after: 73141,
  delta: -1,
  atOrBelowZero: false,
  reason: null,
  secret: true,
  ...o,
});

describe("counterView", () => {
  it("hides every value of a secret counter, and whether it reached 0 is null", () => {
    expect(counterView(counterOut(), party)).toEqual({
      id: "wren",
      counter: "hp",
      before: HIDDEN,
      after: HIDDEN,
      delta: HIDDEN,
      atOrBelowZero: null,
      reason: null,
      secret: true,
      name: "Wren",
    });
  });
  it("shows a plain counter; a secret one stays hidden in any view (scene --gm shows it)", () => {
    const plain = counterOut({ id: "tamsin", before: 10, after: 0 });
    expect(counterView({ ...plain, secret: false }, party)).toMatchObject({
      before: 10,
      after: 0,
      atOrBelowZero: false,
      name: "Tamsin",
    });
    expect(counterView(counterOut(), gm)).toMatchObject({
      before: HIDDEN,
      after: HIDDEN,
      delta: HIDDEN,
      atOrBelowZero: null,
      name: "Wren",
    });
  });
  it("names a hidden entity as the party knows it, with no id", () => {
    const v = counterView(counterOut({ id: "hooded", counter: "ward" }), party);
    expect(v.name).toBe("a hooded pilgrim");
    expect(v.id).toBeUndefined();
    expect(Object.keys(v)).toEqual([
      "id",
      "counter",
      "before",
      "after",
      "delta",
      "atOrBelowZero",
      "reason",
      "secret",
      "name",
    ]);
  });
  it("property: the party view of a secret counter holds no number and no hidden name", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("wren", "hooded", "tamsin", "inn", "crossing"),
        fc.option(fc.integer({ min: -1e9, max: 1e9 }), { nil: null }),
        fc.integer({ min: -1e9, max: 1e9 }),
        (id, before, after) => {
          const v = counterView(
            counterOut({
              id,
              before,
              after,
              delta: after - (before ?? 0),
              atOrBelowZero: after <= 0,
            }),
            party,
          );
          expect(JSON.stringify(v)).not.toMatch(/\d/);
          expect(v.atOrBelowZero).toBeNull();
          expect(leaks(v)).toEqual([]);
        },
      ),
    );
  });
});

describe("conditionView", () => {
  it("names the entity as the view knows it", () => {
    const o = {
      id: "hooded",
      condition: "prone",
      op: "add" as const,
      conditions: ["prone"],
    };
    expect(conditionView(o, party)).toEqual({
      id: undefined,
      condition: "prone",
      op: "add",
      conditions: ["prone"],
      name: "a hooded pilgrim",
    });
    expect(conditionView(o, gm)).toMatchObject({
      id: "hooded",
      name: "Sister Ide",
    });
  });
  it("property: the party view never names a hidden entity", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...entities.keys()),
        fc.stringMatching(/^[a-z][a-z-]{0,10}$/),
        (id, condition) => {
          const v = conditionView(
            { id, condition, op: "add", conditions: [condition] },
            party,
          );
          expect(leaks(v)).toEqual([]);
        },
      ),
    );
  });
});
