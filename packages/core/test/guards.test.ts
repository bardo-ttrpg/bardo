import fc from "fast-check";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  elementAt,
  hasLength,
  isMember,
  isRecord,
  isStringArray,
  swap,
} from "../src/guards.ts";
import { isSha256, type Sha256, sha256Hex } from "../src/hash.ts";

describe("elementAt", () => {
  it("returns the element and a plain value type", () => {
    const xs: readonly string[] = ["a", "b"];
    expect(elementAt(xs, 1)).toBe("b");
    expectTypeOf(elementAt(xs, 0)).toEqualTypeOf<string>();
  });

  it("throws on an index outside the array rather than passing undefined on", () => {
    expect(() => elementAt([], 0)).toThrow(RangeError);
    expect(() => elementAt(["a"], 1)).toThrow(RangeError);
    expect(() => elementAt(["a"], -1)).toThrow(RangeError);
    expect(() => elementAt(["a"], 0.5)).toThrow(RangeError);
  });

  it("returns undefined-valued elements that are really there", () => {
    expect(elementAt([undefined, 1], 0)).toBeUndefined();
  });

  it("agrees with indexing for every in-range index", () => {
    fc.assert(
      fc.property(fc.array(fc.string(), { minLength: 1 }), (xs) => {
        for (const [i, x] of xs.entries()) expect(elementAt(xs, i)).toBe(x);
      }),
    );
  });
});

describe("hasLength and swap", () => {
  it("hasLength narrows to a tuple of that many strings", () => {
    const f: string[] = ["a", "b", "c"];
    if (hasLength(f, 3))
      expectTypeOf(f).toEqualTypeOf<[string, string, string]>();
    expect(hasLength(f, 3)).toBe(true);
    expect(hasLength(f, 2)).toBe(false);
    expect(hasLength([], 0)).toBe(true);
  });

  it("swap exchanges two slots and refuses one outside the array", () => {
    const xs = [1, 2, 3];
    swap(xs, 0, 2);
    expect(xs).toEqual([3, 2, 1]);
    expect(() => swap(xs, 0, 3)).toThrow(RangeError);
    expect(xs).toEqual([3, 2, 1]);
  });
});

describe("isRecord", () => {
  it("accepts plain objects and nothing else", () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord({ a: 1 })).toBe(true);
    for (const x of [null, undefined, [], [1], "s", 1, true, () => 1])
      expect(isRecord(x)).toBe(false);
  });
});

describe("isMember and isStringArray", () => {
  const kinds = ["npc", "place"] as const;

  it("isMember narrows to the union only for a listed value", () => {
    const x: unknown = "npc";
    if (isMember(kinds, x)) expectTypeOf(x).toEqualTypeOf<"npc" | "place">();
    expect(isMember(kinds, "npc")).toBe(true);
    for (const bad of ["Npc", "", "thing", 1, null, undefined, ["npc"]])
      expect(isMember(kinds, bad)).toBe(false);
  });

  it("isStringArray accepts only arrays of strings", () => {
    expect(isStringArray([])).toBe(true);
    expect(isStringArray(["a"])).toBe(true);
    for (const bad of [[1], ["a", 2], "a", null, { 0: "a" }, [undefined]])
      expect(isStringArray(bad)).toBe(false);
  });
});

describe("Sha256", () => {
  it("is what sha256Hex returns, and isSha256 verifies the claim", () => {
    const h = sha256Hex("x");
    expectTypeOf(h).toEqualTypeOf<Sha256>();
    expect(isSha256(h)).toBe(true);
    for (const bad of [
      "",
      "abc",
      h.toUpperCase(),
      `${h}0`,
      h.slice(1),
      1,
      null,
      undefined,
      {},
    ])
      expect(isSha256(bad)).toBe(false);
  });

  it("a plain string is not a Sha256 until it is verified", () => {
    // @ts-expect-error a string must not stand in for a hash
    const _bad: Sha256 = "not verified";
    expect(_bad).toBe("not verified");
  });
});
