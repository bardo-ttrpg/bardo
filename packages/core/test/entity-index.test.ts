import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  INDEX_SHARDS,
  type IndexEntry,
  indexWrites,
  parseEntityFile,
  parseShard,
  type Sha256,
  sameStamp,
  settled,
  sha256Hex,
  shardNumber,
  shardOf,
  shardPath,
  shardText,
} from "../src/index.ts";

const MADE = "bardo test";
const header = (id: string, at: string | null = "inn") => {
  const h = parseEntityFile(
    `---\nbardo: npc\nid: ${id}\nname: "${id}"\n${at ? `at: ${at}\n` : ""}---\nbody\n`,
  ).header;
  if (!h) throw new Error("no header");
  return h;
};
const entry = (path: string, over: Partial<IndexEntry> = {}): IndexEntry => ({
  path,
  hash: sha256Hex(path),
  stamp: { size: 10, mtime: "1000", ctime: "2000", ino: "7" },
  header: header(path.slice(path.indexOf("/") + 1, -3)),
  ...over,
});

describe("the entity index format", () => {
  it("puts every path in one of its shards, the same one each time", () => {
    fc.assert(
      fc.property(fc.string(), (p) => {
        const n = shardOf(p);
        expect(n).toBeGreaterThanOrEqual(0);
        expect(n).toBeLessThan(INDEX_SHARDS);
        expect(shardOf(p)).toBe(n);
        expect(shardNumber(shardPath(n))).toBe(n);
      }),
    );
    expect(shardNumber(".bardo/index/40.json")).toBeNull();
    expect(shardNumber(".bardo/index/0.json")).toBeNull();
    expect(shardNumber(".bardo/state.json")).toBeNull();
  });

  it("reads back what it wrote, and nothing damaged, edited, misplaced or another Bardo's", () => {
    const entries = ["npcs/a.md", "npcs/b.md", "things/c.md", "places/d.md"]
      .map((p) => entry(p))
      .filter((e) => shardOf(e.path) === shardOf("npcs/a.md"));
    const n = shardOf("npcs/a.md");
    const text = shardText(entries, n, sha256Hex, MADE);
    expect(parseShard(text, n, sha256Hex, MADE)).toEqual(
      [...entries].sort((a, b) => (a.path < b.path ? -1 : 1)),
    );
    expect(parseShard(text, n, sha256Hex, "bardo 9.9.9")).toBeNull();
    expect(
      parseShard(text, (n + 1) % INDEX_SHARDS, sha256Hex, MADE),
    ).toBeNull();
    expect(parseShard(text.slice(0, -10), n, sha256Hex, MADE)).toBeNull();
    expect(
      parseShard(text.replace('"inn"', '"mill"'), n, sha256Hex, MADE),
    ).toBeNull();
    expect(parseShard("", n, sha256Hex, MADE)).toBeNull();
    expect(parseShard("{not json\n[]", n, sha256Hex, MADE)).toBeNull();
    // an entry filed in the wrong shard is no shard of this index
    const other = entry("npcs/zz.md");
    const m = shardOf(other.path);
    expect(
      parseShard(
        shardText([other], m, sha256Hex, MADE),
        (m + 1) % INDEX_SHARDS,
        sha256Hex,
        MADE,
      ),
    ).toBeNull();
  });

  it("never throws on any text", () => {
    fc.assert(
      fc.property(fc.string(), fc.nat(INDEX_SHARDS - 1), (t, n) => {
        parseShard(t, n, sha256Hex, MADE);
      }),
    );
  });

  it("writes only the shards whose entries changed, and removes a shard left empty", () => {
    const a = entry("npcs/a.md");
    const b = entry("npcs/b.md");
    const before = new Map([
      [shardOf(a.path), [a]],
      [shardOf(b.path), [b]],
    ]);
    expect(indexWrites(before, [a, b], sha256Hex, MADE)).toEqual([]);
    const moved = { ...a, hash: sha256Hex("other") as Sha256, stamp: null };
    expect(indexWrites(before, [moved, b], sha256Hex, MADE)).toEqual([
      {
        path: shardPath(shardOf(a.path)),
        content: shardText([moved], shardOf(a.path), sha256Hex, MADE),
      },
    ]);
    expect(indexWrites(before, [b], sha256Hex, MADE)).toEqual([
      { path: shardPath(shardOf(a.path)), content: null },
    ]);
    // a damaged shard is written again even when its entries are as they were
    const damaged = new Map([
      [shardOf(a.path), null],
      [shardOf(b.path), [b]],
    ]);
    expect(
      indexWrites(damaged, [a, b], sha256Hex, MADE).map((w) => w.path),
    ).toEqual([shardPath(shardOf(a.path))]);
    // a missing shard with nothing in it stays missing
    expect(indexWrites(new Map(), [], sha256Hex, MADE)).toEqual([]);
  });

  it("trusts a stamp only once its last change has settled", () => {
    const s = {
      size: 1,
      mtime: "5",
      ctime: String(10_000n * 1_000_000n),
      ino: "1",
    };
    expect(settled(s, 12_000, 2000)).toBe(true);
    expect(settled(s, 11_999, 2000)).toBe(false);
    // a future change time (a clock set back) is never settled
    expect(settled(s, 9_000, 0)).toBe(false);
    expect(sameStamp(s, { ...s })).toBe(true);
    for (const k of ["size", "mtime", "ctime", "ino"] as const)
      expect(
        sameStamp(s, { ...s, [k]: k === "size" ? 2 : "9" } as typeof s),
      ).toBe(false);
  });
});
