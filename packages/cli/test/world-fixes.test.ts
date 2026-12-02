// M3 review fixes, through the CLI as the review reproduced them.
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample, snapshot, tempDir } from "./helpers.ts";

const SALT_ROAD = fileURLToPath(
  new URL("../../../examples/the-salt-road", import.meta.url),
);

const dirs: string[] = [];
const fresh = () => {
  const d = copyExample();
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) cleanup(join(d, ".."));
});

describe("world seed and an unrelated file at a generated id (fix 2)", () => {
  it("refuses WORLD_CONFLICT, lists the path and changes nothing", async () => {
    const dir = fresh();
    const path = "places/virbaeholt-0f593b.md";
    writeFileSync(
      join(dir, path),
      '---\nbardo: place\nid: virbaeholt-0f593b\nname: "Handwritten vault"\n---\n\nMy prose.\n',
    );
    const before = snapshot(dir, false);
    for (const extra of [[], ["--join", "square"]]) {
      const r = await bardoIn(
        dir,
        "world",
        "seed",
        "--seed",
        "a1b2c3d4",
        ...extra,
        "--json",
      );
      expect(r.json?.ok).toBe(false);
      const error = r.json?.error as { code: string; message: string };
      expect(error.code).toBe("WORLD_CONFLICT");
      expect(error.message).toContain(path);
      expect(snapshot(dir, false)).toEqual(before);
    }
  });
});

describe('a pack whose good is named "-" (fix 4)', () => {
  it("check reports BAD_PACK at the field, and world seed refuses before writing", async () => {
    const dir = fresh();
    expect(
      (await bardoIn(dir, "world", "pack", "use", "neutral", "--json")).json
        ?.ok,
    ).toBe(true);
    const path = join(dir, "rules/world/pack.json");
    const c = JSON.parse(readFileSync(path, "utf8"));
    c.goods = [{ name: "-", price: 10 }];
    c.madeGoods = [];
    c.festivalGoods = [];
    for (const terrain of Object.values(c.terrains) as { goods: string[] }[])
      terrain.goods = ["-"];
    writeFileSync(path, JSON.stringify(c));
    const check = await bardoIn(dir, "check", "--json");
    const errors =
      (
        check.json?.data as
          | { errors: { code: string; message: string }[] }
          | undefined
      )?.errors ?? [];
    const pack = errors.find((e) => e.code === "BAD_PACK");
    expect(pack?.message).toContain("goods[0].name");
    expect(pack?.message).toMatch(/reserved/);
    const before = snapshot(dir, false);
    const seed = await bardoIn(
      dir,
      "world",
      "seed",
      "--seed",
      "a1b2c3d4",
      "--json",
    );
    expect(seed.json?.ok).toBe(false);
    expect(snapshot(dir, false)).toEqual(before);
  });
});

describe("weather at the largest clocks (fix 5)", () => {
  it("stays in world, world --gm and its forecast with 1-hour days, up to MAX_CLOCK", async () => {
    const dir = fresh();
    expect(
      (
        await bardoIn(
          dir,
          "world",
          "seed",
          "--seed",
          "deadbeef",
          "--regions",
          "1",
          "--json",
        )
      ).json?.ok,
    ).toBe(true);
    const cal = join(dir, "rules/world/calendar.md");
    writeFileSync(
      cal,
      readFileSync(cal, "utf8").replace(
        "hours per day: 24",
        "hours per day: 1",
      ),
    );
    const statePath = join(dir, ".bardo/state.json");
    for (const clock of [
      600_000_000, 600_000_060, 999_999_999, 1_000_000_000,
    ]) {
      const s = JSON.parse(readFileSync(statePath, "utf8"));
      s.clock = clock;
      writeFileSync(statePath, JSON.stringify(s));
      const w = await bardoIn(dir, "world", "--json");
      expect(w.json?.ok, `${clock}`).toBe(true);
      const places = (
        w.json?.data as { places?: { weather: unknown }[] } | undefined
      )?.places;
      expect(places?.length, `${clock}`).toBeGreaterThan(0);
      for (const p of places ?? [])
        expect(p.weather, `${clock}`).not.toBeNull();
      const gm = await bardoIn(dir, "world", "--gm", "--json");
      const forecast = (
        gm.json?.data as { forecast?: { weather: unknown }[] } | undefined
      )?.forecast;
      expect(forecast?.length, `${clock}`).toBeGreaterThan(0);
      for (const f of forecast ?? [])
        expect(f.weather, `${clock}`).not.toBeNull();
    }
  });
});

describe("repeating a growth with --join (M3 review r2)", () => {
  const cases: [string, string[]][] = [
    ["2", ["--join", "square"]],
    ["3", ["--join", "square"]],
    ["2", ["--join", "old-mill"]],
    ["2", ["--join", "square", "--routines"]],
  ];
  for (const [regions, extra] of cases)
    it(`--regions ${regions} ${extra.join(" ")}, repeated exactly, writes nothing and records no event`, async () => {
      const dir = fresh();
      const b = (...args: string[]) => bardoIn(dir, "world", "seed", ...args);
      expect(
        (await b("--seed", "a1b2c3d4", "--regions", "1", "--json")).json?.ok,
      ).toBe(true);
      const grow = await b("--regions", regions, ...extra, "--json");
      expect(grow.json?.ok).toBe(true);
      expect(grow.json?.data).toMatchObject({ joined: 1 });
      const before = snapshot(dir, false);
      const again = await b("--regions", regions, ...extra, "--json");
      expect(again.json?.ok).toBe(true);
      expect(again.json?.data).toMatchObject({ files: 0, joined: 0 });
      expect(snapshot(dir, false)).toEqual(before);
    });
});

describe("world seed again with the calendar module off", () => {
  it("changes nothing on a seeded campaign", async () => {
    const dir = fresh();
    expect((await bardoIn(dir, "module", "off", "calendar")).code).toBe(0);
    const first = await bardoIn(dir, "world", "seed", "--regions", "3");
    expect(first.code, first.stderr).toBe(0);
    const before = snapshot(dir, false);
    const again = await bardoIn(dir, "world", "seed", "--json");
    expect(again.json?.ok, again.stdout).toBe(true);
    expect(again.json?.data).toMatchObject({ files: 0 });
    expect(snapshot(dir, false)).toEqual(before);
  });

  it("changes nothing on the example campaign", async () => {
    const root = tempDir();
    const dir = join(root, "the-salt-road");
    dirs.push(dir);
    cpSync(SALT_ROAD, dir, { recursive: true });
    const before = snapshot(dir, false);
    const r = await bardoIn(dir, "world", "seed", "--json");
    expect(r.json?.ok, r.stdout).toBe(true);
    expect(r.json?.data).toMatchObject({ files: 0 });
    expect(snapshot(dir, false)).toEqual(before);
  });
});
