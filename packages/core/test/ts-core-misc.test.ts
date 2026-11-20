import fc from "fast-check";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  combatChoice,
  defaultConfig,
  MARKET_SIZES,
  parseConfig,
  parseMarkets,
  serializeConfig,
  serializeMarkets,
} from "../src/index.ts";
import { checkUndoBlob, type UndoBlob } from "../src/commands/undo.ts";
import { type Sha256, sha256Hex } from "../src/hash.ts";
import { scriptedRng } from "../src/rng.ts";
import { escapeRe } from "../src/text.ts";
import { intBetween } from "../src/world/dna.ts";

describe("escapeRe", () => {
  it("makes a pattern that matches exactly the text it was given", () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 20 }),
        fc.string({ maxLength: 5 }),
        (s, junk) => {
          const re = new RegExp(`^${escapeRe(s)}$`, "u");
          expect(re.test(s)).toBe(true);
          if (junk !== "") expect(re.test(`${s}${junk}`)).toBe(false);
        },
      ),
    );
  });

  it("an id with a dot does not match a different character in its place", () => {
    const re = new RegExp(`^(?: {2}- ${escapeRe("a.b")}(?::|\\s|$))`);
    expect(re.test("  - a.b: 5")).toBe(true);
    expect(re.test("  - aXb: 5")).toBe(false);
  });
});

describe("intBetween", () => {
  it("covers both ends and draws one value", () => {
    const seen = new Set<number>();
    for (let k = 0; k < 5; k++) seen.add(intBetween(scriptedRng([k]), 8, 12));
    expect([...seen].sort((a, b) => a - b)).toEqual([8, 9, 10, 11, 12]);
  });

  it("asks the generator for max - min + 1 values", () => {
    const asked: number[] = [];
    intBetween(
      {
        int: (n) => {
          asked.push(n);
          return 0;
        },
      },
      20,
      32,
    );
    expect(asked).toEqual([13]);
  });
});

describe("market sizes", () => {
  it("the file reader takes the sizes 1 to 5 and refuses the rest", () => {
    const line = (size: string) =>
      [
        "# World markets",
        "<!-- bardo:markets v1 -->",
        "",
        "## Settlements",
        `- place_a | ${size} | grain | -`,
        "",
      ].join("\n");
    for (const s of MARKET_SIZES) {
      const r = parseMarkets(line(String(s)));
      expect(r.ok && r.doc[0]?.size).toBe(s);
    }
    for (const bad of ["0", "6", "01", "x", "", "1.5"])
      expect(parseMarkets(line(bad)).ok).toBe(false);
  });

  it("round-trips through the serializer", () => {
    const profiles = MARKET_SIZES.map((size, i) => ({
      settlementId: `place_${i}`,
      size,
      produces: ["grain"],
      needs: [],
    }));
    const r = parseMarkets(serializeMarkets(profiles));
    expect(r.ok && r.doc.map((p) => p.size)).toEqual([...MARKET_SIZES]);
  });
});

describe("combatChoice", () => {
  const base = defaultConfig("c");
  it("reads absent, null, none and a rule id as three distinct choices", () => {
    const { combat: _omit, ...absent } = base;
    expect(combatChoice(absent)).toEqual({ kind: "unset" });
    expect(combatChoice({ ...base, combat: null })).toEqual({ kind: "unset" });
    expect(combatChoice({ ...base, combat: "none" })).toEqual({ kind: "none" });
    expect(combatChoice({ ...base, combat: "struggle" })).toEqual({
      kind: "rule",
      rule: "struggle",
    });
  });
  it("the stored field is untouched by parsing and serializing", () => {
    for (const combat of [null, "none", "struggle"]) {
      const text = serializeConfig({ ...base, combat });
      const r = parseConfig(text);
      expect(r.ok && r.config.combat).toBe(combat);
      expect(r.ok && serializeConfig(r.config)).toBe(text);
    }
    const noCombat = JSON.stringify({ bardo: 1, name: "c" });
    const r = parseConfig(noCombat);
    expect(r.ok && "combat" in r.config).toBe(false);
  });
  it("refuses a combat that is neither null, none nor a rule id", () => {
    for (const combat of [1, "Struggle", "", "a b", [], {}])
      expect(
        parseConfig(JSON.stringify({ bardo: 1, name: "c", combat })).ok,
      ).toBe(false);
  });
});

