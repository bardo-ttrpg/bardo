// Review m10b-sight-log round 1, P3-1: a damaged sight is a damaged line. isSight checks every
// field of a sight, so a bad value in any of them makes its event line one parseEventLine
// refuses (check reports it) rather than one a view breaks on.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { isSight, parseEventLine } from "../src/index.ts";

/** A sight with every field set, each to a sound value. */
const FULL = {
  command: "roll",
  line: "wren rolled 1d20 = 12",
  names: [{ id: "wren", kind: "character" }],
  visits: ["square"],
  rolls: ["r1"],
  undoes: 3,
  keys: [{ id: "r1", key: "wren||expr:1d20", blind: true }],
  held: [{ kind: "counter", holder: "wren", key: "hp", before: 6, after: 4 }],
  bookkeeping: true,
  handChange: true,
  parts: true,
  touches: { kind: "quest", id: "q1" },
  dice: [
    {
      id: "r1",
      who: "wren",
      expr: "1d20",
      total: 12,
      band: null,
      reason: "pick the lock",
      forced: true,
      label: "first",
      check: null,
      table: "omens",
      entry: "a crow",
      effect: "dazed",
      mod: 1,
      modReason: "a charm",
      target: "Hollis",
    },
  ],
  conditions: [
    {
      holder: "wren",
      key: "dazed",
      before: false,
      after: true,
      by: ["wren"],
      observed: true,
      told: true,
      toldEnd: true,
    },
  ],
  facts: [{ holder: "wren", key: "mood", after: "calm", claim: "c1" }],
  learned: [{ id: "veiled", claim: "c2", stamp: "0123456789abcdef" }],
  forgets: ["c3"],
  fight: { round: 1, turns: 2 },
  fired: ["c1"],
};

const str = (v: unknown) => typeof v === "string";
const strOrNull = (v: unknown) => v === null || str(v);
const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const count = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;
const optional = (good: (v: unknown) => boolean) => (v: unknown) =>
  v === undefined || good(v);
const mark = optional((v) => v === true);
const arrayField = (v: unknown) => Array.isArray(v);

/** Each field of FULL, by its path, and what it may hold, written apart from isSight. */
const FIELDS: [readonly (string | number)[], (v: unknown) => boolean][] = [
  [["command"], str],
  [["line"], strOrNull],
  [["names"], arrayField],
  [["names", 0, "id"], str],
  [["names", 0, "kind"], strOrNull],
  [["visits"], optional(arrayField)],
  [["visits", 0], str],
  [["rolls"], arrayField],
  [["rolls", 0], str],
  [["undoes"], optional((v) => Number.isSafeInteger(v) && (v as number) > 0)],
  [["keys"], optional(arrayField)],
  [["keys", 0, "id"], str],
  [["keys", 0, "key"], str],
  [["keys", 0, "blind"], mark],
  [["held"], optional(arrayField)],
  [
    ["held", 0, "kind"],
    (v) => ["counter", "condition", "fight"].includes(v as string),
  ],
  [["held", 0, "holder"], str],
  [["held", 0, "key"], str],
  [
    ["held", 0, "before"],
    (v) => v === null || typeof v === "boolean" || num(v),
  ],
  [["held", 0, "after"], (v) => v === null || typeof v === "boolean" || num(v)],
  [["bookkeeping"], mark],
  [["handChange"], mark],
  [["parts"], mark],
  [
    ["touches"],
    optional((v) => typeof v === "object" && v !== null && !Array.isArray(v)),
  ],
  [["touches", "kind"], (v) => v === "quest" || v === "thread"],
  [["touches", "id"], str],
  [["dice"], optional(arrayField)],
  [["dice", 0, "id"], str],
  [["dice", 0, "who"], str],
  [["dice", 0, "expr"], str],
  [["dice", 0, "total"], (v) => num(v) || v === "[hidden]"],
  [["dice", 0, "band"], strOrNull],
  [["dice", 0, "reason"], strOrNull],
  [["dice", 0, "forced"], mark],
  [["dice", 0, "label"], optional(str)],
  [["dice", 0, "check"], strOrNull],
  [["dice", 0, "table"], optional(str)],
  [["dice", 0, "entry"], optional(str)],
  [["dice", 0, "effect"], optional(str)],
  [["dice", 0, "mod"], optional(num)],
  [["dice", 0, "modReason"], optional(str)],
  [["dice", 0, "target"], optional(str)],
  [["conditions"], optional(arrayField)],
  [["conditions", 0, "holder"], str],
  [["conditions", 0, "key"], str],
  [["conditions", 0, "before"], (v) => typeof v === "boolean"],
  [["conditions", 0, "after"], (v) => typeof v === "boolean"],
  [["conditions", 0, "by"], (v) => Array.isArray(v) && v.every(str)],
  [["conditions", 0, "observed"], mark],
  [["conditions", 0, "told"], mark],
  [["conditions", 0, "toldEnd"], mark],
  [["facts"], optional(arrayField)],
  [["facts", 0, "holder"], str],
  [["facts", 0, "key"], str],
  [
    ["facts", 0, "after"],
    (v) => v === null || str(v) || num(v) || typeof v === "boolean",
  ],
  [["facts", 0, "claim"], optional(str)],
  [["learned"], optional(arrayField)],
  [["learned", 0, "id"], str],
  [["learned", 0, "claim"], str],
  [["learned", 0, "stamp"], str],
  [["forgets"], optional(arrayField)],
  [["forgets", 0], str],
  [
    ["fight"],
    optional((v) => typeof v === "object" && v !== null && !Array.isArray(v)),
  ],
  [["fight", "round"], count],
  [["fight", "turns"], count],
  [["fired"], optional(arrayField)],
  [["fired", 0], str],
];

