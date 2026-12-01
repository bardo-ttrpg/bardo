import { stripControl } from "@bardo/core";
import { describe, expect, expectTypeOf, it } from "vitest";
import { DATA_CLOSE, DATA_OPEN, emission } from "../src/boundary.ts";
import { BardoError, bardoError, ReportedError } from "../src/errors.ts";
import { erased, type Printable, type Success } from "../src/output.ts";
import { readSeams } from "../src/seams.ts";

describe("Success", () => {
  const base = { command: "x", revision: 1, data: null, warnings: [] };

  it("is text or a renderer, never both", () => {
    const text: Success = { ...base, text: "t" };
    const render: Success = { ...base, render: () => "r" };
    // @ts-expect-error a result with neither text nor a renderer has nothing to show
    const neither: Success = { ...base };
    // @ts-expect-error text and a renderer together would leave two texts
    const both: Success = { ...base, text: "t", render: () => "r" };
    expect([text, render, neither, both]).toHaveLength(4);
  });

  it("a text success is printable as it stands, a renderer is not", () => {
    const text: Success = { ...base, text: "t" };
    if (text.render === undefined)
      expectTypeOf(text).toMatchTypeOf<Printable>();
    expectTypeOf<Success>().not.toMatchTypeOf<Printable>();
  });

  it("erased hands the renderer the data it was made with, typed", () => {
    const shown = erased({ n: 2 }, (d) => `n=${d.n}`);
    expect(shown.data).toEqual({ n: 2 });
    expect(shown.render({ n: 5 })).toBe("n=5");
    expectTypeOf(shown.data).toEqualTypeOf<unknown>();
  });
});

describe("ReportedError", () => {
  it("only a reported error carries a report", () => {
    const plain = bardoError("USAGE", "m");
    const reported = new ReportedError(
      { code: "PENDING_RECOVERY", message: "m", hint: null },
      { command: "check", data: { a: 1 }, text: "t" },
    );
    expect(plain instanceof ReportedError).toBe(false);
    expect(reported instanceof BardoError).toBe(true);
    expect(reported._tag).toBe("BardoError");
    expect(reported.report).toEqual({
      command: "check",
      data: { a: 1 },
      text: "t",
    });
    expectTypeOf<BardoError>().not.toHaveProperty("report");
    expectTypeOf<ReportedError>().toHaveProperty("report");
  });
});

describe("the data marks", () => {
  it("are control characters, so sanitised data never holds them", () => {
    expect(stripControl(DATA_OPEN)).toBe("");
    expect(stripControl(DATA_CLOSE)).toBe("");
    expect(stripControl(`a${DATA_OPEN}b${DATA_CLOSE}c`)).toBe("abc");
    expect(DATA_OPEN).not.toBe(DATA_CLOSE);
  });
});

describe("test seams", () => {
  it("are empty unless BARDO_TESTING=1", () => {
    expect(
      readSeams({ BARDO_TEST_FAULT: "state", BARDO_LOCK_WAIT_MS: "5" }),
    ).toEqual({});
    expect(
      readSeams({
        BARDO_TESTING: "0",
        BARDO_TEST_FAULT: "state",
        BARDO_LOCK_WAIT_MS: "5",
      }),
    ).toEqual({});
  });
  it("read the index settle time, zero included, only with BARDO_TESTING=1", () => {
    expect(
      readSeams({ BARDO_TESTING: "1", BARDO_INDEX_SETTLE_MS: "0" }),
    ).toEqual({ settleMs: 0 });
    expect(
      readSeams({ BARDO_TESTING: "1", BARDO_INDEX_SETTLE_MS: "30" }),
    ).toEqual({ settleMs: 30 });
    for (const v of ["", "-1", "soon", "1.5"])
      expect(
        readSeams({ BARDO_TESTING: "1", BARDO_INDEX_SETTLE_MS: v }),
      ).toEqual({});
    expect(readSeams({ BARDO_INDEX_SETTLE_MS: "0" })).toEqual({});
  });
  it("read the fault and a positive lock wait", () => {
    expect(
      readSeams({
        BARDO_TESTING: "1",
        BARDO_TEST_FAULT: "render",
        BARDO_LOCK_WAIT_MS: "25",
      }),
    ).toEqual({ fault: "render", lockWaitMs: 25 });
    expect(readSeams({ BARDO_TESTING: "1" })).toEqual({});
  });
  it("ignore an empty fault and a wait that is not a positive number", () => {
    for (const wait of ["", "0", "-3", "soon", "Infinity"])
      expect(
        readSeams({
          BARDO_TESTING: "1",
          BARDO_TEST_FAULT: "",
          BARDO_LOCK_WAIT_MS: wait,
        }),
        wait,
      ).toEqual({});
  });
});

describe("emission", () => {
  it("a GM command is never lensed, and a command with no store has nothing to lens", () => {
    emission.begin({ gm: true });
    expect(emission.settle().lensing).toEqual({ kind: "none" });
    emission.begin({});
    expect(emission.settle().lensing).toEqual({ kind: "none" });
  });

  it("keeps notices and the committed event for one settle, and begin clears them", () => {
    emission.begin({});
    emission.notice({ code: "A", message: "a" });
    emission.committed({ seq: 3, command: "record" });
    const s = emission.settle();
    expect(s.notices).toEqual([{ code: "A", message: "a" }]);
    expect(s.recorded).toEqual({ seq: 3, command: "record" });
    expect(emission.settle().notices).toEqual([]);
    emission.begin({});
    expect(emission.settle().recorded).toBeNull();
  });
});
