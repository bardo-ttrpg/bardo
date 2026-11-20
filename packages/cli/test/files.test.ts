// The store's bounded reader: it never reads more than a file's cap + 1 bytes, and a file over a
// parser's cap reads as a prefix that parser refuses exactly as it refuses the whole file.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CALENDAR_PATH,
  GEOGRAPHY_PATH,
  HISTORY_PATH,
  MARKETS_PATH,
  PACK_PATH,
  parseCalendar,
  parseEntityFile,
  parseGeography,
  parseHistory,
  parseKnowledge,
  parseMarkets,
  parsePack,
  parseRuleFile,
} from "@bardo/core";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { capOf, readBounded } from "../src/files.ts";
import { cleanup, tempDir } from "./helpers.ts";

const dir = tempDir();
afterAll(() => cleanup(dir));

const tooLarge: Record<string, (text: string) => boolean> = {
  "npcs/x.md": (t) => {
    try {
      parseEntityFile(t);
      return false;
    } catch (e) {
      return (e as { code?: string }).code === "TOO_LARGE";
    }
  },
  "knowledge/x.md": (t) => {
    const k = parseKnowledge(t);
    return !k.ok && k.issues.includes("TOO_LARGE");
  },
  "rules/x.md": (t) => {
    const r = parseRuleFile(t);
    return !r.ok && r.issue === "TOO_LARGE";
  },
  [CALENDAR_PATH]: (t) => {
    const c = parseCalendar(t);
    return !c.ok && c.issues.includes("TOO_LARGE");
  },
  [PACK_PATH]: (t) => {
    const p = parsePack(t);
    return !p.ok && p.issues.some((i) => i.message.includes("larger"));
  },
  [GEOGRAPHY_PATH]: (t) => {
    const g = parseGeography(t);
    return !g.ok && g.issues.includes("TOO_LARGE");
  },
  [HISTORY_PATH]: (t) => {
    const h = parseHistory(t);
    return !h.ok && h.issues.includes("TOO_LARGE");
  },
  [MARKETS_PATH]: (t) => {
    const m = parseMarkets(t);
    return !m.ok && m.issues.includes("TOO_LARGE");
  },
};

describe("capOf", () => {
  it("gives every parsed file its parser's cap and the logs none", () => {
    for (const rel of Object.keys(tooLarge))
      expect(capOf(rel)?.parsed, rel).toBe(true);
    expect(capOf(".bardo/events.jsonl")).toBeNull();
    expect(capOf(".bardo/dice.jsonl")).toBeNull();
    for (const rel of [
      "bardo.json",
      "sessions/2026-01-01.md",
      ".bardo/state.json",
      ".bardo/pending.json",
      ".bardo/undo/3.json",
      "rules/world/other.md",
    ])
      expect(capOf(rel)?.parsed, rel).toBe(false);
  });
});

describe("readBounded", () => {
  it("reads a small file whole and a large one up to cap + 1 bytes", () => {
    const f = join(dir, "f.md");
    writeFileSync(f, "hello");
    expect(readBounded(f, 10)).toMatchObject({ kind: "file", over: false });
    writeFileSync(f, "x".repeat(1000));
    const r = readBounded(f, 10);
    expect(r.kind === "file" && r.bytes.length).toBe(11);
    expect(r).toMatchObject({ over: true });
    expect(readBounded(join(dir, "missing.md"), 10)).toEqual({
      kind: "absent",
    });
    expect(readBounded(dir, 10)).toEqual({ kind: "not-file" });
  });

  it("a prefix of a file over a parser's cap is refused by that parser as too large, whatever the text", () => {
    for (const [rel, refuses] of Object.entries(tooLarge)) {
      const cap = capOf(rel);
      if (!cap) throw new Error(rel);
      fc.assert(
        fc.property(
          fc.string({ unit: "grapheme", minLength: 1, maxLength: 8 }),
          fc.integer({ min: 1, max: 64 }),
          (unit, extra) => {
            const f = join(dir, "big");
            const reps = Math.ceil(
              (cap.bytes + extra) / Buffer.byteLength(unit),
            );
            writeFileSync(f, unit.repeat(reps));
            const r = readBounded(f, cap.bytes);
            if (r.kind !== "file") return false;
            return r.over && refuses(r.bytes.toString("utf8"));
          },
        ),
        { numRuns: 8 },
      );
    }
  }, 60_000);
});
