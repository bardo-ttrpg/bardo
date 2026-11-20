// keepWorldWords and decidePackUse: a pack chosen after world seed keeps the goods and terrains
// the world's files already name, or is refused (PACK_IN_USE) when it cannot.
import { describe, expect, it } from "vitest";
import {
  DEFAULT_PACK,
  decidePackUse,
  goodsLacking,
  isRefusal,
  keepWorldWords,
  NEUTRAL_PACK,
  parsePack,
  serializeMarkets,
  serializePack,
  type WorldPack,
} from "../src/index.ts";
import { written } from "./helpers.ts";

const withGoods = (p: WorldPack, n: number): WorldPack => ({
  ...p,
  goods: Array.from({ length: n }, (_, i) => ({
    name: `good${i}`,
    price: i + 1,
  })),
  terrains: Object.fromEntries(
    Object.entries(p.terrains).map(([k, t]) => [k, { ...t, goods: ["good0"] }]),
  ),
  madeGoods: [],
  festivalGoods: [],
});

describe("keepWorldWords", () => {
  it("adds the used goods the new pack lacks, at the current pack's prices", () => {
    const r = keepWorldWords(NEUTRAL_PACK, DEFAULT_PACK, {
      goods: ["grain", "salt", "grain"],
      terrains: ["plains"],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.kept).toEqual({ goods: ["grain"], terrains: [] });
    expect(r.pack.goods.slice(0, NEUTRAL_PACK.goods.length)).toEqual(
      NEUTRAL_PACK.goods,
    );
    expect(r.pack.goods.at(-1)).toEqual({ name: "grain", price: 10 });
    expect(goodsLacking(r.pack, [{ produces: ["grain"], needs: [] }])).toEqual(
      [],
    );
  });

  it("carries a used terrain over with its goods and the terrain it settles as", () => {
    const current: WorldPack = {
      ...DEFAULT_PACK,
      goods: [...DEFAULT_PACK.goods, { name: "amber", price: 50 }],
      terrains: {
        ...DEFAULT_PACK.terrains,
        bog: { climate: "mild", goods: ["amber"], settleAs: "fen" },
        fen: { climate: "mild", goods: ["fish"] },
      },
    };
    expect(parsePack(serializePack(current)).ok).toBe(true);
    const r = keepWorldWords(NEUTRAL_PACK, current, {
      goods: [],
      terrains: ["bog", "nowhere"],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.kept).toEqual({ goods: ["amber"], terrains: ["bog", "fen"] });
    expect(r.pack.terrains.bog).toEqual(current.terrains.bog);
  });

  it("reports a used good no pack holds as missing", () => {
    const r = keepWorldWords(NEUTRAL_PACK, null, {
      goods: ["grain", "food"],
      terrains: [],
    });
    expect(r).toEqual({ ok: false, missing: ["grain"] });
  });

  it("fails with schema issues when the result would hold more than 32 goods", () => {
    const r = keepWorldWords(
      withGoods(NEUTRAL_PACK, 30),
      withGoods(DEFAULT_PACK, 32),
      { goods: ["good30", "good31", "good0"], terrains: [] },
    );
    // the two packs name the same goods good0..good29, so only two are kept: that fits
    expect(r.ok).toBe(true);
    const full = keepWorldWords(
      withGoods(NEUTRAL_PACK, 32),
      { ...DEFAULT_PACK, goods: [{ name: "extra", price: 3 }] },
      { goods: ["extra"], terrains: [] },
    );
    expect(full.ok).toBe(false);
    expect("issues" in full && full.issues[0]).toEqual({
      at: "goods",
      message: "must be a list of 1 to 32 goods",
    });
  });
});

describe("decidePackUse", () => {
  const markets = serializeMarkets([
    { settlementId: "a-123456", size: 2, produces: ["grain"], needs: ["ore"] },
  ]);

  it("with no world, copies the built-in pack as it is", () => {
    const p = decidePackUse("neutral", {
      packText: null,
      marketsText: null,
      geographyText: null,
    });
    expect(isRefusal(p)).toBe(false);
    if (isRefusal(p)) return;
    expect(written(p.changes[0])).toBe(serializePack(NEUTRAL_PACK));
    expect(p.output).toMatchObject({ kept: { goods: [], terrains: [] } });
  });

  it("keeps the goods the markets name", () => {
    const p = decidePackUse("neutral", {
      packText: null,
      marketsText: markets,
      geographyText: null,
    });
    expect(isRefusal(p)).toBe(false);
    if (isRefusal(p)) return;
    expect(p.output).toMatchObject({
      kept: { goods: ["grain", "ore"], terrains: [] },
    });
    expect(p.summary).toBe("World pack: neutral (keeps grain, ore)");
  });

  it("refuses PACK_IN_USE when the current pack does not read", () => {
    const p = decidePackUse("neutral", {
      packText: "{",
      marketsText: markets,
      geographyText: null,
    });
    expect(isRefusal(p) && p.code).toBe("PACK_IN_USE");
    expect(isRefusal(p) && p.message).toMatch(/grain, ore/);
    // the default pack needs nothing kept, so it repairs the file
    expect(
      isRefusal(
        decidePackUse("default", {
          packText: "{",
          marketsText: markets,
          geographyText: null,
        }),
      ),
    ).toBe(false);
  });

  it("refuses PACK_IN_USE when the kept goods do not fit", () => {
    const current = serializePack(withGoods(DEFAULT_PACK, 32));
    const many = serializeMarkets(
      Array.from({ length: 30 }, (_, i) => ({
        settlementId: `s-${String(i).padStart(6, "0")}`,
        size: 1,
        produces: [`good${i}`],
        needs: [],
      })),
    );
    const p = decidePackUse("neutral", {
      packText: current,
      marketsText: many,
      geographyText: null,
    });
    expect(isRefusal(p) && p.code).toBe("PACK_IN_USE");
    expect(isRefusal(p) && p.message).toMatch(
      /goods must be a list of 1 to 32/,
    );
  });
});
