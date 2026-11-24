// The findings of the review of the sixth M10 fix round, each pinned.
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  bardoBin,
  cleanup,
  copyExample,
  copyShippedExample,
  hasBin,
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
const shipped = () => {
  const dir = copyShippedExample();
  made.push(join(dir, ".."));
  return dir;
};

const STEPS = [
  "lock",
  "journal",
  "undo",
  "files",
  "state",
  "events",
  "dice",
  "clear",
] as const;
const fault = (step: string) => ({
  BARDO_TESTING: "1",
  BARDO_TEST_FAULT: step,
});
const stateEdited = (dir: string, when: string) => {
  for (const view of [[], ["--gm"]]) {
    const r = bardoBin(dir, ["check", ...view, "--json"]);
    expect(
      JSON.stringify(r.json),
      `${when} ${view.join(" ")}: ${r.stdout}`,
    ).not.toContain("STATE_EDITED");
    const t = bardoBin(dir, ["check", ...view]);
    expect(t.stdout + t.stderr, `${when} ${view.join(" ")}`).not.toContain(
      "STATE_EDITED",
    );
  }
};

describe.skipIf(!hasBin())(
  "a command stopped at any commit step is no hand edit of state.json (review m10-fixes-6 P3-1)",
  () => {
    for (const step of STEPS)
      for (const stopped of [["time", "advance", "1h"], ["undo"]] as const)
        it(`${step}, stopping ${stopped.join(" ")}: no STATE_EDITED before or after recovery`, () => {
          const dir = example();
          for (const args of [
            ["setup", "done"],
            ["time", "advance", "10m"],
          ])
            expect(bardoBin(dir, args).code, args.join(" ")).toBe(0);
          const r = bardoBin(dir, [...stopped], fault(step));
          expect(r.code, `${step}: ${r.stdout}${r.stderr}`).toBe(86);
          stateEdited(dir, `pending after ${step}`);
          expect(bardoBin(dir, ["time", "advance", "1m"]).code).toBe(0);
          stateEdited(dir, `recovered after ${step}`);
        });
    for (const step of STEPS.filter((s) => s !== "lock"))
      it(`upgrade-${step}: no STATE_EDITED before or after recovery`, () => {
        const dir = shipped();
        const r = bardoBin(
          dir,
          ["time", "advance", "10m", "--reason", "x"],
          fault(`upgrade-${step}`),
        );
        expect(r.code, `${step}: ${r.stdout}${r.stderr}`).toBe(86);
        stateEdited(dir, `pending after upgrade-${step}`);
        expect(bardoBin(dir, ["time", "advance", "1m"]).code).toBe(0);
        stateEdited(dir, `recovered after upgrade-${step}`);
      });
    it("render: no STATE_EDITED after a command whose text output failed", () => {
      const dir = example();
      expect(bardoBin(dir, ["setup", "done"]).code).toBe(0);
      bardoBin(dir, ["time", "advance", "1h"], fault("render"));
      stateEdited(dir, "after render");
    });
  },
);

