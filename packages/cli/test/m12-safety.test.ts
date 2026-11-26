// M12 part 1: the limits as a list, the safety stop, and check's line net.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  answerAsLine,
  lineWarnings,
  parseLimits,
  serializeLimits,
  validLimitText,
} from "@bardo/core";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import {
  bardoIn,
  cleanup,
  copyExample,
  copyShippedExample,
  tempDir,
} from "./helpers.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
const example = () => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  return dir;
};
const fresh = async () => {
  const dir = tempDir();
  made.push(dir);
  expect((await bardoIn(dir, "init", "--name", "Safe")).code).toBe(0);
  return dir;
};

describe("limits are a list", () => {
  it("a new campaign starts with an empty list; add and remove are logged, undoable and allowed in setup", async () => {
    const dir = await fresh();
    expect(readFileSync(join(dir, "story/limits.md"), "utf8")).toBe(
      serializeLimits([]),
    );
    const none = await bardoIn(dir, "limits", "--json");
    expect(none.json?.data).toEqual({
      limitList: [],
      limitsFromAnswer: false,
    });
    expect(
      (await bardoIn(dir, "limits", "add", "line", "harm to children")).code,
    ).toBe(0);
    const veil = await bardoIn(dir, "limits", "add", "veil", "torture");
    expect(veil.stdout).toContain("Limit added: veil 2: torture");
    const list = await bardoIn(dir, "limits");
    expect(list.stdout).toContain("line 1: harm to children");
    expect(list.stdout).toContain("veil 2: torture");
    expect((await bardoIn(dir, "limits", "remove", "1")).code).toBe(0);
    expect((await bardoIn(dir, "limits")).stdout).not.toContain("children");
    expect((await bardoIn(dir, "undo")).code).toBe(0);
    expect((await bardoIn(dir, "limits")).stdout).toContain(
      "line 1: harm to children",
    );
    const gone = await bardoIn(dir, "limits", "remove", "9", "--json");
    expect(gone.stdout).toContain("UNKNOWN_LIMIT");
    // every view reads the change: the limits are the table's
    const h = await bardoIn(dir, "history");
    expect(h.stdout).toContain("Limit added: veil 2: torture");
  });

  it("limits head the brief, the scene and the session-zero summary", async () => {
    const dir = await fresh();
    await bardoIn(dir, "limits", "add", "line", "spiders");
    await bardoIn(dir, "limits", "add", "veil", "torture");
    for (const view of [["setup"], ["brief"], ["scene"]]) {
      const out = (await bardoIn(dir, ...view)).stdout;
      expect(out, view.join(" ")).toContain("line 1: spiders; veil 2: torture");
    }
    const brief = (await bardoIn(dir, "brief")).stdout;
    expect(brief.indexOf("line 1: spiders")).toBeLessThan(brief.indexOf("Now"));
  });

  it("an older campaign reads its session-zero answer as one line, check suggests splitting it, and the first add keeps it", async () => {
    const dir = example();
    const zero = await fresh();
    // a campaign made before limits were a list: no limits file, its limits question answered
    await bardoIn(
      zero,
      "setup",
      "answer",
      "limits",
      "No spiders, and torture off-screen",
    );
    writeFileSync(join(zero, "story/limits.md"), "");
    const { rmSync } = await import("node:fs");
    rmSync(join(zero, "story/limits.md"));
    const list = await bardoIn(zero, "limits", "--json");
    expect(list.json?.data).toEqual({
      limitList: [
        { id: 1, kind: "line", text: "No spiders, and torture off-screen" },
      ],
      limitsFromAnswer: true,
    });
    expect((await bardoIn(zero, "check")).stdout).toContain("LIMITS_ONE_LINE");
    expect((await bardoIn(zero, "brief")).stdout).toContain(
      "line 1: No spiders, and torture off-screen",
    );
    const add = await bardoIn(zero, "limits", "add", "line", "spiders");
    expect(add.stdout).toContain("kept as limit 1");
    const after = parseLimits(
      readFileSync(join(zero, "story/limits.md"), "utf8"),
    );
    expect(after.ok && after.limits.map((l) => l.text)).toEqual([
      "No spiders, and torture off-screen",
      "spiders",
    ]);
    expect((await bardoIn(zero, "check")).stdout).not.toContain(
      "LIMITS_ONE_LINE",
    );
    // the example (format 2, no session-zero file): no limits, nothing breaks
    expect((await bardoIn(dir, "limits", "--json")).json?.data).toEqual({
      limitList: [],
      limitsFromAnswer: false,
    });
    expect((await bardoIn(dir, "limits", "add", "veil", "gore")).code).toBe(0);
    expect(existsSync(join(dir, "story/limits.md"))).toBe(true);
  });

  it("a format-1 campaign (the shipped example) upgrades and takes a limit", async () => {
    const dir = copyShippedExample();
    made.push(join(dir, ".."));
    const r = await bardoIn(dir, "limits", "add", "line", "rats");
    expect(r.code, r.stdout).toBe(0);
    expect((await bardoIn(dir, "scene")).stdout).toContain("line 1: rats");
  });

  it("setup answer limits still works after setup done, and while paused: a safety edit is always possible", async () => {
    const dir = example();
    await bardoIn(dir, "pause");
    const r = await bardoIn(dir, "setup", "answer", "limits", "No rats");
    expect(r.code, r.stdout).toBe(0);
  });

  it("the file reads back, and a broken one is named", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            kind: fc.constantFrom("line" as const, "veil" as const),
            text: fc
              .string({ minLength: 1, maxLength: 60 })
              .map((s) => s.replace(/\s+/g, " ").trim())
              .filter(validLimitText),
          }),
          { maxLength: 20 },
        ),
        (items) => {
          const limits = items.map((l, i) => ({ id: i + 1, ...l }));
          const p = parseLimits(serializeLimits(limits));
          expect(p.ok && p.limits).toEqual(limits);
        },
      ),
    );
    expect(parseLimits("# Limits\n- line 1: x\n")).toEqual({
      ok: false,
      issues: ["BAD_HEADER"],
    });
    expect(answerAsLine(null)).toBeNull();
  });
});

