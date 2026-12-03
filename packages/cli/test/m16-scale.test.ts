// M16 review round 3, F-1: the world's cost and size grow with time, not with the world. A deep
// world of 125 regions (about 900 places, 530 markets) is advanced 100 days twice: each advance
// stays within a time budget, and the logs grow by about the same each time, far below their caps.
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";
import { SLOW } from "./slow.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
const ok = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r;
};
const size = (dir: string, path: string) => {
  try {
    return statSync(join(dir, path)).size;
  } catch {
    return 0;
  }
};
const sessionBytes = (dir: string) =>
  (existsSync(join(dir, "sessions")) ? readdirSync(join(dir, "sessions")) : [])
    .filter((n) => n.endsWith(".md"))
    .map((n) => size(dir, `sessions/${n}`));

describe("F-1: a large deep world advances in bounded time and size", () => {
  it(
    "125 regions, 100 days twice: within budget, the logs growing linearly",
    async () => {
      const dir = copyExample();
      made.push(join(dir, ".."));
      await ok(dir, "setup", "done");
      await ok(dir, "module", "on", "simulation", "economy", "factions");
      for (const regions of ["25", "45", "65", "85", "105", "125"])
        await ok(
          dir,
          "world",
          "seed",
          "--seed",
          "5eed5eed5eed5eed",
          "--regions",
          regions,
        );
      const grew: number[] = [];
      for (let round = 0; round < 2; round++) {
        const before =
          size(dir, ".bardo/events.jsonl") + size(dir, ".bardo/dice.jsonl");
        const start = Date.now();
        await ok(dir, "time", "advance", "100d");
        const ms = Date.now() - start;
        // measured at about 2 s on an idle machine; before the fix, 717 s
        expect(ms, `round ${round}: ${ms} ms`).toBeLessThan(30_000);
        grew.push(
          size(dir, ".bardo/events.jsonl") +
            size(dir, ".bardo/dice.jsonl") -
            before,
        );
      }
      // about 240 KB per 100 days here; before the fix, about 18 MB
      for (const g of grew) expect(g).toBeLessThan(2 * 1024 * 1024);
      // linear: the second hundred days add about what the first did
      expect(Math.max(...grew)).toBeLessThan(3 * Math.min(...grew));
      for (const b of sessionBytes(dir))
        expect(b).toBeLessThan(8 * 1024 * 1024);
      expect(size(dir, ".bardo/state.json")).toBeLessThan(256 * 1024);
      // the campaign still takes changes
      await ok(dir, "record", "A quiet day at the inn.");
    },
    300_000 * SLOW,
  );
});
