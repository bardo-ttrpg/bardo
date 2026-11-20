// Review m5-format #8: bardo.json kept any extension data, however deeply nested, and the
// serializer then overflowed the stack. A config is refused past MAX_CONFIG_DEPTH levels, and any
// config parseConfig accepts serializes.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  MAX_CONFIG_DEPTH,
  parseConfig,
  serializeConfig,
} from "../src/campaign/config.ts";

/** `levels` nested containers, innermost first: [[[...]]] or {"a":{"a":...}}. */
const nested = (levels: number, kind: "array" | "object") =>
  kind === "array"
    ? `${"[".repeat(levels)}${"]".repeat(levels)}`
    : `${'{"a":'.repeat(levels)}1${"}".repeat(levels)}`;

const withExtension = (levels: number, kind: "array" | "object") =>
  `{"bardo":1,"name":"c","extension":${nested(levels, kind)}}`;

describe("configuration nesting", () => {
  it("accepts data up to the cap", () => {
    for (const kind of ["array", "object"] as const) {
      // the extension sits one level below the config object itself
      const r = parseConfig(withExtension(MAX_CONFIG_DEPTH - 1, kind));
      expect(r.ok, kind).toBe(true);
      if (r.ok) expect(() => serializeConfig(r.config)).not.toThrow();
    }
  });
  it("refuses data past the cap, with a message that says so", () => {
    for (const kind of ["array", "object"] as const) {
      const r = parseConfig(withExtension(MAX_CONFIG_DEPTH, kind));
      expect(r, kind).toEqual({
        ok: false,
        message: expect.stringContaining(`${MAX_CONFIG_DEPTH} levels`),
      });
    }
  });
  it("the reviewer's reproduction: 15,000 nested arrays", () => {
    const r = parseConfig(withExtension(15_000, "array"));
    expect(r.ok).toBe(false);
  });
  it("a nesting too deep for the JSON parser is refused, not thrown", () => {
    const text = withExtension(1_000_000, "array");
    expect(() => parseConfig(text)).not.toThrow();
    expect(parseConfig(text).ok).toBe(false);
  });
  it("counts nesting inside known fields' siblings and in the world block", () => {
    const deep = nested(MAX_CONFIG_DEPTH, "array");
    expect(
      parseConfig(`{"bardo":1,"name":"c","world":{"extra":${deep}}}`).ok,
    ).toBe(false);
    expect(
      parseConfig(`{"bardo":1,"name":"c","style":{"tone":null,"more":${deep}}}`)
        .ok,
    ).toBe(false);
  });
  it("any config that parses serializes (property)", () => {
    const json: fc.Arbitrary<unknown> = fc.letrec((tie) => ({
      leaf: fc.oneof(
        fc.constant(null),
        fc.boolean(),
        fc.string({ maxLength: 4 }),
      ),
      node: fc.oneof(
        { depthSize: "small" },
        tie("leaf"),
        fc.array(tie("node"), { maxLength: 3 }),
        fc.dictionary(fc.string({ maxLength: 3 }), tie("node"), {
          maxLength: 3,
        }),
      ),
    })).node;
    fc.assert(
      fc.property(json, fc.nat(60), (value, extraDepth) => {
        let wrapped: unknown = value;
        for (let i = 0; i < extraDepth; i++) wrapped = [wrapped];
        const r = parseConfig(
          JSON.stringify({ bardo: 1, name: "c", extension: wrapped }),
        );
        if (r.ok) expect(() => serializeConfig(r.config)).not.toThrow();
      }),
      { numRuns: 500 },
    );
  });
});
