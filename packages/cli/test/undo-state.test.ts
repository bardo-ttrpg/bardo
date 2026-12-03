// Undo after the M2 commands restores every file and .bardo/state.json (the clock, the fight
// and the schedule) byte for byte, apart from state.json's revision, which counts events and
// always moves forward.
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample, snapshot } from "./helpers.ts";
import { SLOW } from "./slow.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
const campaign = () => {
  const d = copyExample();
  made.push(join(d, ".."));
  mkdirSync(join(d, "sessions"), { recursive: true });
  return d;
};
/** Every campaign file, plus state.json with its revision taken out. */
const image = (dir: string) => {
  const files = snapshot(dir);
  let state = '{"bardo":1,"clock":0}\n';
  try {
    state = readFileSync(join(dir, ".bardo/state.json"), "utf8").replace(
      /"revision":\d+,/,
      "",
    );
  } catch {}
  return { ...files, ".bardo/state.json": state };
};

type Step = string[];
const steps: fc.Arbitrary<Step> = fc.constantFrom<Step>(
  ["time", "advance", "45m", "--reason", "Wait"],
  ["time", "advance", "1d2h"],
  ["time", "schedule", "The bell rings.", "--in", "30m", "--at", "square"],
  ["time", "schedule", "GM: the thief flees.", "--in", "1h", "--gm"],
  ["time", "schedule", "Rain.", "--in", "10m"],
  ["time", "schedule", "--cancel", "c1"],
  ["move", "wren", "tamsin", "--to", "square"],
  ["move", "wren", "tamsin", "--to", "lantern-inn"],
  ["move", "hollis", "--to", "ford", "--force", "--reason", "Errand"],
  ["travel", "wren", "tamsin", "--to", "ford", "--by", "horse"],
  ["travel", "wren", "tamsin", "--to", "lantern-inn"],
  ["fight", "start", "wren", "hollis", "--initiative", "2d6+GRIT"],
  ["fight", "start", "tamsin", "hooded-pilgrim"],
  ["fight", "turn"],
  ["fight", "join", "tamsin"],
  ["fight", "leave", "hollis", "--reason", "fled"],
  ["fight", "end"],
  ["counter", "wren", "hp", "-3"],
  ["counter", "hollis", "hp", "=2"],
  ["condition", "tamsin", "add", "winded"],
  ["rules", "approve", "struggle"],
  ["record", "A crow lands on the well."],
);

describe("undo restores state.json", () => {
  it("after travel, time advance and fight start, byte for byte", async () => {
    const dir = campaign();
    await bardoIn(
      dir,
      "time",
      "schedule",
      "The mill bell rings.",
      "--in",
      "10m",
      "--at",
      "old-mill",
    );
    for (const step of [
      ["travel", "wren", "tamsin", "--to", "ford"],
      ["time", "advance", "2h"],
      ["fight", "start", "wren", "tamsin", "--initiative", "d6"],
    ]) {
      const want = image(dir);
      const r = await bardoIn(dir, ...step, "--json");
      expect(r.code, r.stdout).toBe(0);
      expect(image(dir)).not.toEqual(want);
      const u = await bardoIn(dir, "undo", "--json");
      expect(u.code, u.stdout).toBe(0);
      expect(image(dir)).toEqual(want);
      // do it again so the next step starts from a changed state
      expect((await bardoIn(dir, ...step, "--json")).code).toBe(0);
    }
  });

  it(
    "restores every file and the engine state, step after step (property)",
    async () => {
      let undone = 0;
      await fc.assert(
        fc.asyncProperty(
          fc.array(steps, { minLength: 1, maxLength: 8 }),
          async (seq) => {
            const dir = campaign();
            const before: ReturnType<typeof image>[] = [];
            let revision = 0;
            for (const step of seq) {
              const snap = image(dir);
              const r = await bardoIn(dir, ...step, "--json");
              // A command that changed nothing (approving an approved rule) makes no event.
              const rev = Number(r.json?.revision ?? 0);
              if (r.code === 0 && rev > revision) before.push(snap);
              if (rev > revision) revision = rev;
            }
            undone += before.length;
            while (before.length) {
              const want = before.pop() as ReturnType<typeof image>;
              const u = await bardoIn(dir, "undo", "--json");
              expect(u.code, u.stdout).toBe(0);
              expect(image(dir)).toEqual(want);
            }
            const done = await bardoIn(dir, "undo", "--json");
            expect(done.json).toMatchObject({
              error: { code: "NOTHING_TO_UNDO" },
            });
            expect((await bardoIn(dir, "check", "--json")).json).toMatchObject({
              data: { errors: [] },
            });
          },
        ),
        { numRuns: 25 },
      );
      expect(undone).toBeGreaterThan(25);
    },
    180_000 * SLOW,
  );
});
