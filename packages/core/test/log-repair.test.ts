// Review r2 item 6: check --fix may repair only a torn last line of a log.
import { describe, expect, it } from "vitest";
import { logRepair, parseDiceLine, parseEventLine } from "../src/log/events.ts";

const ev = (seq: number) =>
  JSON.stringify({
    v: 1,
    seq,
    id: `ev-${seq}`,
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

// the store compares the lines' bytes; these logs are ASCII, so their text will do
const repair = (text: string, parse: (line: string) => unknown) => {
  const lines = text.split("\n");
  return logRepair(text, parse, (n) => {
    const [frag = "", whole = ""] = lines.slice(n - 1);
    return whole.length > frag.length && whole.startsWith(frag);
  });
};

describe("logRepair", () => {
  it("finds nothing to repair in a sound log", () => {
    expect(repair(`${ev(1)}\n${ev(2)}\n`, parseEventLine)).toBeNull();
    expect(repair("", parseEventLine)).toBeNull();
  });
  it("removes a partial last line, with or without its newline", () => {
    expect(repair(`${ev(1)}\n${ev(2).slice(0, 40)}`, parseEventLine)).toEqual({
      ok: true,
      line: 2,
      lines: 1,
    });
    expect(repair(`${ev(1)}\n${ev(2).slice(0, 40)}\n`, parseEventLine)).toEqual(
      { ok: true, line: 2, lines: 2 },
    );
  });
  it("removes a fragment followed by a complete copy of the same record", () => {
    const text = `${ev(1)}\n${ev(2).slice(0, 80)}\n${ev(2)}\n`;
    expect(repair(text, parseEventLine)).toEqual({
      ok: true,
      line: 2,
      lines: 1,
    });
  });
  it("refuses any other damage", () => {
    const refuses = (text: string) =>
      expect(repair(text, parseEventLine), text).toMatchObject({
        ok: false,
      });
    refuses(`${ev(1).slice(0, 30)}\n${ev(2)}\n`); // a fragment that is not of the next record
    refuses(`not json\n${ev(1)}\n${ev(2)}\n`); // damage before the end
    refuses(`${ev(1)}\n{"v":1,"seq":2}\n`); // a complete line, just not a valid record
    refuses(`${ev(1).slice(0, 20)}\n${ev(2).slice(0, 20)}\n`); // two damaged lines
    expect(repair('{"v":1,"type":"roll"', parseDiceLine)).toMatchObject({
      ok: true,
      line: 1,
    });
  });
});

// Review m2 r2 R5: a roll line may record whether a secret stat fed into it (additive).
describe("the dice log's secretStat field", () => {
  const roll = (extra: Record<string, unknown>) =>
    JSON.stringify({
      v: 1,
      type: "roll",
      id: "r-1",
      seq: 1,
      ts: "2026-11-18T00:00:00.000Z",
      minute: 0,
      expr: "1d6",
      who: null,
      reason: "x",
      check: null,
      terms: [],
      total: 3,
      ...extra,
    });
  it("reads lines with it, and old lines without it", () => {
    expect(parseDiceLine(roll({ secretStat: true }))).toMatchObject({
      secretStat: true,
    });
    expect(parseDiceLine(roll({}))?.type).toBe("roll");
    expect(
      (parseDiceLine(roll({})) as { secretStat?: boolean }).secretStat,
    ).toBeUndefined();
  });
  it("refuses a line where it is not a boolean", () => {
    expect(parseDiceLine(roll({ secretStat: "yes" }))).toBeNull();
  });
});
