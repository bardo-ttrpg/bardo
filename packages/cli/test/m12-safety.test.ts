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
import { SLOW } from "./slow.ts";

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
    // a file that does not read still names the limits that do, for the views to show
    expect(parseLimits("# Limits\n- line 1: x\n")).toEqual({
      ok: false,
      issues: ["BAD_HEADER"],
      limits: [{ id: 1, kind: "line", text: "x" }],
      unmarked: true,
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

describe("the limits answer joins the list (review m12 P1-2)", () => {
  it("on a new campaign, setup answer limits heads scene, brief and setup, and the list holds it", async () => {
    const dir = await fresh();
    const r = await bardoIn(
      dir,
      "setup",
      "answer",
      "limits",
      "no spiders, no harm to children",
    );
    expect(r.code, r.stdout).toBe(0);
    expect(r.stdout).toContain("no spiders, no harm to children");
    expect(r.stdout).toContain("holds it whole as line 1");
    for (const view of [["scene"], ["brief"], ["setup"]]) {
      const out = (await bardoIn(dir, ...view)).stdout;
      const at = out.indexOf("line 1: no spiders, no harm to children");
      expect(at, view.join(" ")).toBeGreaterThanOrEqual(0);
      expect(out.slice(0, at), view.join(" ")).not.toMatch(/\n.*\n.*\n.*\n/);
    }
    expect((await bardoIn(dir, "limits", "--json")).json?.data).toEqual({
      limitList: [
        { id: 1, kind: "line", text: "no spiders, no harm to children" },
      ],
      limitsFromAnswer: false,
    });
    // undo takes the answer and its limit back together
    expect((await bardoIn(dir, "undo")).code).toBe(0);
    expect((await bardoIn(dir, "limits", "--json")).json?.data).toEqual({
      limitList: [],
      limitsFromAnswer: false,
    });
  });

  it("an answer joins a list that has limits already, once; a new answer takes the earlier one's line; none takes it out", async () => {
    const dir = await fresh();
    await bardoIn(dir, "limits", "add", "veil", "torture");
    const items = () => {
      const list = parseLimits(
        readFileSync(join(dir, "story/limits.md"), "utf8"),
      );
      return list.ok && list.limits.map((l) => `${l.kind} ${l.id}: ${l.text}`);
    };
    await bardoIn(dir, "setup", "answer", "limits", "no rats");
    expect(items()).toEqual(["veil 1: torture", "line 2: no rats"]);
    await bardoIn(dir, "setup", "answer", "limits", "--you-decide");
    expect(items()).toEqual([
      "veil 1: torture",
      "line 2: The GM keeps to common limits: no sexual content, no harm to children, no cruelty in detail.",
    ]);
    await bardoIn(dir, "setup", "answer", "limits", "torture");
    expect(items()).toEqual(["veil 1: torture"]);
    await bardoIn(dir, "setup", "answer", "limits", "no rats");
    expect(items()).toEqual(["veil 1: torture", "line 2: no rats"]);
    const none = await bardoIn(dir, "setup", "answer", "limits", "None");
    expect(none.stdout).toContain("out of the list (line 2: no rats)");
    expect(items()).toEqual(["veil 1: torture"]);
  });

  it(
    "every answer leaves the list holding it or saying why not (property)",
    async () => {
      const words = fc.constantFrom(
        "spiders",
        "rats",
        "fire",
        "drowning",
        "gore",
      );
      await fc.assert(
        fc.asyncProperty(
          fc.array(
            fc.oneof(
              fc.record({ kind: fc.constant("answer" as const), text: words }),
              fc.record({ kind: fc.constant("add" as const), text: words }),
              fc.constant({ kind: "remove" as const }),
            ),
            { minLength: 1, maxLength: 5 },
          ),
          async (steps) => {
            const dir = await fresh();
            for (const s of steps) {
              if (s.kind === "remove") {
                await bardoIn(dir, "limits", "remove", "1");
                continue;
              }
              const r =
                s.kind === "answer"
                  ? await bardoIn(dir, "setup", "answer", "limits", s.text)
                  : await bardoIn(dir, "limits", "add", "line", s.text);
              expect(r.code, r.stdout + r.stderr).toBe(0);
              if (s.kind === "answer" && !r.stdout.startsWith("Unchanged"))
                expect((await bardoIn(dir, "scene")).stdout).toContain(
                  `: ${s.text}`,
                );
            }
          },
        ),
        { numRuns: 6 },
      );
    },
    120_000 * SLOW,
  );
});

describe("an unreadable limits or players file (review m12 P2-1)", () => {
  it("one bad item: check errors and --accept refuses; scene and brief show what reads and say the file does not; limits add says how to fix it", async () => {
    const dir = example();
    await bardoIn(dir, "limits", "add", "line", "spiders");
    writeFileSync(
      join(dir, "story/limits.md"),
      "# Limits\n<!-- bardo:limits v1 -->\n- line 1: spiders\n- veil three: romance\n",
    );
    const check = await bardoIn(dir, "check", "--json");
    expect(check.code).toBe(2);
    expect(check.stdout).toContain("BAD_FILE");
    expect(check.stdout).toContain(
      "story/limits.md cannot be read (BAD_LIMIT)",
    );
    const accept = await bardoIn(dir, "check", "--accept", "--json");
    expect(accept.stdout).toContain("CHECK_FAILED");
    for (const view of [["scene"], ["brief"], ["setup"]]) {
      const out = (await bardoIn(dir, ...view)).stdout;
      expect(out, view.join(" ")).toContain("line 1: spiders");
      expect(out, view.join(" ")).toContain(
        "story/limits.md cannot be read, so these may not be all the limits",
      );
    }
    const add = await bardoIn(dir, "limits", "add", "line", "gore", "--json");
    expect(add.stdout).toContain("BAD_FILE");
    expect(add.stdout).toContain("- veil <n>: <text>");
    // fixed by hand as it says: the safety edits work again
    writeFileSync(
      join(dir, "story/limits.md"),
      "# Limits\n<!-- bardo:limits v1 -->\n- line 1: spiders\n- veil 2: romance\n",
    );
    expect((await bardoIn(dir, "check", "--accept")).code).toBe(0);
    expect((await bardoIn(dir, "limits", "add", "line", "gore")).code).toBe(0);
    expect((await bardoIn(dir, "scene")).stdout).toContain(
      "line 1: spiders; veil 2: romance; line 3: gore",
    );
  });

  it("notes written over the list Bardo wrote: check errors with how to fix it, every view keeps the answer, and moving them aside brings it back", async () => {
    const dir = await fresh();
    await bardoIn(dir, "setup", "answer", "limits", "no spiders");
    writeFileSync(
      join(dir, "story/limits.md"),
      "# Limits\n\nNotes from our first night: no spiders, romance off-screen.\n",
    );
    const check = await bardoIn(dir, "check");
    expect(check.code).toBe(2);
    expect(check.stdout).toContain("BAD_FILE");
    expect(check.stdout).toContain("notes.md");
    for (const view of [["scene"], ["brief"]]) {
      const out = (await bardoIn(dir, ...view)).stdout;
      expect(out).toContain("story/limits.md cannot be read");
      expect(out).toContain("the session-zero answer: no spiders");
    }
    const add = await bardoIn(
      dir,
      "limits",
      "add",
      "veil",
      "romance",
      "--json",
    );
    expect(add.stdout).toContain("notes.md");
    const { renameSync } = await import("node:fs");
    renameSync(join(dir, "story/limits.md"), join(dir, "notes.md"));
    expect((await bardoIn(dir, "check", "--accept")).code).toBe(0);
    expect((await bardoIn(dir, "scene")).stdout).toContain(
      "line 1: no spiders",
    );
    expect((await bardoIn(dir, "limits", "add", "veil", "romance")).code).toBe(
      0,
    );
  });

  it("a players file that does not read: check errors and --accept does not adopt it", async () => {
    const dir = example();
    await bardoIn(dir, "module", "on", "players");
    await bardoIn(dir, "player", "add", "Mara", "--plays", "wren");
    writeFileSync(
      join(dir, "story/players.md"),
      readFileSync(join(dir, "story/players.md"), "utf8").replace(
        "(plays wren)",
        "(plays)",
      ),
    );
    const check = await bardoIn(dir, "check", "--json");
    expect(check.code).toBe(2);
    expect(check.stdout).toContain("story/players.md cannot be read");
    expect(
      (await bardoIn(dir, "check", "--accept", "--json")).stdout,
    ).toContain("CHECK_FAILED");
  });
});

describe("no word of a limits answer is ever lost (review m12-fixes-1 P1)", () => {
  const LONG =
    "Lines: no spiders or insects of any kind, no harm to children, no torture shown on screen, no sexual violence, no self-harm, no animal cruelty. Veils: romance and sex happen off-screen, heavy drinking off-screen. Also no body horror and no drowning scenes at all.";
  const words = (s: string) => s.match(/[\p{L}\p{N}'-]+/gu) ?? [];

  it("a long answer joins the list whole, in a new campaign and in an older one", async () => {
    expect(LONG.length).toBeGreaterThan(200);
    const dir = await fresh();
    const r = await bardoIn(dir, "setup", "answer", "limits", LONG);
    expect(r.code, r.stdout + r.stderr).toBe(0);
    for (const view of [["scene"], ["brief"], ["setup"], ["limits"]])
      expect((await bardoIn(dir, ...view)).stdout, view.join(" ")).toContain(
        "no drowning scenes at all.",
      );
    // an older campaign, which reads its answer as one line until it is split
    const old = await fresh();
    await bardoIn(old, "setup", "answer", "limits", LONG);
    const { rmSync } = await import("node:fs");
    rmSync(join(old, "story/limits.md"));
    for (const view of [["scene"], ["brief"], ["limits"]])
      expect((await bardoIn(old, ...view)).stdout, view.join(" ")).toContain(
        "no drowning scenes at all.",
      );
  });

  it(
    "every word of any answer setup answer takes shows in limits and scene (property)",
    async () => {
      const word = fc.stringMatching(/^[a-z]{1,12}$/);
      const sep = fc.constantFrom(" ", "; ", ", ", "\n", " and no ", ". ");
      const answer = fc
        .array(fc.tuple(word, sep), {
          minLength: 1,
          maxLength: 300,
          size: "max",
        })
        .map((xs) =>
          xs
            .map(([w, s]) => `${w}${s}`)
            .join("")
            .trim()
            .slice(0, 2000)
            .trim(),
        )
        .filter((a) => a.length > 0);
      await fc.assert(
        fc.asyncProperty(answer, async (a) => {
          const dir = await fresh();
          const r = await bardoIn(dir, "setup", "answer", "limits", a);
          if (r.code !== 0) {
            // refused whole, never recorded in part
            expect(r.stdout + r.stderr).toMatch(/error/);
            return;
          }
          const listed = JSON.stringify(
            (await bardoIn(dir, "limits", "--json")).json?.data,
          );
          const scene = (await bardoIn(dir, "scene")).stdout;
          for (const w of words(a)) {
            if (/^(none|no|nothing)$/i.test(a.trim())) continue;
            expect(listed, w).toContain(w);
            expect(scene, w).toContain(w);
          }
        }),
        { numRuns: 12 },
      );
    },
    120_000 * SLOW,
  );
});

describe("the limits answer, answered again, and an older campaign's own files (review m12-fixes-1 P2, P3-1, P3-2)", () => {
  it("answering again replaces the line the earlier answer put in the list", async () => {
    const dir = await fresh();
    await bardoIn(dir, "limits", "add", "veil", "torture");
    await bardoIn(dir, "setup", "answer", "limits", "no spidrs");
    const r = await bardoIn(dir, "setup", "answer", "limits", "no spiders");
    expect(r.stdout).toContain(
      "whole as line 2, in place of the earlier answer",
    );
    const list = parseLimits(
      readFileSync(join(dir, "story/limits.md"), "utf8"),
    );
    expect(
      list.ok && list.limits.map((l) => `${l.kind} ${l.id}: ${l.text}`),
    ).toEqual(["veil 1: torture", "line 2: no spiders"]);
    expect((await bardoIn(dir, "undo")).code).toBe(0);
    expect((await bardoIn(dir, "limits")).stdout).toContain(
      "line 2: no spidrs",
    );
  });

  for (const [file, body, module] of [
    [
      "story/limits.md",
      "# Limits\n\nNotes from our first night: romance off-screen.\n",
      null,
    ],
    [
      "story/players.md",
      "# Players\n\nAna plays the ranger, Ben the cleric. Ben prefers short sessions.\n",
      null,
    ],
    ["story/players.md", "# Players\n\nAna plays the ranger.\n", "players"],
  ] as const)
    it(`an older campaign's own ${file}${module ? " (module on)" : ""} is a warning, never BAD_FILE, and check --accept still adopts hand edits`, async () => {
      // the table's own file, there before Bardo wrote any (Bardo's record says it never did)
      const dir = example();
      writeFileSync(join(dir, file), body);
      if (module) await bardoIn(dir, "module", "on", module);
      await bardoIn(dir, "setup", "answer", "limits", "no spiders");
      const wren = join(dir, "characters/wren.md");
      writeFileSync(wren, readFileSync(wren, "utf8").replace("hp: 8", "hp: 6"));
      const check = await bardoIn(dir, "check", "--json");
      expect(check.code, check.stdout).toBe(0);
      expect(check.stdout).not.toContain("BAD_FILE");
      expect(check.stdout).toContain("NOT_BARDOS_FILE");
      expect(check.stdout).toContain("move your notes");
      expect(check.stdout).not.toContain("marker line Bardo wrote");
      expect((await bardoIn(dir, "check", "--accept")).code).toBe(0);
      if (file === "story/limits.md") {
        // the views keep the session-zero answer beside the notice (P3-2)
        const scene = (await bardoIn(dir, "scene")).stdout;
        expect(scene).toContain("no spiders");
        expect(scene).toContain("story/limits.md");
        // a safety edit says exactly what to do, and never overwrites the notes
        const add = await bardoIn(
          dir,
          "limits",
          "add",
          "line",
          "gore",
          "--json",
        );
        expect(add.stdout).toContain("move your notes");
        expect(readFileSync(join(dir, file), "utf8")).toBe(body);
      }
    });
});

describe("whether a table file is Bardo's is Bardo's own record, never the marker alone (review m12-fixes-2 P2-1)", () => {
  it("a limits list Bardo wrote that lost its marker shows every limit that reads, and check errors", async () => {
    const dir = await fresh();
    await bardoIn(dir, "setup", "answer", "limits", "no spiders");
    await bardoIn(dir, "limits", "add", "veil", "romance happens off-screen");
    await bardoIn(dir, "limits", "add", "line", "harm to children");
    const path = join(dir, "story/limits.md");
    writeFileSync(
      path,
      readFileSync(path, "utf8")
        .split("\n")
        .filter((l) => !l.includes("bardo:limits"))
        .join("\n"),
    );
    const all =
      "line 1: no spiders; veil 2: romance happens off-screen; line 3: harm to children";
    for (const view of [["scene"], ["brief"], ["setup"]])
      expect((await bardoIn(dir, ...view)).stdout, view.join(" ")).toContain(
        all,
      );
    const check = await bardoIn(dir, "check", "--json");
    expect(check.code).toBe(2);
    expect(check.stdout).toContain("BAD_FILE");
    expect(check.stdout).not.toContain("NOT_BARDOS_FILE");
    expect(check.stdout).toContain("put it back");
    const add = await bardoIn(
      dir,
      "limits",
      "add",
      "line",
      "drowning",
      "--json",
    );
    expect(add.stdout).toContain("put it back");
    expect(add.stdout).not.toContain("session-zero answer");
  });

  it("a players file Bardo wrote that lost its marker is BAD_FILE, never NOT_BARDOS_FILE", async () => {
    const dir = example();
    await bardoIn(dir, "module", "on", "players");
    await bardoIn(dir, "player", "add", "Mara", "--plays", "wren");
    const path = join(dir, "story/players.md");
    writeFileSync(
      path,
      readFileSync(path, "utf8")
        .split("\n")
        .filter((l) => !l.includes("bardo:players"))
        .join("\n"),
    );
    const check = await bardoIn(dir, "check", "--json");
    expect(check.code).toBe(2);
    expect(check.stdout).toContain("BAD_FILE");
    expect(check.stdout).not.toContain("NOT_BARDOS_FILE");
  });

  it("an own limits file shows the limits it reads, and an answer of none is no limit (P3-1)", async () => {
    const dir = example();
    await bardoIn(dir, "setup", "answer", "limits", "None");
    writeFileSync(
      join(dir, "story/limits.md"),
      "# Limits\n\n- line 1: spiders\nNotes: romance off-screen.\n",
    );
    const scene = (await bardoIn(dir, "scene")).stdout;
    expect(scene).toContain("line 1: spiders");
    expect(scene).not.toContain("session-zero answer: None");
    expect(scene).toContain("story/limits.md cannot be read");
  });

  it("the answer's reply reads cleanly after an answer that ends in a full stop (P3-2)", async () => {
    const dir = await fresh();
    const r = await bardoIn(
      dir,
      "setup",
      "answer",
      "limits",
      "No spiders at all.",
    );
    expect(r.stdout).not.toContain("., ");
    expect(r.stdout).toContain("line 1");
  });
});
