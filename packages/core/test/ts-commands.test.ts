import { describe, expect, expectTypeOf, it } from "vitest";
import {
  parseAssignments,
  parseCounterAssignments,
  parseExits,
} from "../src/commands/add.ts";
import { isRefusal, refuse } from "../src/errors.ts";
import { planRoute, type Route } from "../src/travel/route.ts";

const message = (r: unknown) => (isRefusal(r) ? `${r.code}: ${r.message}` : r);

describe("parseCounterAssignments", () => {
  it("takes whole numbers only, with the same refusal as before", () => {
    expect(
      parseCounterAssignments(["hp=10", "gold=-3", "x=0"], "counter"),
    ).toEqual({
      hp: 10,
      gold: -3,
      x: 0,
    });
    for (const bad of [
      "hp=1.5",
      "hp=true",
      "hp=ten",
      "hp=1e3",
      "hp=",
      "hp=99999999999999999999",
    ])
      expect(message(parseCounterAssignments([bad], "counter")), bad).toBe(
        "USAGE: counter “hp” must be a whole number.",
      );
    expect(message(parseCounterAssignments(["hp=1", "hp=2"], "counter"))).toBe(
      "USAGE: counter “hp” is given twice.",
    );
    expect(isRefusal(parseCounterAssignments(["hp"], "counter"))).toBe(true);
  });

  it("types its values as numbers", () => {
    const r = parseCounterAssignments(["hp=1"], "counter");
    if (!isRefusal(r)) expectTypeOf(r).toEqualTypeOf<Record<string, number>>();
  });
});

describe("parseAssignments", () => {
  it("types numbers, true and false, and keeps anything else as text", () => {
    expect(
      parseAssignments(
        ["a=2", "b=true", "c=false", "d=hello", "e=1.5"],
        "fact",
      ),
    ).toEqual({
      a: 2,
      b: true,
      c: false,
      d: "hello",
      e: 1.5,
    });
  });
  it("refuses a value that is not one short line", () => {
    expect(message(parseAssignments([`a=${"x".repeat(501)}`], "fact"))).toMatch(
      /^BAD_TEXT: /,
    );
  });
});

describe("parseExits", () => {
  it("reads place-id and place-id:minutes, and names what is wrong", () => {
    expect(parseExits(["inn", "road:30"])).toEqual([
      { to: "inn", minutes: null },
      { to: "road", minutes: 30 },
    ]);
    for (const bad of ["Inn", "", "a:b", "a:1234567"])
      expect(isRefusal(parseExits([bad])), bad).toBe(true);
    expect(message(parseExits(["a:100001"]))).toBe(
      "USAGE: A leg takes at most 100,000 minutes.",
    );
    expect(message(parseExits(["a", "a:3"]))).toBe(
      "USAGE: The exit “a” is given twice.",
    );
  });
});

describe("isRefusal", () => {
  it("is true for a refusal and false for everything else", () => {
    expect(isRefusal(refuse("USAGE"))).toBe(true);
    for (const x of [
      null,
      undefined,
      1,
      "Refusal",
      [],
      {},
      { _tag: "Other" },
      true,
    ])
      expect(isRefusal(x)).toBe(false);
  });
});

describe("planRoute legs", () => {
  it("a found route has a time on every leg, in the type as well", () => {
    const graph = new Map([
      ["a", [{ to: "b", minutes: 5 }]],
      ["b", [{ to: "c", minutes: 7 }]],
    ]);
    const r = planRoute({ from: "a", to: "c", graph });
    expect(r).toEqual({
      ok: true,
      legs: [
        { from: "a", to: "b", minutes: 5 },
        { from: "b", to: "c", minutes: 7 },
      ],
      minutes: 12,
    });
    if (r.ok)
      expectTypeOf(r.legs[0]?.minutes).toEqualTypeOf<number | undefined>();
    expectTypeOf<
      Extract<Route, { ok: true }>["legs"][number]["minutes"]
    >().toEqualTypeOf<number>();
  });
  it("a leg without minutes is named, not guessed", () => {
    const graph = new Map([["a", [{ to: "b", minutes: null }]]]);
    expect(planRoute({ from: "a", to: "b", graph })).toEqual({
      ok: false,
      code: "LEG_TIME_UNKNOWN",
      leg: { from: "a", to: "b", minutes: null },
    });
  });
});
