// M14: an exit's kind, crossing and hidden mark in its place's file, and what a viewer sees of
// hidden ways (world/ways.ts).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type EntityHeader,
  type Exit,
  parseEntityFile,
  serializeEntityFile,
  WAY_CROSSINGS,
  WAY_KINDS,
} from "../src/entity/entityFile.ts";
import type { Claim } from "../src/knowledge/knowledge.ts";
import {
  exitsSeen,
  graphSeen,
  KNOWS_EVERY_WAY,
  seesPlace,
  wayEnds,
  wayId,
  wayKnowledge,
} from "../src/world/ways.ts";
import type { Entity } from "../src/world.ts";

const place = (id: string, exits: Exit[], hidden = false): Entity => ({
  path: `places/${id}.md`,
  body: "",
  header: {
    kind: "place",
    id,
    name: id,
    at: null,
    exits,
    ...(hidden ? { hidden: true as const } : {}),
    facts: {},
    counters: {},
    conditions: [],
    managed: {},
    secret: {},
    extra: [],
  },
});

const claim = (holder: string, kind: "link" | "place", id: string): Claim => ({
  id: `k-${holder}-${id}`,
  holder,
  about: { kind, id },
  mode: "observed",
  aware: true,
  state: "active",
  asserts: "found it",
  source: { kind: "event", ref: "ev-1" },
  sourceRevision: 1,
  at: 1,
  secret: false,
});

describe("an exit's marks in the place file", () => {
  it("round-trip: kind, crossing and hidden, after the minutes or without them", () => {
    const exit = fc.record(
      {
        to: fc.constantFrom("mill", "ford", "vault"),
        minutes: fc.option(fc.integer({ min: 0, max: 100_000 })),
        kind: fc.constantFrom(...WAY_KINDS),
        crossing: fc.constantFrom(...WAY_CROSSINGS),
        hidden: fc.constant(true as const),
      },
      { requiredKeys: ["to", "minutes"] },
    );
    fc.assert(
      fc.property(
        fc.uniqueArray(exit, { selector: (e) => e.to, maxLength: 3 }),
        fc.boolean(),
        (exits, hidden) => {
          const e = place("inn", exits, hidden);
          const text = serializeEntityFile(e.header, "");
          const back = parseEntityFile(text).header;
          expect(back?.exits).toEqual(exits);
          expect(back?.hidden === true).toBe(hidden);
        },
      ),
    );
  });

  it("an old exit line reads as before; a word that is no mark, or one twice, is refused", () => {
    const head = (line: string) =>
      `---\nbardo: place\nid: inn\nname: "Inn"\nexits:\n${line}\n---\n`;
    expect(parseEntityFile(head("  - mill: 20")).header?.exits).toEqual([
      { to: "mill", minutes: 20 },
    ]);
    expect(
      parseEntityFile(head("  - mill: 20 trail ford hidden")).header?.exits,
    ).toEqual([
      {
        to: "mill",
        minutes: 20,
        kind: "trail",
        crossing: "ford",
        hidden: true,
      },
    ]);
    // M17: a pack's kind is its own field, way=<kind>, so one named like a mark stays a kind
    for (const kind of ["jump", "ferry", "hidden", "pass", "constructor"]) {
      const exits = parseEntityFile(head(`  - mill: 20 way=${kind} ford`))
        .header?.exits;
      expect(exits).toEqual([
        { to: "mill", minutes: 20, kind, crossing: "ford" },
      ]);
      const again = parseEntityFile(
        serializeEntityFile(
          {
            ...(parseEntityFile(head("  - mill: 20")).header as EntityHeader),
            exits: exits ?? [],
          },
          "",
        ),
      ).header?.exits;
      expect(again).toEqual(exits);
    }
    expect(() => parseEntityFile(head("  - mill: 20 swamp"))).toThrow(
      /An exit looks like/,
    );
    expect(() => parseEntityFile(head("  - mill: 20 road trail"))).toThrow(
      /An exit looks like/,
    );
  });

  it("hidden: true is read on a place only; anywhere else, or any other value, stays an unknown line", () => {
    const thing = parseEntityFile(
      '---\nbardo: thing\nid: key\nname: "Key"\nhidden: true\n---\n',
    ).header;
    expect(thing?.hidden).toBeUndefined();
    expect(thing?.extra).toContain("hidden: true");
    const odd = parseEntityFile(
      '---\nbardo: place\nid: inn\nname: "Inn"\nhidden: maybe\n---\n',
    ).header;
    expect(odd?.hidden).toBeUndefined();
    expect(odd?.extra).toContain("hidden: maybe");
  });
});

describe("what a viewer sees of hidden ways", () => {
  const entities = new Map(
    [
      place("inn", [
        { to: "square", minutes: 4 },
        { to: "cellar", minutes: 1, hidden: true },
      ]),
      place("cellar", [{ to: "vault", minutes: 2 }]),
      place("vault", [], true),
      place("square", []),
    ].map((e) => [e.header.id, e]),
  );

  it("a hidden exit or one to a secret place shows only once its holder's claim found it", () => {
    const none = wayKnowledge([], ["wren"]);
    expect(
      exitsSeen(entities, entities.get("inn"), none).map((x) => x.to),
    ).toEqual(["square"]);
    expect(exitsSeen(entities, entities.get("cellar"), none)).toEqual([]);
    const k = wayKnowledge(
      [
        claim("wren", "link", wayId("inn", "cellar")),
        claim("tamsin", "place", "vault"),
      ],
      ["wren"],
    );
    expect(
      exitsSeen(entities, entities.get("inn"), k).map((x) => x.to),
    ).toEqual(["square", "cellar"]);
    // Tamsin's claim is not Wren's
    expect(seesPlace(entities, "vault", k)).toBe(false);
    expect(seesPlace(entities, "vault", KNOWS_EVERY_WAY)).toBe(true);
    const forgotten = wayKnowledge(
      [
        {
          ...claim("wren", "link", wayId("inn", "cellar")),
          state: "forgotten",
        },
      ],
      ["wren"],
    );
    expect(forgotten.knowsWay("inn", "cellar")).toBe(false);
  });

  it("the routing graph keeps every place and only the ways seen", () => {
    const g = graphSeen(entities, wayKnowledge([], ["wren"]));
    expect([...g.keys()].sort()).toEqual(["cellar", "inn", "square", "vault"]);
    expect(g.get("inn")?.map((x) => x.to)).toEqual(["square"]);
  });

  it("a link claim's id names its two ends; nothing else reads as one", () => {
    expect(wayEnds(wayId("inn", "cellar"))).toEqual({
      from: "inn",
      to: "cellar",
    });
    expect(wayEnds("inn")).toBeNull();
    expect(wayEnds("a.b.c")).toBeNull();
  });
});
