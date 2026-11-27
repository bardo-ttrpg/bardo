// The CLI hashes files with node:crypto; every hash must be the one core's sha256Hex makes.
import { sha256Hex as coreHash } from "@bardo/core";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "../src/hash.ts";

describe("the CLI's sha256Hex", () => {
  it("is core's, for any text, lone surrogates included (property)", () => {
    fc.assert(
      fc.property(fc.string({ unit: "binary", maxLength: 300 }), (text) => {
        expect(sha256Hex(text)).toBe(coreHash(text));
      }),
      { numRuns: 500 },
    );
    expect(sha256Hex("\ud800")).toBe(coreHash("\ud800"));
  });
});
