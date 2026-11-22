// Fixes before the M4 agent matrix, through the CLI.
//   2. world pack use after world seed: the new pack keeps the goods and terrains the seeded
//      world already uses, so the generated files keep their words and check stays clean; a
//      pack change that cannot keep them, and growing a world under other names, are refused
//      (PACK_IN_USE) before anything is written.
//   3. add of a character, NPC or thing at an id a place's exit already leads to: refused
//      (EXIT_TARGET), or with --shown-as given another neutral id, so check never finds an exit
//      that leads to a non-place (BAD_EXIT).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_PACK,
  NEUTRAL_PACK,
  parseMarkets,
  parsePack,
} from "@bardo/core";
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

type Issue = { code: string; message: string; path?: string };
const json = async (dir: string, ...args: string[]) =>
  (await bardoIn(dir, ...args, "--json")).json as {
    ok: boolean;
    data: Record<string, unknown>;
    warnings?: Issue[];
    error?: Issue & { hint?: string | null };
  };
const checkOf = async (dir: string) => {
  const d = (await json(dir, "check")).data as {
    errors: Issue[];
    warnings: Issue[];
  };
  // The example has no quests: check suggests a main quest (ADR 0003), which is not what these tests look at.
  return {
    errors: d.errors,
    warnings: d.warnings.filter((w) => w.code !== "NO_MAIN_QUEST"),
  };
};
const read = (dir: string, rel: string) => readFileSync(join(dir, rel), "utf8");
/** Every file but .bardo/ and the pack itself. */
const generated = (dir: string) => {
  const s = snapshot(dir);
  delete s["rules/world/pack.json"];
  return s;
};
const marketGoods = (dir: string) => {
  const m = parseMarkets(read(dir, "rules/world/markets.md"));
  if (!m.ok) throw new Error(m.issues.join(","));
  return new Set(m.doc.flatMap((p) => [...p.produces, ...p.needs]));
};
const packOf = (dir: string) => {
  const p = parsePack(read(dir, "rules/world/pack.json"));
  if (!p.ok) throw new Error("pack does not read");
  return p.pack;
};

