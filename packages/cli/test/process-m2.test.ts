// A crash in the middle of a command that changes the engine state (the clock, the schedule)
// is rolled forward by the next command, like any other: state.json ends up as if the command
// had finished. Real processes (each crash is a process exit); spawnSync leaves no children.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoBin, cleanup, copyExample, snapshot } from "./helpers.ts";
import { SLOW } from "./slow.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
const campaign = () => {
  const d = copyExample();
  made.push(join(d, ".."));
  return d;
};
const engine = (dir: string) =>
  readFileSync(join(dir, ".bardo/state.json"), "utf8").replace(
    /"revision":\d+,/,
    "",
  );

describe("crash recovery with engine state", () => {
  it(
    "rolls a crashed time advance forward: clock, schedule, knowledge and logs",
    () => {
      const setup = (dir: string) => {
        for (const args of [
          [
            "time",
            "schedule",
            "The bell rings.",
            "--in",
            "30m",
            "--at",
            "lantern-inn",
          ],
          ["time", "schedule", "Rain.", "--in", "5h"],
        ])
          expect(bardoBin(dir, args).code).toBe(0);
      };
      const turn = ["time", "advance", "2h", "--reason", "Wait"];
      const clean = campaign();
      setup(clean);
      expect(bardoBin(clean, turn).code).toBe(0);
      const want = { files: snapshot(clean), state: engine(clean) };
      for (const step of [
        "journal",
        "undo",
        "files",
        "state",
        "events",
        "dice",
      ]) {
        const dir = campaign();
        setup(dir);
        const crashed = bardoBin(dir, turn, {
          BARDO_TESTING: "1",
          BARDO_TEST_FAULT: step,
        });
        expect(crashed.code, `crash at ${step}`).toBe(86);
        const next = bardoBin(dir, ["time", "--json"]);
        expect(next.code, `${step}: ${next.stdout}${next.stderr}`).toBe(0);
        expect(existsSync(join(dir, ".bardo/pending.json")), step).toBe(false);
        expect(snapshot(dir), step).toEqual(want.files);
        expect(engine(dir), step).toBe(want.state);
        expect(
          JSON.parse(engine(dir).replace(/^\{/, '{"revision":0,')),
        ).toMatchObject({
          clock: 120,
          schedule: { pending: [expect.objectContaining({ text: "Rain." })] },
        });
        // and undo still restores the state before the advance
        expect(bardoBin(dir, ["undo"]).code).toBe(0);
        expect(
          JSON.parse(readFileSync(join(dir, ".bardo/state.json"), "utf8"))
            .clock,
        ).toBe(0);
      }
    },
    120_000 * SLOW,
  );
});
