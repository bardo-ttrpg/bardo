// M13 part 3: currencies in the world pack, amounts, and changing money at a rate.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  amountText,
  convert,
  DEFAULT_CURRENCY,
  parseAmount,
} from "../src/economy/currency.ts";
import { rateOf } from "../src/economy/trade.ts";
import { defaultEngine, parseEngine } from "../src/state.ts";
import {
  baseCurrencyOf,
  currenciesOf,
  validatePack,
} from "../src/world/pack.ts";
import { BUILT_IN_PACKS, DEFAULT_PACK } from "../src/world/packs.ts";

const MARK = DEFAULT_PACK.currencies?.[0] ?? DEFAULT_CURRENCY;

describe("currencies in the world pack", () => {
  it("the built-in packs have currencies of their own, which validate", () => {
    for (const p of Object.values(BUILT_IN_PACKS)) {
      expect(validatePack(p).ok).toBe(true);
      expect(currenciesOf(p).length).toBeGreaterThan(1);
    }
    expect(baseCurrencyOf(DEFAULT_PACK).id).toBe("mark");
  });
  it("an older pack without currencies has one default currency", () => {
    const { currencies: _c, peoples: _p, ...old } = DEFAULT_PACK;
    const v = validatePack(old);
    expect(v.ok).toBe(true);
    if (v.ok) expect(currenciesOf(v.pack)).toEqual([DEFAULT_CURRENCY]);
  });
  it("refuses bad coins, a base with a rate, too many currencies, and an unknown currency named", () => {
    const issues = (patch: Record<string, unknown>) => {
      const v = validatePack({ ...DEFAULT_PACK, ...patch });
      return v.ok ? [] : v.issues.map((i) => i.at);
    };
    const coin = (worth: number, id = "c") => ({ id, name: "coin", worth });
    expect(issues({ currencies: [] })).toContain("currencies");
    expect(
      issues({ currencies: [{ id: "a", name: "A", coins: [coin(2)] }] }),
    ).toContain("currencies[0].coins[0].worth");
    expect(
      issues({
        currencies: [{ id: "a", name: "A", coins: [coin(1), coin(1, "d")] }],
      }),
    ).toContain("currencies[0].coins[1].worth");
    expect(
      issues({
        currencies: [{ id: "a", name: "A", coins: [coin(1)], rate: [2, 1] }],
      }),
    ).toContain("currencies[0].rate");
    expect(
      issues({
        currencies: Array.from({ length: 9 }, (_, i) => ({
          id: `c${i}`,
          name: "C",
          coins: [coin(1)],
        })),
      }),
    ).toContain("currencies");
    expect(issues({ regionCurrencies: { "r-1": "nope" } })).toContain(
      "regionCurrencies.r-1",
    );
    const peoples = {
      ...DEFAULT_PACK.peoples,
      lowland: { ...DEFAULT_PACK.peoples?.lowland, currency: "nope" },
    };
    expect(issues({ peoples })).toContain("peoples.lowland.currency");
  });
});

describe("amounts", () => {
  it("read as the smallest coin or as coins, and print largest first", () => {
    expect(parseAmount("30", MARK)).toBe(30);
    expect(parseAmount("2m3g4b", MARK)).toBe(234);
    expect(parseAmount("2m 4b", MARK)).toBe(204);
    expect(parseAmount("2x", MARK)).toBeNull();
    expect(parseAmount("2m2m", MARK)).toBeNull();
    expect(amountText(234, MARK)).toBe("2m 3g 4b");
    expect(amountText(0, MARK)).toBe("0b");
  });
  it("property: an amount prints and reads back as itself", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1_000_000_000 }), (n) => {
        expect(
          parseAmount(amountText(n, MARK).replace(/^0b$/, "0"), MARK),
        ).toBe(n);
      }),
    );
  });
});

describe("changing money", () => {
  const rate = fc.tuple(
    fc.integer({ min: 1, max: 1_000_000 }),
    fc.integer({ min: 1, max: 1_000_000 }),
  );
  it("property: whoever changes money never gains by the rounding", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1_000_000_000 }),
        rate,
        rate,
        (n, a, b) => {
          const up = convert(n, a, b, "up");
          const down = convert(n, a, b, "down");
          if (!Number.isFinite(up)) return;
          // n × (a1/a0) × (b0/b1), exactly
          const exact = (BigInt(n) * BigInt(a[1]) * BigInt(b[0])) as bigint;
          const den = BigInt(a[0]) * BigInt(b[1]);
          expect(BigInt(up) * den >= exact).toBe(true);
          expect(BigInt(down) * den <= exact).toBe(true);
          expect(up - down).toBeLessThanOrEqual(1);
        },
      ),
    );
    expect(convert(22, [1, 1], [4, 5], "up")).toBe(18);
    expect(convert(22, [1, 1], [4, 5], "down")).toBe(17);
  });
  it("the rate is the pack's, shifted by the engine state's per mille off it", () => {
    expect(rateOf(DEFAULT_PACK, defaultEngine, "ring")).toEqual([4, 5]);
    expect(rateOf(DEFAULT_PACK, defaultEngine, "mark")).toEqual([1, 1]);
    const shifted = parseEngine({ ...defaultEngine, shifts: { ring: 100 } });
    // 4 chips were worth 5 bits; 10% more: 8 chips are worth 11 bits, in lowest terms
    expect(shifted && rateOf(DEFAULT_PACK, shifted, "ring")).toEqual([8, 11]);
    // with the module off, the pack's rate stands, its shift kept
    expect(shifted && rateOf(DEFAULT_PACK, shifted, "ring", false)).toEqual([
      4, 5,
    ]);
    // the base never shifts, and a shift off the cap or of 0 is no state
    expect(shifted && rateOf(DEFAULT_PACK, shifted, "mark")).toEqual([1, 1]);
    expect(parseEngine({ ...defaultEngine, shifts: { ring: 901 } })).toBeNull();
    expect(parseEngine({ ...defaultEngine, shifts: { ring: 0 } })).toBeNull();
    // an older state.json's absolute rates are no longer read: the pack is the source
    const old = parseEngine({ ...defaultEngine, rates: { ring: [1, 2] } });
    expect(old && rateOf(DEFAULT_PACK, old, "ring")).toEqual([4, 5]);
  });
});
