import fc from "fast-check";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  parseAssignments,
  parseCounterAssignments,
  parseExits,
} from "../src/commands/add.ts";
import {
  contentOf,
  type FileRemoval,
  type FileWrite,
  isRemoval,
} from "../src/commands/plan.ts";
import { decideUndo } from "../src/commands/undo.ts";
import { isRefusal, refuse } from "../src/errors.ts";
import { sha256Hex } from "../src/hash.ts";
import type { EventLine } from "../src/log/events.ts";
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
  // An account number, an ID or a year count typed past 2^53 was stored as a nearby number, not
  // as typed: it stays text, as parseCounterAssignments refuses it.
  it("keeps a whole number exactly, or as the text typed when a number cannot hold it (property)", () => {
    fc.assert(
      fc.property(fc.bigInt({ min: -(10n ** 30n), max: 10n ** 30n }), (n) => {
        const raw = String(n);
        const value = (
          parseAssignments([`a=${raw}`], "fact") as {
            a: unknown;
          }
        ).a;
        if (typeof value === "number") expect(BigInt(value)).toBe(n);
        else expect(value).toBe(raw);
      }),
    );
    expect(parseAssignments(["a=12345678901234567890"], "fact")).toEqual({
      a: "12345678901234567890",
    });
    expect(parseAssignments(["a=9007199254740991"], "fact")).toEqual({
      a: 9007199254740991,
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

describe("FileWrite", () => {
  const set: FileWrite = { path: "a.md", content: "text" };
  const gone: FileWrite = { path: "b.md", remove: true };

  it("is a write or a removal, and a removal holds no text", () => {
    expect(isRemoval(set)).toBe(false);
    expect(isRemoval(gone)).toBe(true);
    expect(contentOf(set)).toBe("text");
    expect(contentOf(gone)).toBeNull();
    expect(contentOf({ path: "c.md", content: "" })).toBe("");
    if (isRemoval(gone)) expectTypeOf(gone).toEqualTypeOf<FileRemoval>();
    if (!isRemoval(set)) expectTypeOf(set.content).toEqualTypeOf<string>();
    // @ts-expect-error a removal has no content to read
    expectTypeOf<FileRemoval["content"]>();
  });

  it("a write that carries remove: false is still a write", () => {
    const flag = { remove: false };
    const odd: FileWrite = { ...set, ...flag };
    expect(isRemoval(odd)).toBe(false);
    expect(contentOf(odd)).toBe("text");
    expect(isRemoval({ ...gone, ...{ remove: true } })).toBe(true);
  });

  it("undo deletes a file the undone event created and restores one it changed", () => {
    const created = sha256Hex("n");
    const changed = sha256Hex("now\n");
    const blob = {
      v: 1 as const,
      seq: 5,
      files: [
        { path: "new.md", before: null, after: created },
        { path: "old.md", before: "was\n", after: changed },
      ],
    };
    const event: EventLine = {
      v: 1,
      seq: 5,
      id: "ev-5",
      ts: "2026-11-20T10:00:00.000Z",
      minute: 0,
      command: "add",
      summary: "s",
      data: {},
      files: [
        { path: "new.md", before: null, after: created },
        { path: "old.md", before: sha256Hex("was\n"), after: changed },
      ],
      rolls: [],
      undoes: null,
      undoable: true,
    };
    const p = decideUndo(
      {
        events: [event],
        blob: () => blob,
        currentHash: (path) => (path === "new.md" ? created : changed),
        shows: () => true,
      },
      {
        seq: 6,
        ts: "2026-11-20T10:01:00.000Z",
        today: "2026-11-20",
        minute: 0,
      },
    );
    if (isRefusal(p)) throw new Error(`${p.code}: ${p.message}`);
    expect(p.changes).toEqual([
      { path: "new.md", remove: true },
      { path: "old.md", content: "was\n" },
    ]);
  });
});
