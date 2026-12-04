import { type Sha256, sha256Hex } from "@bardo/core";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  type Journal,
  type JournalWrite,
  parseJournal,
} from "../src/journal.ts";

const event = JSON.stringify({
  v: 1,
  seq: 2,
  id: "ev-2",
  ts: "2026-11-18T00:00:00.000Z",
  minute: 0,
  command: "record",
  summary: "x",
  data: {},
  files: [],
  rolls: [],
  undoes: null,
  undoable: true,
});

const hash = sha256Hex("was\n");

/** A journal as `commit` writes it: keys in the order `commit` builds them. */
const stored = (over: Record<string, unknown> = {}) => ({
  v: 2,
  seq: 2,
  writes: [
    { path: "sessions/2026-01-01.md", content: "# A\n", before: hash },
    { path: "sessions/2026-01-02.md", content: null, before: null },
  ],
  undo: null,
  prune: null,
  event,
  dice: [],
  state: { bardo: 1, revision: 2, clock: 0 },
  ...over,
});

const parse = (j: unknown) => parseJournal(JSON.stringify(j));

describe("parseJournal", () => {
  it("reads a stored journal back to the same bytes", () => {
    const text = JSON.stringify(stored());
    const j = parseJournal(text);
    expect(j).not.toBeNull();
    expect(JSON.stringify(j)).toBe(text);
  });

  it("types a write's `before` as a hash, and keeps the stored key", () => {
    expectTypeOf<JournalWrite["before"]>().toEqualTypeOf<Sha256 | null>();
    expectTypeOf<Journal["writes"][number]>().toEqualTypeOf<JournalWrite>();
    // @ts-expect-error a plain string is not a hash
    const plain: JournalWrite = { path: "a.md", content: "", before: "abc" };
    expect(plain.before).toBe("abc");
    const j = parse(stored());
    expect(j?.writes.map((w) => w.before)).toEqual([hash, null]);
  });

  it("refuses a `before` that is not a lowercase sha-256 hex, or is missing", () => {
    for (const before of [
      "abc",
      hash.toUpperCase(),
      `${hash}0`,
      7,
      {},
      undefined,
    ])
      expect(
        parse(
          stored({
            writes: [{ path: "sessions/2026-01-01.md", content: "x", before }],
          }),
        ),
        String(before),
      ).toBeNull();
  });

  it("refuses what the old reader refused", () => {
    const refused: Record<string, unknown>[] = [
      { v: 1 },
      { seq: 0, state: { bardo: 1, revision: 0, clock: 0 } },
      { seq: 1.5 },
      { writes: "none" },
      { dice: {} },
      { event: 1 },
      { event: "not json" },
      { state: { bardo: 1, revision: 3, clock: 0 } },
      { state: { bardo: 2, revision: 2, clock: 0 } },
      { state: null },
      { undo: 1 },
      { undo: { v: 1, seq: 9, files: [] } },
      { prune: ".bardo/undo/2.json" },
      { prune: ".bardo/undo/0.json" },
      { prune: "../x.json" },
      { prune: 7 },
      { dice: [1] },
      { dice: ['{"v":1}'] },
      { writes: [{ path: "../x.md", content: "x", before: null }] },
      {
        writes: [{ path: "sessions/2026-01-01.md", content: 1, before: null }],
      },
      {
        writes: [
          { path: "sessions/2026-01-01.md", content: "x", before: null },
          { path: "sessions/2026-01-01.md", content: "y", before: null },
        ],
      },
      { writes: [null] },
    ];
    for (const over of refused)
      expect(parse(stored(over)), JSON.stringify(over)).toBeNull();
    expect(parseJournal("{")).toBeNull();
    expect(parseJournal("null")).toBeNull();
    expect(parseJournal("[]")).toBeNull();
  });

  it("hands recovery the undo image as it was written: unknown keys and key order stay", () => {
    const undos = [
      {
        v: 1,
        seq: 2,
        files: [
          { path: "sessions/2026-01-01.md", before: "old", after: hash, zz: 2 },
        ],
        zzz: 1,
      },
      {
        zzz: 1,
        files: [{ after: hash, before: null, path: "sessions/2026-01-01.md" }],
        seq: 2,
        v: 1,
        state: { zz: 1, after: hash, before: { clock: 0 } },
      },
      {
        state: { before: { bardo: 1, clock: 0, extra: [1] }, after: hash },
        seq: 2,
        files: [],
        v: 1,
      },
    ];
    for (const undo of undos) {
      const j = parse(stored({ undo }));
      expect(j, JSON.stringify(undo)).not.toBeNull();
      expect(JSON.stringify(j?.undo), JSON.stringify(undo)).toBe(
        JSON.stringify(undo),
      );
    }
  });

  it("accepts a prune below the journal's own number", () => {
    const j = parse(stored({ prune: ".bardo/undo/1.json" }));
    expect(j?.prune).toBe(".bardo/undo/1.json");
  });
});
