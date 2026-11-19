// M3 review fixes, through the CLI as the review reproduced them.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample, snapshot } from "./helpers.ts";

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
