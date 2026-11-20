import { describe, expect, expectTypeOf, it } from "vitest";
import { isArrayOf } from "../src/guards.ts";
import { type Sha256, sha256Hex } from "../src/hash.ts";
import {
  type EventLine,
  type FileChange,
  parseDiceLine,
  parseEventLine,
  type RollLine,
  undoTarget,
} from "../src/log/events.ts";

const h = sha256Hex("f");
const event: EventLine = {
  v: 1,
  seq: 2,
  id: "ev-2",
  ts: "2026-01-01T00:00:00.000Z",
  minute: 5,
  command: "add",
  summary: "s",
  data: { a: 1 },
  files: [{ path: "a.md", before: null, after: h }],
  rolls: ["r1"],
  undoes: null,
  undoable: true,
};
const roll: RollLine = {
  v: 1,
  type: "roll",
  id: "r1",
  seq: 2,
  ts: "t",
  minute: 5,
  expr: "d20",
  who: null,
  reason: null,
  check: null,
  terms: [],
  total: 7,
};

describe("event and dice line parsers", () => {
  it("types a file change's hashes as Sha256", () => {
    expectTypeOf<FileChange["before"]>().toEqualTypeOf<Sha256 | null>();
    expectTypeOf<FileChange["after"]>().toEqualTypeOf<Sha256 | null>();
  });

  it("returns what was stored, key for key, including keys it does not know", () => {
    for (const line of [
      event,
      { ...event, extra: [1] },
      { ...event, protect: [] },
    ]) {
      const text = JSON.stringify(line);
      expect(JSON.stringify(parseEventLine(text))).toBe(text);
    }
    for (const line of [
      roll,
      { ...roll, band: null, secretStat: true, extra: 1 },
    ]) {
      const text = JSON.stringify(line);
      expect(JSON.stringify(parseDiceLine(text))).toBe(text);
    }
    const voided = JSON.stringify({
      v: 1,
      type: "void",
      id: "r1",
      seq: 3,
      ts: "t",
      x: 1,
    });
    expect(JSON.stringify(parseDiceLine(voided))).toBe(voided);
  });

  it("still accepts a roll whose terms are any array (acceptance is unchanged)", () => {
    expect(
      parseDiceLine(JSON.stringify({ ...roll, terms: [1, "x"] })),
    ).not.toBeNull();
    expect(parseDiceLine(JSON.stringify({ ...roll, terms: {} }))).toBeNull();
  });

  it("refuses a file hash that is not 64 lowercase hex digits", () => {
    for (const bad of ["h1", h.toUpperCase(), h.slice(1), 5, undefined]) {
      const files = [{ path: "a.md", before: bad, after: h }];
      expect(parseEventLine(JSON.stringify({ ...event, files }))).toBeNull();
    }
  });

  it("refuses each malformed field of an event", () => {
    for (const bad of [
      { v: 2 },
      { seq: 0 },
      { seq: 1.5 },
      { id: 1 },
      { minute: -1 },
      { data: [] },
      { files: [null] },
      { rolls: [1] },
      { undoes: "1" },
      { undoable: 1 },
      { protect: [1] },
    ])
      expect(
        parseEventLine(JSON.stringify({ ...event, ...bad })),
        JSON.stringify(bad),
      ).toBeNull();
  });
});

describe("undoTarget", () => {
  const at = (seq: number, extra: Partial<EventLine> = {}): EventLine => ({
    ...event,
    seq,
    id: `ev-${seq}`,
    files: [],
    ...extra,
  });
  it("is the latest undoable event nobody undid", () => {
    expect(undoTarget([])).toBeNull();
    expect(undoTarget([at(1), at(2), at(3, { undoes: 2 })])?.seq).toBe(1);
    expect(undoTarget([at(1, { undoable: false })])).toBeNull();
    expect(undoTarget([at(1), at(2)])?.seq).toBe(2);
  });
});

describe("isArrayOf", () => {
  const isNum = (x: unknown): x is number => typeof x === "number";
  it("takes only arrays whose every element passes", () => {
    expect(isArrayOf([], isNum)).toBe(true);
    expect(isArrayOf([1, 2], isNum)).toBe(true);
    expect(isArrayOf([1, "2"], isNum)).toBe(false);
    expect(isArrayOf({ length: 0 }, isNum)).toBe(false);
    expect(isArrayOf(null, isNum)).toBe(false);
  });
});
