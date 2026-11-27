// review perf-log P3-2: a noninterference part run without the global setup that checks its
// tally fails, at its start (playPart asks for the folder first), rather than passing unchecked.
import { afterEach, describe, expect, it } from "vitest";
import { DIR, recordTally, tallyFolder } from "./noninterference/tallies.ts";

const set = process.env[DIR];
afterEach(() => {
  if (set === undefined) delete process.env[DIR];
  else process.env[DIR] = set;
});

const zero = {
  hidden: 0,
  diverged: 0,
  story: 0,
  fired: 0,
  tried: 0,
  took: 0,
  fights: 0,
  rounds: 0,
  walkIns: 0,
  replies: 0,
  sights: 0,
};

describe("recordTally", () => {
  it("fails when no global setup gave it a folder", () => {
    delete process.env[DIR];
    expect(() => tallyFolder()).toThrow(DIR);
    expect(() => recordTally("direct-gm", { k: 0, n: 1 }, zero)).toThrow(DIR);
  });
});
