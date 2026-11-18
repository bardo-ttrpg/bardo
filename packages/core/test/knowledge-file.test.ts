import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type Claim,
  MAX_CLAIMS_PER_HOLDER,
  MODES,
  parseKnowledge,
  serializeClaimLine,
  serializeKnowledge,
  validateClaim,
} from "../src/knowledge/knowledge.ts";

const base: Claim = {
  id: "k_1",
  holder: "wren",
  about: { kind: "event", id: "ev-12" },
  mode: "observed",
  aware: true,
  state: "active",
  asserts: "The bell hangs in the mill loft.",
  source: { kind: "event", ref: "ev-12" },
  sourceRevision: 12,
  at: 12,
  time: 480,
  secret: false,
};

describe("knowledge file format", () => {
  it("writes one readable line per claim, defaults left out", () => {
    expect(serializeClaimLine(base)).toBe(
      "- The bell hangs in the mill loft. <!-- k:k_1 observed ev:12 t:480 -->",
    );
    const { asserts: _a, ...noWords } = base;
    expect(
      serializeClaimLine({
        ...noWords,
        about: { kind: "place", id: "old-mill" },
      }),
    ).toBe(
      "- Knows the place old-mill. <!-- k:k_1 observed ev:12 t:480 about:place:old-mill auto -->",
    );
    expect(
      serializeClaimLine({
        ...base,
        mode: "told",
        about: { kind: "name", id: "ide" },
        source: { kind: "character", ref: "hollis" },
        sourceRevision: 3,
        state: "distrusted",
        secret: true,
      }),
    ).toBe(
      "- The bell hangs in the mill loft. <!-- k:k_1 told ev:12 t:480 about:name:ide src:character:hollis rev:3 distrusted secret -->",
    );
    const file = serializeKnowledge("wren", [base]);
    expect(file).toBe(
      "# What wren knows\n<!-- bardo:knowledge v1 holder:wren -->\n\n- The bell hangs in the mill loft. <!-- k:k_1 observed ev:12 t:480 -->\n",
    );
    expect(parseKnowledge(file)).toEqual({
      ok: true,
      holder: "wren",
      claims: [base],
    });
  });
  it("accepts a hand edit of a sentence and refuses broken lines", () => {
    const file = serializeKnowledge("wren", [base]).replace(
      "mill loft",
      "bell tower",
    );
    const p = parseKnowledge(file);
    expect(p.ok && p.claims[0]?.asserts).toBe(
      "The bell hangs in the bell tower.",
    );
    const bad = (line: string) =>
      parseKnowledge(`<!-- bardo:knowledge v1 holder:wren -->\n${line}\n`);
    expect(bad("- text <!-- k:a observed -->")).toEqual({
      ok: false,
      issues: ["BAD_CLAIM"],
    });
    expect(bad("- text <!-- k:a guessed ev:1 -->")).toEqual({
      ok: false,
      issues: ["BAD_CLAIM"],
    });
    expect(bad("- text <!-- k:a observed ev:1 t:1 t:2 -->")).toEqual({
      ok: false,
      issues: ["BAD_CLAIM"],
    });
    expect(
      bad("- text <!-- k:a observed ev:1 forgotten distrusted -->"),
    ).toEqual({
      ok: false,
      issues: ["BAD_CLAIM"],
    });
    expect(bad("- text <!-- k:a observed ev:1 unaware -->")).toEqual({
      ok: false,
      issues: ["BAD_CLAIM"],
    });
    expect(bad("loose prose")).toEqual({ ok: false, issues: ["UNKNOWN_LINE"] });
    expect(parseKnowledge("- a <!-- k:a observed ev:1 -->")).toEqual({
      ok: false,
      issues: ["BAD_HEADER", "UNKNOWN_LINE"],
    });
    const twice = serializeKnowledge("wren", [base, { ...base }]);
    expect(parseKnowledge(twice)).toEqual({
      ok: false,
      issues: ["DUPLICATE_ID"],
    });
    const many = serializeKnowledge(
      "wren",
      Array.from({ length: MAX_CLAIMS_PER_HOLDER + 1 }, (_, i) => ({
        ...base,
        id: `k${i}`,
        asserts: "x",
      })),
    );
    expect(parseKnowledge(many)).toEqual({
      ok: false,
      issues: ["TOO_MANY_CLAIMS"],
    });
    expect(parseKnowledge("x".repeat(48 * 1024 + 1))).toEqual({
      ok: false,
      issues: ["TOO_LARGE"],
    });
  });
  it("round-trips any valid claims (property)", () => {
    const name = fc.stringMatching(/^[A-Za-z0-9_.-]{1,12}$/);
    const sentence = fc
      .string({ minLength: 1, maxLength: 80 })
      .map((s) => s.trim())
      .filter(
        (s) =>
          s.length > 0 &&
          // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are the point
          !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]|<!--|-->/.test(s),
      );
    const claim = fc
      .record({
        id: name,
        about: fc.oneof(
          fc.record({
            kind: fc.constantFrom("place", "link", "event", "name"),
            id: name,
          }),
          fc
            .tuple(name, name)
            .map(([a, b]) => ({ kind: "fact" as const, id: `${a}#${b}` })),
        ),
        mode: fc.constantFrom(...MODES),
        aware: fc.boolean(),
        state: fc.constantFrom("active", "distrusted", "forgotten"),
        asserts: fc.option(sentence, { nil: undefined }),
        source: fc.record({
          kind: fc.constantFrom("event", "character", "file", "observation"),
          ref: name,
        }),
        sourceRevision: fc.nat({ max: 10_000 }),
        at: fc.nat({ max: 10_000 }),
        time: fc.option(fc.nat({ max: 1_000_000 }), { nil: undefined }),
        secret: fc.boolean(),
      })
      .map((r) => {
        const { asserts, time, ...rest } = r;
        const c: Claim = {
          ...rest,
          holder: "wren",
          ...(r.aware && asserts !== undefined ? { asserts } : {}),
          ...(time !== undefined ? { time } : {}),
        } as Claim;
        return c;
      })
      .filter((c) => validateClaim(c).length === 0);
    fc.assert(
      fc.property(
        fc.uniqueArray(claim, { selector: (c) => c.id, maxLength: 25 }),
        (claims) => {
          const text = serializeKnowledge("wren", claims);
          const parsed = parseKnowledge(text);
          expect(parsed.ok).toBe(true);
          if (!parsed.ok) return;
          const sorted = [...claims].sort(
            (a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
          );
          expect(parsed.claims).toEqual(sorted);
          expect(serializeKnowledge("wren", parsed.claims)).toBe(text);
        },
      ),
      { numRuns: 500 },
    );
  });
});
