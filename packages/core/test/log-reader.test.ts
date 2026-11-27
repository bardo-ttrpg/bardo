// The log reader: a log is parsed once, and a text that extends the last one parsed is parsed
// only from where that one's last whole line ended. Whatever the edits, the result is parseLog's.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type EventLine,
  hasLine,
  type LogRead,
  parseDiceLine,
  parseEventLine,
  parseLog,
  readLog,
} from "../src/log/events.ts";

const ev = (seq: number, path = "npcs/hollis.md") =>
  JSON.stringify({
    v: 1,
    seq,
    id: `ev-${seq}`,
    ts: "2026-11-18T00:00:00.000Z",
    minute: seq,
    command: "record",
    summary: `beat ${seq}`,
    data: { text: "x", nested: { list: [seq] } },
    files: [{ path, before: null, after: "a".repeat(64) }],
    rolls: [],
    undoes: null,
    undoable: true,
  });

type Op =
  | { readonly kind: "append"; readonly seq: number }
  | { readonly kind: "torn"; readonly seq: number; readonly cut: number }
  | { readonly kind: "garbage"; readonly text: string }
  | { readonly kind: "blank"; readonly text: string }
  | { readonly kind: "truncate"; readonly at: number }
  | { readonly kind: "edit"; readonly at: number; readonly text: string }
  | { readonly kind: "same" };

const op: fc.Arbitrary<Op> = fc.oneof(
  {
    weight: 5,
    arbitrary: fc.record({
      kind: fc.constant("append" as const),
      seq: fc.integer({ min: 1, max: 50 }),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant("torn" as const),
      seq: fc.integer({ min: 1, max: 50 }),
      cut: fc.nat(),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant("garbage" as const),
      text: fc.string({ maxLength: 8 }),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant("blank" as const),
      text: fc.constantFrom("\n", " \n", "\r\n", "\t"),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant("truncate" as const),
      at: fc.nat(),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant("edit" as const),
      at: fc.nat(),
      text: fc.constantFrom("\n", "x", "{", "", "}\n{"),
    }),
  },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("same" as const) }) },
);

const apply = (text: string, o: Op): string => {
  switch (o.kind) {
    case "append":
      return `${text}${ev(o.seq)}\n`;
    case "torn": {
      const line = ev(o.seq);
      return text + line.slice(0, o.cut % line.length);
    }
    case "garbage":
      return `${text}${o.text}\n`;
    case "blank":
      return text + o.text;
    case "truncate":
      return text.slice(0, text.length ? o.at % (text.length + 1) : 0);
    case "edit": {
      const at = text.length ? o.at % text.length : 0;
      return text.slice(0, at) + o.text + text.slice(at + 1);
    }
    case "same":
      return text;
  }
};

const plain = <T>(r: { lines: readonly T[]; bad: readonly number[] }) => ({
  lines: r.lines,
  bad: r.bad,
});

const isDeepFrozen = (x: unknown): boolean =>
  typeof x !== "object" ||
  x === null ||
  (Object.isFrozen(x) && Object.values(x).every(isDeepFrozen));

describe("readLog", () => {
  it("equals parseLog of the full text after any appends, torn tails, truncations and edits (property)", () => {
    fc.assert(
      fc.property(
        fc.array(op, { maxLength: 40 }),
        fc.constantFrom("", `${ev(1)}\n`, `${ev(1)}\n${ev(2).slice(0, 9)}`),
        (ops, start) => {
          let text: string = start;
          let prev: LogRead<EventLine> | null = null;
          for (const o of ops) {
            text = apply(text, o);
            const r: LogRead<EventLine> = readLog(prev, text, parseEventLine);
            expect(plain(r)).toEqual(plain(parseLog(text, parseEventLine)));
            expect(r.text).toBe(text);
            prev = r;
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  it("parses only the lines after the last whole line it read", () => {
    let calls = 0;
    const counting = (line: string) => {
      calls++;
      return parseEventLine(line);
    };
    let text = "";
    for (let s = 1; s <= 20; s++) text += `${ev(s)}\n`;
    const first = readLog(null, text, counting);
    expect(calls).toBe(20);
    calls = 0;
    const torn = `${text}${ev(21).slice(0, 30)}`;
    const second = readLog(first, torn, counting);
    expect(calls).toBe(1);
    calls = 0;
    const whole = `${text}${ev(21)}\n${ev(22)}\n`;
    const third = readLog(second, whole, counting);
    expect(calls).toBe(2);
    expect(third.lines.map((e) => (e as { seq: number }).seq)).toEqual(
      Array.from({ length: 22 }, (_, i) => i + 1),
    );
    calls = 0;
    expect(readLog(third, whole, counting)).toBe(third);
    expect(calls).toBe(0);
  });

  it("parses the whole text again when it does not extend the last one", () => {
    let calls = 0;
    const counting = (line: string) => {
      calls++;
      return parseEventLine(line);
    };
    const a = readLog(null, `${ev(1)}\n${ev(2)}\n`, counting);
    calls = 0;
    const b = readLog(a, `${ev(1)}\n${ev(3)}\n`, counting);
    expect(calls).toBe(2);
    expect(b.lines.map((e) => (e as { seq: number }).seq)).toEqual([1, 3]);
    calls = 0;
    const c = readLog<unknown>(b, `${ev(1)}\n${ev(3)}\n`, parseDiceLine);
    expect(calls).toBe(0);
    expect(c.lines).toEqual([]);
    expect(c.bad).toEqual([1, 2]);
  });

  it("gives results no caller can change for the next one", () => {
    const a = readLog(null, `${ev(1)}\n${ev(2)}\n{`, parseEventLine);
    const before = JSON.parse(JSON.stringify(plain(a)));
    expect(isDeepFrozen(a)).toBe(true);
    const b = readLog(a, `${ev(1)}\n${ev(2)}\n${ev(3)}\n`, parseEventLine);
    expect(isDeepFrozen(b)).toBe(true);
    expect(plain(a)).toEqual(before);
    expect(() => {
      (a.lines as unknown[]).push(null);
    }).toThrow(TypeError);
    expect(() => {
      (b.lines[0] as { data: Record<string, unknown> }).data.text = "y";
    }).toThrow(TypeError);
  });
});

describe("hasLine", () => {
  it("finds a line exactly when splitting the text at newlines does (property)", () => {
    const piece = fc.constantFrom("a", "ab", "b", "\n", "");
    fc.assert(
      fc.property(
        fc.array(piece, { maxLength: 12 }).map((xs) => xs.join("")),
        fc
          .array(fc.constantFrom("a", "b"), { maxLength: 3 })
          .map((xs) => xs.join("")),
        (text, line) => {
          expect(hasLine(text, line)).toBe(text.split("\n").includes(line));
        },
      ),
      { numRuns: 1000 },
    );
  });
});
