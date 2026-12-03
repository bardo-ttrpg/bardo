// A seeded world of about 2,000 places, made by world seed in steps of at most 200 files (the
// entity cap was 2,000 before M15; m15-scale.test.ts holds 10,000). scene stays fast by reading each entity folder in one synchronous pass. Nothing is
// cached between commands (M3 fix 1): a file left at .bardo/cache/index.json, valid or
// damaged, changes no output. Set BARDO_PERF=1 to print the timings.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { budget } from "../../core/test/timing.ts";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";
import { SLOW } from "./slow.ts";

const dir = copyExample();
afterAll(() => cleanup(join(dir, "..")));
const INDEX = () => join(dir, ".bardo/cache/index.json");
const timed = async (...args: string[]) => {
  const t0 = performance.now();
  const r = await bardoIn(dir, ...args);
  return { r, ms: performance.now() - t0 };
};

describe("a seeded world at scale", () => {
  it(
    "grows to about 2,000 entities in steps, keeps scene fast, and never trusts the old cache file",
    async () => {
      let regions = 0;
      let entities = 0;
      for (let step = 0; step < 40; step++) {
        const r = await bardoIn(
          dir,
          "world",
          "seed",
          "--regions",
          String(regions + 12),
          "--seed",
          "5eed5eed",
          "--json",
        );
        if (r.json?.ok !== true) {
          expect((r.json?.error as { code: string } | undefined)?.code).toBe(
            "TOO_MANY_ENTITIES",
          );
          break;
        }
        regions += 12;
        const files = (r.json?.data as { files: number } | undefined)?.files;
        expect(files).toBeLessThanOrEqual(200);
        // the GM's count: a player view counts only the entities the party knows of
        const c = await bardoIn(dir, "check", "--gm", "--json");
        entities =
          (c.json?.data as { counts: { entities: number } } | undefined)?.counts
            .entities ?? 0;
        if (entities > 1850) break;
      }
      expect(entities).toBeGreaterThan(1850);

      // scene, repeated: the same output every time, and no cache file is written
      await bardoIn(dir, "scene");
      const warm: number[] = [];
      let out = "";
      for (let i = 0; i < 3; i++) {
        const { r, ms } = await timed("scene", "--json");
        expect(r.code).toBe(0);
        if (out) expect(r.stdout).toBe(out);
        out = r.stdout;
        warm.push(ms);
      }
      expect(existsSync(INDEX())).toBe(false);
      // a leftover cache file, damaged or not, is never read
      mkdirSync(join(dir, ".bardo/cache"), { recursive: true });
      writeFileSync(INDEX(), "{not json");
      expect((await bardoIn(dir, "scene", "--json")).stdout).toBe(out);
      writeFileSync(INDEX(), JSON.stringify({ v: 1, files: {} }));
      expect((await bardoIn(dir, "scene", "--json")).stdout).toBe(out);
      rmSync(join(dir, ".bardo/cache"), { recursive: true });
      const check = await timed("check", "--json");
      expect(
        (check.r.json?.data as { errors: unknown[] } | undefined)?.errors,
      ).toEqual([]);
      const best = Math.min(...warm);
      if (process.env.BARDO_PERF === "1")
        process.stderr.write(
          `world-scale: ${entities} entities; scene ${warm.map(Math.round).join("/")} ms; check ${Math.round(check.ms)} ms\n`,
        );
      // a loose bound: catches a return to per-file overhead, not a slow machine
      expect(best).toBeLessThan(budget(1500));
    },
    300_000 * SLOW,
  );

  it("a file edited between commands is read again", async () => {
    await bardoIn(dir, "scene");
    const inn = join(dir, "places/lantern-inn.md");
    const text = readFileSync(inn, "utf8");
    writeFileSync(
      inn,
      text.replace("A low, warm common room.", "A cold, empty room."),
    );
    const s = await bardoIn(dir, "scene");
    expect(s.stdout).toMatch(/A cold, empty room\./);
    writeFileSync(inn, text);
    expect((await bardoIn(dir, "scene")).stdout).toMatch(/warm common room/);
  });
});