describe("parseConfig shapes", () => {
  const cfg = (extra: Record<string, unknown>) =>
    parseConfig(JSON.stringify({ bardo: 1, name: "c", ...extra }));
  it("refuses a non-object travel, world, style or party, and keeps good ones", () => {
    for (const extra of [
      { travel: null },
      { travel: 5 },
      { travel: [] },
      { travel: { modes: [] } },
      { world: null },
      { world: [] },
      { style: [] },
      { style: { tone: 1 } },
      { party: "a" },
      { party: [1] },
      { party: ["a", "a"] },
      { dice: 4 },
    ])
      expect(cfg(extra).ok, JSON.stringify(extra)).toBe(false);
    const good = cfg({
      party: ["rin"],
      dice: "d20",
      travel: { modes: { walk: 1 } },
      world: { seed: "abcdef12" },
      style: { tone: "grim" },
    });
    expect(good.ok && good.config.style).toEqual({
      tone: "grim",
      narration: null,
    });
  });
});

describe("checkUndoBlob", () => {
  const h = sha256Hex("x");
  const good = {
    v: 1,
    seq: 3,
    files: [{ path: "a.md", before: null, after: h }],
    state: { before: { clock: 5 }, after: h },
  };
  it("carries Sha256 in the type for both after fields", () => {
    expectTypeOf<
      UndoBlob["files"][number]["after"]
    >().toEqualTypeOf<Sha256 | null>();
    expectTypeOf<
      NonNullable<UndoBlob["state"]>["after"]
    >().toEqualTypeOf<Sha256>();
  });
  it("accepts a well-formed image with and without a state, and keeps the stored keys", () => {
    expect(checkUndoBlob(good)).toEqual(good);
    const { state: _state, ...bare } = good;
    expect(checkUndoBlob(bare)).toEqual(bare);
    expect(JSON.stringify(checkUndoBlob(good))).toBe(JSON.stringify(good));
    const withNull = {
      ...bare,
      files: [{ path: "a.md", before: "old", after: null }],
    };
    expect(checkUndoBlob(withNull)).toEqual(withNull);
  });
  it("refuses every malformed part", () => {
    const bad: unknown[] = [
      null,
      [],
      "x",
      { ...good, v: 2 },
      { ...good, seq: 0 },
      { ...good, seq: 1.5 },
      { ...good, seq: "3" },
      { ...good, files: {} },
      { ...good, files: [null] },
      { ...good, files: [{ path: "../a.md", before: null, after: h }] },
      {
        ...good,
        files: [{ path: ".bardo/state.json", before: null, after: h }],
      },
      { ...good, files: [{ path: "a.md", before: 1, after: h }] },
      { ...good, files: [{ path: "a.md", before: null, after: "h1" }] },
      {
        ...good,
        files: [{ path: "a.md", before: null, after: h.toUpperCase() }],
      },
      { ...good, files: [{ path: "a.md", before: null }] },
      {
        ...good,
        files: [
          { path: "a.md", before: null, after: h },
          { path: "a.md", before: null, after: h },
        ],
      },
      { ...good, state: null },
      { ...good, state: [] },
      { ...good, state: { before: {}, after: h } },
      { ...good, state: { before: [], after: h } },
      { ...good, state: { before: { clock: 5 }, after: "nope" } },
      { ...good, state: { before: { clock: 5 } } },
    ];
    for (const b of bad) expect(checkUndoBlob(b), JSON.stringify(b)).toBeNull();
  });
});
