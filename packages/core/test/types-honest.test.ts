import { describe, expect, expectTypeOf, it } from "vitest";
import {
  type FactId,
  isFactId,
  parseKnowledge,
  type Ref,
} from "../src/knowledge/knowledge.ts";

describe("Ref", () => {
  it("a fact is named by entity#key; the other kinds take any id", () => {
    expectTypeOf<
      Extract<Ref, { kind: "fact" }>["id"]
    >().toEqualTypeOf<FactId>();
    expectTypeOf<
      Extract<Ref, { kind: "place" }>["id"]
    >().toEqualTypeOf<string>();
    // @ts-expect-error a fact id without a key is not a fact id
    const _bad: Ref = { kind: "fact", id: "rook" };
    expect(_bad.id).toBe("rook");
    expect(isFactId("rook#mood")).toBe(true);
    expect(isFactId("rook")).toBe(false);
  });
});

describe("parseKnowledge claim tokens", () => {
  const file = (tokens: string) =>
    [
      "# What pia knows",
      "<!-- bardo:knowledge v1 holder:pia -->",
      "",
      `- The bridge is out. <!-- ${tokens} -->`,
      "",
    ].join("\n");

  it("reads a good line", () => {
    const r = parseKnowledge(
      file("k:c1 observed ev:3 about:place:bridge src:event:ev-3"),
    );
    expect(r.ok).toBe(true);
  });

  it.each([
    ["an unknown mode", "k:c1 guessed ev:3"],
    ["an unknown ref kind", "k:c1 observed ev:3 about:planet:bridge"],
    ["a fact ref without a key", "k:c1 observed ev:3 about:fact:rook"],
    ["an unknown source kind", "k:c1 observed ev:3 src:dream:ev-3"],
  ])("refuses %s as a bad claim", (_why, tokens) => {
    const r = parseKnowledge(file(tokens));
    expect(r).toEqual({ ok: false, issues: ["BAD_CLAIM"] });
  });
});
