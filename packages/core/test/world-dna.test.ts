import { describe, expect, it } from "vitest";
import {
  entityId,
  materialize,
  rngFrom,
  subSeed,
  validateDna,
  type WorldDna,
} from "../src/index.ts";

const dna = (over: Partial<WorldDna> = {}): WorldDna => ({
  seed: "ember-coast",
  generators: { region: 1, weather: 1 },
  constraints: { climate: "temperate" },
  ...over,
});
const region = (rng: ReturnType<typeof rngFrom>) => ({
  name: `R${rng.int(1000)}`,
  biome: rng.pick(["forest", "marsh", "hills"]),
});

describe("validateDna", () => {
  it("accepts a normal record", () => expect(validateDna(dna())).toEqual([]));
  it.each([
    ["an empty seed", { seed: "" }, "SEED_INVALID"],
    ["a long seed", { seed: "x".repeat(65) }, "SEED_INVALID"],
    ["a bad module id", { generators: { "Bad Id": 1 } }, "MODULE_INVALID"],
    [
      "__proto__-like module",
      { generators: { __proto__x: 1 } },
      "MODULE_INVALID",
    ],
    ["version zero", { generators: { region: 0 } }, "VERSION_INVALID"],
    ["fractional version", { generators: { region: 1.5 } }, "VERSION_INVALID"],
    [
      "NaN constraint",
      { constraints: { a: Number.NaN } },
      "CONSTRAINT_INVALID",
    ],
    [
      "object constraint",
      { constraints: { a: {} as never } },
      "CONSTRAINT_INVALID",
    ],
  ])("rejects %s", (_n, over, code) => {
    expect(validateDna(dna(over as Partial<WorldDna>))).toContain(code);
  });
});

describe("identity and seeds", () => {
  it("is deterministic and depends on seed, module and path", () => {
    const a = entityId(dna(), "region", ["3"]);
    expect(entityId(dna(), "region", ["3"])).toBe(a);
    expect(entityId(dna({ seed: "other" }), "region", ["3"])).not.toBe(a);
    expect(entityId(dna(), "region", ["4"])).not.toBe(a);
    expect(entityId(dna(), "weather", ["3"])).not.toBe(a);
    // path segments cannot be merged into one another
    expect(entityId(dna(), "region", ["a", "bc"])).not.toBe(
      entityId(dna(), "region", ["ab", "c"]),
    );
  });

  it("keeps ids stable across a generator upgrade, but not the generation seed", () => {
    const v2 = dna({ generators: { region: 2, weather: 1 } });
    expect(entityId(v2, "region", ["3"])).toBe(
      entityId(dna(), "region", ["3"]),
    );
    expect(subSeed(v2, "region", ["3"])).not.toBe(
      subSeed(dna(), "region", ["3"]),
    );
  });

  it("refuses to seed an unregistered module, including inherited names", () => {
    expect(() => subSeed(dna(), "nope", ["1"])).toThrow(/Unknown generator/);
    expect(() => subSeed(dna(), "constructor", ["1"])).toThrow(
      /Unknown generator/,
    );
  });
});

describe("rng", () => {
  it("repeats for the same seed and stays in range", () => {
    const a = rngFrom(42);
    const b = rngFrom(42);
    for (let i = 0; i < 100; i++) {
      const x = a.next();
      expect(x).toBe(b.next());
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
    const r = rngFrom(1);
    for (let i = 0; i < 1000; i++) expect(r.int(7)).toBeLessThan(7);
  });

  it("covers every bucket of a small range", () => {
    const r = rngFrom(5);
    expect(new Set(Array.from({ length: 500 }, () => r.int(6))).size).toBe(6);
  });

  it("rejects invalid arguments", () => {
    expect(() => rngFrom(1).int(0)).toThrow();
    expect(() => rngFrom(1).int(1.5)).toThrow();
    expect(() => rngFrom(1).pick([])).toThrow();
  });
});

describe("materialize", () => {
  it("reproduces the same new record for the same dna", () => {
    const a = materialize(dna(), {}, "region", ["3"], region);
    expect(materialize(dna(), {}, "region", ["3"], region)).toEqual(a);
    expect(a).toMatchObject({ source: "generated", generatorVersion: 1 });
  });

  it("does not depend on what else was materialized, or in what order", () => {
    const alone = materialize(dna(), {}, "region", ["3"], region);
    materialize(dna(), {}, "region", ["9"], region);
    materialize(dna(), {}, "weather", ["3"], region);
    expect(materialize(dna(), {}, "region", ["3"], region)).toEqual(alone);
  });

  it("returns a committed record untouched, even after the generator changes", () => {
    const first = materialize(dna(), {}, "region", ["3"], region);
    const saved = { [first.id]: { ...first.record, name: "Renamed by owner" } };
    const v2 = dna({ generators: { region: 2, weather: 1 } });
    const again = materialize(v2, saved, "region", ["3"], () => {
      throw new Error("must not generate over canon");
    });
    expect(again).toEqual({
      id: first.id,
      record: { ...first.record, name: "Renamed by owner" },
      source: "committed",
      generatorVersion: null,
    });
  });

  it("lets an upgrade change only things that are not yet committed", () => {
    const ids = ["1", "2", "3", "4"];
    const v1 = Object.fromEntries(
      ids.slice(0, 2).map((p) => {
        const m = materialize(dna(), {}, "region", [p], region);
        return [m.id, m.record];
      }),
    );
    const v2 = dna({ generators: { region: 2, weather: 1 } });
    const after = ids.map((p) => materialize(v2, v1, "region", [p], region));
    expect(after.map((m) => m.source)).toEqual([
      "committed",
      "committed",
      "generated",
      "generated",
    ]);
    expect(after.slice(0, 2).map((m) => m.record)).toEqual(Object.values(v1));
  });

  it("does not treat inherited object keys as committed records", () => {
    const m = materialize(
      dna(),
      Object.create({ x: 1 }),
      "region",
      ["3"],
      region,
    );
    expect(m.source).toBe("generated");
  });
});
