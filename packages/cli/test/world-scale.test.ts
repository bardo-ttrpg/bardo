// A seeded world at the entity cap: about 2,000 places, made by world seed in steps of at most
// 200 files. scene stays fast through the index cache (.bardo/cache/index.json), which is never
// the source of truth: deleting it, or damaging it, changes no output, and check passes
// without it. Set BARDO_PERF=1 to print the timings.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

const dir = copyExample();
afterAll(() => cleanup(join(dir, "..")));
const INDEX = () => join(dir, ".bardo/cache/index.json");
const timed = async (...args: string[]) => {
  const t0 = performance.now();
  const r = await bardoIn(dir, ...args);
  return { r, ms: performance.now() - t0 };
};

describe("a seeded world at scale", () => {
  it("grows to the entity cap in steps, keeps scene fast, and never trusts the cache", async () => {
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
      const c = await bardoIn(dir, "check", "--json");
      entities =
        (c.json?.data as { counts: { entities: number } } | undefined)?.counts
          .entities ?? 0;
    }
    expect(entities).toBeGreaterThan(1850);

    // scene, warm and cold (no cache)
    await bardoIn(dir, "scene");
    const warm: number[] = [];
    let out = "";
    for (let i = 0; i < 3; i++) {
      const { r, ms } = await timed("scene", "--json");
      expect(r.code).toBe(0);
      out = r.stdout;
      warm.push(ms);
    }
    expect(existsSync(INDEX())).toBe(true);
    rmSync(INDEX());
    const cold = await timed("scene", "--json");
    expect(cold.r.stdout).toBe(out);
    // a damaged cache is ignored and rebuilt
    writeFileSync(INDEX(), "{not json");
    expect((await bardoIn(dir, "scene", "--json")).stdout).toBe(out);
    expect(JSON.parse(readFileSync(INDEX(), "utf8")).v).toBe(1);
    // check passes without the cache
    rmSync(INDEX());
    const check = await timed("check", "--json");
    expect(
      (check.r.json?.data as { errors: unknown[] } | undefined)?.errors,
    ).toEqual([]);
    const best = Math.min(...warm);
    if (process.env.BARDO_PERF === "1")
      process.stderr.write(
        `world-scale: ${entities} entities; scene warm ${warm.map(Math.round).join("/")} ms, without cache ${Math.round(cold.ms)} ms; check ${Math.round(check.ms)} ms\n`,
      );
    // a loose bound: catches a return to per-file overhead, not a slow machine
    expect(best).toBeLessThan(1500);
  }, 300_000);

  it("a file edited after it was cached is read again, whatever the cache says", async () => {
    await bardoIn(dir, "scene");
    const inn = join(dir, "places/lantern-inn.md");
    const text = readFileSync(inn, "utf8");
    writeFileSync(
      inn,
      text.replace("A low, warm common room.", "A cold, empty room."),
    );
    const s = await bardoIn(dir, "scene");
    expect(s.stdout).toMatch(/A cold, empty room\./);
    // an entry that names the old text cannot win against the file's new size and times
    const idx = JSON.parse(readFileSync(INDEX(), "utf8"));
    expect(idx.files["places/lantern-inn.md"]?.t ?? "").not.toMatch(
      /warm common room/,
    );
    writeFileSync(inn, text);
  });
});