describe("world pack use after world seed (M4 fix 2)", () => {
  it("keeps the seeded world's goods in the new pack: files unchanged, check clean", async () => {
    const dir = fresh();
    expect(
      (await json(dir, "world", "seed", "--regions", "2", "--seed", "7f3e9c21"))
        .ok,
    ).toBe(true);
    expect(await checkOf(dir)).toEqual({ errors: [], warnings: [] });
    const before = generated(dir);
    const used = marketGoods(dir);
    const foreign = [...used].filter(
      (g) => !NEUTRAL_PACK.goods.some((n) => n.name === g),
    );
    expect(foreign.length).toBeGreaterThan(0);

    const r = await json(dir, "world", "pack", "use", "neutral");
    expect(r.ok, JSON.stringify(r.error)).toBe(true);
    expect(r.data).toMatchObject({ action: "pack", pack: "neutral" });
    expect((r.data.kept as { goods: string[] }).goods.sort()).toEqual(
      foreign.sort(),
    );
    // the generated files keep their words, byte for byte
    expect(generated(dir)).toEqual(before);
    expect(await checkOf(dir)).toEqual({ errors: [], warnings: [] });
    // the pack: every neutral good at its price, then the kept ones at the default prices
    const pack = packOf(dir);
    expect(pack.name).toBe("neutral");
    expect(pack.goods.slice(0, NEUTRAL_PACK.goods.length)).toEqual(
      NEUTRAL_PACK.goods,
    );
    for (const g of foreign)
      expect(pack.goods.find((x) => x.name === g)?.price).toBe(
        DEFAULT_PACK.goods.find((x) => x.name === g)?.price,
      );
    // the world reads in the views
    const world = await json(dir, "world", "--gm");
    expect(world.ok).toBe(true);
    expect((world.warnings ?? []).map((w) => w.code)).not.toContain(
      "BAD_WORLD_FILE",
    );
    // growing it with other names would make its regions twice: refused, nothing written
    const all = snapshot(dir, false);
    for (const grow of [
      ["--regions", "3"],
      ["--join", "lantern-inn"],
    ]) {
      const g = await json(dir, "world", "seed", ...grow);
      expect(g.ok).toBe(false);
      expect(g.error?.code).toBe("PACK_IN_USE");
      expect(g.error?.hint).toMatch(/bardo undo the seed/);
      expect(snapshot(dir, false)).toEqual(all);
    }
    // undo puts the old pack back, and then the world grows again
    expect((await json(dir, "undo")).ok).toBe(true);
    expect(generated(dir)).toEqual(before);
    expect(
      (await json(dir, "world", "seed", "--regions", "3", "--seed", "7f3e9c21"))
        .ok,
    ).toBe(true);
    expect(await checkOf(dir)).toEqual({ errors: [], warnings: [] });
  });

  it("back from neutral to default, joined to the square, stays clean", async () => {
    const dir = fresh();
    expect((await json(dir, "world", "pack", "use", "neutral")).ok).toBe(true);
    expect(
      (
        await json(
          dir,
          "world",
          "seed",
          "--regions",
          "2",
          "--seed",
          "7f3e9c21",
          "--join",
          "square",
        )
      ).ok,
    ).toBe(true);
    const before = generated(dir);
    expect((await json(dir, "world", "pack", "use", "default")).ok).toBe(true);
    expect(generated(dir)).toEqual(before);
    expect(await checkOf(dir)).toEqual({ errors: [], warnings: [] });
    // the same pack again keeps the same goods: the pack file does not change
    const pack = read(dir, "rules/world/pack.json");
    const again = await json(dir, "world", "pack", "use", "default");
    expect(again.data.kept).toEqual({
      goods: ["fiber", "food", "metal", "wood"],
      terrains: [],
    });
    expect(read(dir, "rules/world/pack.json")).toBe(pack);
  });

  it("refuses PACK_IN_USE up front when the old words cannot be found", async () => {
    const dir = fresh();
    expect(
      (await json(dir, "world", "seed", "--regions", "2", "--seed", "7f3e9c21"))
        .ok,
    ).toBe(true);
    // the pack file is broken by hand: the old goods' prices are gone with it
    writeFileSync(join(dir, "rules/world/pack.json"), "{ not json");
    const before = snapshot(dir, false);
    const r = await json(dir, "world", "pack", "use", "neutral");
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe("PACK_IN_USE");
    expect(r.error?.message).toMatch(/markets/);
    expect(r.error?.hint).toMatch(/before bardo world seed/);
    expect(snapshot(dir, false)).toEqual(before);
    // the default pack holds every word the world uses, so it repairs the file
    expect((await json(dir, "world", "pack", "use", "default")).ok).toBe(true);
    expect(await checkOf(dir)).toEqual({ errors: [], warnings: [] });
  });

  it("a hand edit that drops a used good: check names the good and the fix", async () => {
    const dir = fresh();
    expect(
      (await json(dir, "world", "seed", "--regions", "2", "--seed", "7f3e9c21"))
        .ok,
    ).toBe(true);
    const used = [...marketGoods(dir)].sort();
    const drop = used[0] as string;
    const path = join(dir, "rules/world/pack.json");
    const pack = JSON.parse(
      JSON.stringify(DEFAULT_PACK),
    ) as typeof DEFAULT_PACK & {
      goods: { name: string; price: number }[];
      madeGoods: string[];
      festivalGoods: string[];
      terrains: Record<string, { goods: string[] }>;
    };
    pack.goods = pack.goods.filter((g) => g.name !== drop);
    pack.madeGoods = pack.madeGoods.filter((g) => g !== drop);
    pack.festivalGoods = pack.festivalGoods.filter((g) => g !== drop);
    for (const t of Object.values(pack.terrains)) {
      t.goods = t.goods.filter((g) => g !== drop);
      if (!t.goods.length) t.goods = [pack.goods[0]?.name as string];
    }
    writeFileSync(path, JSON.stringify(pack));
    const { errors } = await checkOf(dir);
    const e = errors.find((x) => x.code === "PACK_LACKS_GOOD");
    expect(e, JSON.stringify(errors)).toBeDefined();
    expect(e?.path).toBe("rules/world/pack.json");
    expect(e?.message).toContain(drop);
    expect(errors.map((x) => x.code)).not.toContain("BAD_WORLD_FILE");
  });
});

describe("add at an id a place's exit leads to (M4 fix 3)", () => {
  // The property test in cli.test.ts found it: add place "A Ó" --exit a, then add character A.
  it("refuses EXIT_TARGET for a character, an NPC and a thing, and changes nothing", async () => {
    const dir = fresh();
    expect((await json(dir, "add", "place", "A Ó", "--exit", "a")).ok).toBe(
      true,
    );
    for (const [kind, ...rest] of [
      ["character", "A", "--at", "square"],
      ["npc", "A", "--at", "square"],
      ["thing", "A", "--at", "wren"],
      ["npc", "Somebody", "--id", "a", "--at", "square"],
    ] as const) {
      const before = snapshot(dir, false);
      const r = await json(dir, "add", kind, ...rest);
      expect(r.ok, kind).toBe(false);
      expect(r.error?.code).toBe("EXIT_TARGET");
      expect(r.error?.message).toContain("a-o");
      expect(r.error?.hint).toMatch(/--id/);
      expect(snapshot(dir, false)).toEqual(before);
    }
    // the place it leads to is welcome, and check stays clean throughout
    expect((await json(dir, "add", "place", "A")).ok).toBe(true);
    const { errors } = await checkOf(dir);
    expect(errors).toEqual([]);
  });

  it("gives a hidden NPC another neutral id instead", async () => {
    const dir = fresh();
    expect(
      (await json(dir, "add", "place", "Crossing", "--exit", "stranger")).ok,
    ).toBe(true);
    const r = await json(
      dir,
      "add",
      "npc",
      "Odo",
      "--shown-as",
      "a stranger",
      "--at",
      "square",
    );
    expect(r.ok, JSON.stringify(r.error)).toBe(true);
    expect((r.data as { id: string }).id).toBe("stranger-2");
    expect((await checkOf(dir)).errors).toEqual([]);
  });
});