describe("the safety stop", () => {
  it("pause stops every change but undo, the limits and resume; its reason is the GM's", async () => {
    const dir = example();
    expect((await bardoIn(dir, "counter", "wren", "hp", "-1")).code).toBe(0);
    const p = await bardoIn(dir, "pause", "--reason", "Tamsin's player froze");
    expect(p.stdout).toContain("Stop the scene now");
    expect(p.stdout).toContain("Check in with the players");
    expect(p.stdout).not.toContain("froze");
    const refused = await bardoIn(dir, "counter", "wren", "hp", "-1", "--json");
    expect(refused.json?.ok).toBe(false);
    expect(refused.stdout).toContain("PAUSED");
    for (const args of [
      ["move", "wren", "--to", "square"],
      ["record", "x", "--who", "wren"],
      ["time", "advance", "1h"],
      ["roll", "1d6"],
    ]) {
      const r = await bardoIn(dir, ...args, "--json");
      expect(r.stdout, args.join(" ")).toContain("PAUSED");
    }
    // read-only views run
    for (const args of [["scene"], ["brief"], ["history"], ["check"]])
      expect((await bardoIn(dir, ...args)).code, args.join(" ")).toBe(0);
    expect((await bardoIn(dir, "scene")).stdout).toContain(
      "The game is paused",
    );
    expect((await bardoIn(dir, "brief")).stdout).toContain(
      "The game is paused",
    );
    // the limits, and undo, which rewinds the game and leaves the pause standing
    expect((await bardoIn(dir, "limits", "add", "veil", "x")).code).toBe(0);
    expect((await bardoIn(dir, "undo")).code).toBe(0);
    const rewind = await bardoIn(dir, "undo");
    expect(rewind.stdout).toContain("hp");
    expect(readFileSync(join(dir, "characters/wren.md"), "utf8")).toContain(
      "hp: 8",
    );
    expect(
      (await bardoIn(dir, "counter", "wren", "hp", "-1", "--json")).stdout,
    ).toContain("PAUSED");
    // pausing again is nothing new
    expect((await bardoIn(dir, "pause")).stdout).toContain("already paused");
    expect((await bardoIn(dir, "resume")).code).toBe(0);
    expect((await bardoIn(dir, "counter", "wren", "hp", "-1")).code).toBe(0);
    expect((await bardoIn(dir, "resume")).stdout).toContain("not paused");
    // the reason is the GM's alone
    for (const view of [
      ["history"],
      ["history", "--as", "wren"],
      ["history", "--json"],
      ["brief"],
    ])
      expect((await bardoIn(dir, ...view)).stdout).not.toContain("froze");
    expect((await bardoIn(dir, "history", "--gm")).stdout).toContain("froze");
  });

  it("pause runs in setup, never asks for a reason, and resume works there", async () => {
    const dir = await fresh();
    expect((await bardoIn(dir, "pause")).code).toBe(0);
    expect((await bardoIn(dir, "resume")).code).toBe(0);
  });
});

describe("check's line net", () => {
  it("warns the GM of a record, a thread, a recap or prose that holds a word of a line, looking through look-alikes and plurals, and never refuses the write", async () => {
    const dir = example();
    await bardoIn(dir, "limits", "add", "line", "spiders");
    await bardoIn(dir, "limits", "add", "veil", "torture");
    const rec = await bardoIn(
      dir,
      "record",
      "A huge spider drops from the beam",
      "--who",
      "wren",
    );
    expect(rec.code).toBe(0);
    await bardoIn(dir, "thread", "add", "Who keeps the sрiders?");
    const gm = (await bardoIn(dir, "check", "--gm")).stdout;
    expect(gm).toContain("LINE_CROSSED");
    expect(gm).toContain("The record of event");
    expect(gm).toContain("Thread th");
    // a veil is not a line: off-screen is allowed
    await bardoIn(
      dir,
      "record",
      "Torture happened off-screen",
      "--who",
      "wren",
    );
    expect(
      (await bardoIn(dir, "check", "--gm")).stdout.match(/LINE_CROSSED/g)
        ?.length,
    ).toBe(2);
    expect((await bardoIn(dir, "check")).stdout).not.toContain("LINE_CROSSED");
  });

  it("reads a line's content words only, and nothing at all without lines", () => {
    const line = { id: 1, kind: "line" as const, text: "harm to the children" };
    expect(
      lineWarnings([line], [{ what: "x", text: "To the inn, then." }]),
    ).toEqual([]);
    expect(
      lineWarnings([line], [{ what: "x", text: "A child cries: children!" }])
        .length,
    ).toBe(1);
    expect(lineWarnings([], [{ what: "x", text: "children" }])).toEqual([]);
  });
});