/** FULL with the field at `path` set to `value` (a copy). */
const damaged = (path: readonly (string | number)[], value: unknown) => {
  const copy = JSON.parse(JSON.stringify(FULL)) as Record<
    string | number,
    unknown
  >;
  let at: Record<string | number, unknown> = copy;
  for (const k of path.slice(0, -1))
    at = at[k] as Record<string | number, unknown>;
  const last = path.at(-1) as string | number;
  // a field left out; an element of a list stays in it, as undefined (null in JSON)
  if (value === undefined && typeof last === "string") delete at[last];
  else at[last] = value;
  return copy;
};

const lineWith = (sight: unknown) =>
  JSON.stringify({
    v: 1,
    seq: 1,
    id: "ev-1",
    ts: "2026-11-25T00:00:00.000Z",
    minute: 0,
    command: "roll",
    summary: "a roll",
    data: {},
    files: [],
    rolls: [],
    undoes: null,
    undoable: true,
    sights: { of: ["wren"], by: { ":party": sight } },
  });

describe("a damaged sight is a damaged line (review m10b P3-1)", () => {
  it("a sight with every field sound is a sight, and its line parses", () => {
    expect(isSight(FULL)).toBe(true);
    expect(parseEventLine(lineWith(FULL))).not.toBeNull();
    for (const [path, good] of FIELDS)
      expect(good(valueAt(path)), path.join(".")).toBe(true);
  });

  it("a bad value in any one field makes it no sight, and its line damaged (property)", () => {
    for (const [path, good] of FIELDS)
      fc.assert(
        fc.property(
          fc
            .oneof(fc.jsonValue(), fc.constant(undefined))
            .filter((v) => !good(v)),
          (bad) => {
            const sight = damaged(path, bad);
            expect(
              isSight(sight),
              `${path.join(".")} = ${JSON.stringify(bad)}`,
            ).toBe(false);
            expect(parseEventLine(lineWith(sight))).toBeNull();
          },
        ),
        { numRuns: 40 },
      );
  });
});

function valueAt(path: readonly (string | number)[]): unknown {
  let at: unknown = FULL;
  for (const k of path) at = (at as Record<string | number, unknown>)[k];
  return at;
}
