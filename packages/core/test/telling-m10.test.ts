// M10: what a teller voices, the believed value a claim carries, and misconceptions.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { misconceptionsOf, voicedClaims } from "../src/commands/tell.ts";
import {
  type Claim,
  nameStamp,
  parseKnowledge,
  serializeKnowledge,
  tell,
} from "../src/knowledge/knowledge.ts";
import type { Entity } from "../src/world.ts";

const claim = (
  over: { [K in keyof Claim]?: Claim[K] | undefined } = {},
): Claim =>
  ({
    id: "k1",
    holder: "mira",
    about: { kind: "fact", id: "vask#loyalty" },
    mode: "observed",
    aware: true,
    state: "active",
    asserts: "Vask is loyal.",
    source: { kind: "event", ref: "ev-1" },
    sourceRevision: 1,
    at: 1,
    secret: false,
    believed: nameStamp("loyal"),
    ...over,
  }) as Claim;

const vask = (loyalty: string): Entity => ({
  path: "npcs/vask.md",
  header: {
    id: "vask",
    kind: "npc",
    name: "Vask",
    at: null,
    facts: { loyalty },
    counters: {},
    conditions: [],
    secret: {},
  } as unknown as Entity["header"],
  body: "",
});

describe("a believed value", () => {
  it("reads back from a knowledge file, and goes with a claim told on", () => {
    const c = claim();
    const p = parseKnowledge(serializeKnowledge("mira", [c]));
    expect(p.ok && p.claims[0]?.believed).toBe(nameStamp("loyal"));
    const told = tell(c, "wren", "ev-2", 2, "told.mira.x");
    expect(told.ok && told.claim.believed).toBe(nameStamp("loyal"));
    expect(told.ok && told.claim.valued).toBeUndefined();
  });
  it("is refused on a claim that is not about a fact", () => {
    const bad = claim({ about: { kind: "event", id: "ev-1" } });
    expect(parseKnowledge(serializeKnowledge("mira", [bad])).ok).toBe(false);
  });
});

describe("voicedClaims", () => {
  it("passes on at most three live claims about the subject, newest first, uncertain ones as such", () => {
    const claims = [
      claim({ id: "a", at: 1 }),
      claim({ id: "b", at: 2, mode: "rumor" }),
      claim({ id: "c", at: 3, state: "distrusted" }),
      claim({ id: "d", at: 4 }),
      claim({ id: "e", at: 5, state: "forgotten" }),
      claim({ id: "f", at: 6, gmOnly: true }),
      claim({ id: "g", at: 7, about: { kind: "fact", id: "hollis#mood" } }),
      claim({
        id: "h",
        at: 8,
        about: { kind: "event", id: "ev-8" },
        asserts: "Vask drinks.",
        believed: undefined,
      }),
    ];
    const v = voicedClaims(claims, "mira", "vask", [], ["Vask"]);
    expect(v.map((x) => [x.claim.id, x.uncertain])).toEqual([
      ["h", false],
      ["d", false],
      ["c", true],
    ]);
    expect(
      voicedClaims(claims, "mira", "vask", ["loyalty"], ["Vask"]).map(
        (x) => x.claim.id,
      ),
    ).toEqual(["d", "c", "b"]);
    expect(voicedClaims(claims, "mira", "vask", ["mood"], [])).toEqual([]);
  });
});

describe("misconceptionsOf", () => {
  it("lists a believed value the truth says otherwise, and only that (property)", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("loyal", "traitor", "unsure"),
        fc.constantFrom("loyal", "traitor", "unsure"),
        (believed, truth) => {
          const m = misconceptionsOf(
            "mira",
            [claim({ believed: nameStamp(believed) })],
            new Map([["vask", vask(truth)]]),
            new Map(),
          );
          expect(m.length).toBe(believed === truth ? 0 : 1);
          if (m[0]) expect(m[0]).toMatchObject({ fact: "vask#loyalty", truth });
        },
      ),
    );
  });
  it("a change they saw since is what they believe; a fact that is gone is no misconception", () => {
    const seen = new Map([
      [
        "vask#loyalty",
        [{ seq: 5, before: "loyal", after: "traitor", witnesses: ["mira"] }],
      ],
    ]);
    expect(
      misconceptionsOf(
        "mira",
        [claim()],
        new Map([["vask", vask("traitor")]]),
        seen,
      ),
    ).toEqual([]);
    expect(misconceptionsOf("mira", [claim()], new Map(), new Map())).toEqual(
      [],
    );
  });
});
