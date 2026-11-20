import { elementAt } from "../guards.ts";
import { materialize, type WorldDna } from "./dna.ts";
import { type Canon, route } from "./geography.ts";
import { basePrice, goodNames, type WorldPack } from "./pack.ts";

export type Good = string;

/** How big a settlement is, from 1 (hamlet) to 5 (city). From 3 up it also trades made goods. */
export type MarketSize = 1 | 2 | 3 | 4 | 5;
export const MARKET_SIZES: readonly MarketSize[] = [1, 2, 3, 4, 5];

export interface EconomyProfile {
  readonly settlementId: string;
  readonly size: MarketSize;
  readonly produces: readonly Good[];
  readonly needs: readonly Good[];
}

export function settlementEconomy(
  dna: WorldDna,
  canon: Canon,
  settlementId: string,
  pack: WorldPack,
  committed: Readonly<Record<string, EconomyProfile>> = {},
) {
  const place = Object.hasOwn(canon.places, settlementId)
    ? canon.places[settlementId]
    : undefined;
  if (place?.kind !== "settlement") return null;
  return materialize(
    dna,
    committed,
    "economy",
    [settlementId],
    (rng): EconomyProfile => {
      const size = elementAt(MARKET_SIZES, rng.int(MARKET_SIZES.length));
      const natural = pack.terrains[place.terrain]?.goods ?? [];
      const pool = [...natural, ...(size >= 3 ? pack.madeGoods : [])];
      const produces = new Set<Good>();
      const want = 1 + rng.int(Math.min(3, new Set(pool).size));
      while (produces.size < want) produces.add(rng.pick(pool));
      const lacking = goodNames(pack).filter((g) => !produces.has(g));
      const needs = new Set<Good>();
      const needCount = Math.min(1 + rng.int(2), lacking.length);
      while (needs.size < needCount) needs.add(rng.pick(lacking));
      return {
        settlementId,
        size,
        produces: [...produces].sort(),
        needs: [...needs].sort(),
      };
    },
  );
}

const marketPercent = (profile: EconomyProfile, good: Good) =>
  profile.produces.includes(good)
    ? 60
    : profile.needs.includes(good)
      ? 150
      : 100;

export function priceAt(
  profile: EconomyProfile,
  good: Good,
  pack: WorldPack,
): number {
  return Math.max(
    1,
    Math.round((basePrice(pack, good) * marketPercent(profile, good)) / 100),
  );
}

export interface TradeQuote {
  readonly good: Good;
  readonly stages: number;
  readonly buy: number;
  readonly sell: number;
  readonly transport: number;
  readonly margin: number;
}

const transportPerStage = (good: Good, pack: WorldPack) =>
  Math.max(1, Math.ceil(basePrice(pack, good) / 20));

export function tradeQuote(
  canon: Canon,
  from: EconomyProfile,
  to: EconomyProfile,
  good: Good,
  pack: WorldPack,
): TradeQuote | null {
  const r = route(canon, from.settlementId, to.settlementId);
  if (!r) return null;
  const buy = priceAt(from, good, pack);
  const sell = priceAt(to, good, pack);
  const transport = r.stages * transportPerStage(good, pack);
  return {
    good,
    stages: r.stages,
    buy,
    sell,
    transport,
    margin: sell - buy - transport,
  };
}

export function seasonPercent(
  good: Good,
  seasonIndex: number,
  seasonCount: number,
  pack: WorldPack,
): 90 | 100 | 115 {
  const slot = goodNames(pack).indexOf(good);
  if (
    slot < 0 ||
    !Number.isInteger(seasonCount) ||
    seasonCount < 2 ||
    !Number.isInteger(seasonIndex) ||
    seasonIndex < 0 ||
    seasonIndex >= seasonCount
  )
    return 100;
  const glut = slot % seasonCount;
  const lean = (glut + Math.floor(seasonCount / 2)) % seasonCount;
  return seasonIndex === glut ? 90 : seasonIndex === lean ? 115 : 100;
}

export const festivalPercent = (
  good: Good,
  festival: boolean,
  pack: WorldPack,
): 100 | 110 => (festival && pack.festivalGoods.includes(good) ? 110 : 100);

export function priceAtSeason(
  profile: EconomyProfile,
  good: Good,
  seasonIndex: number,
  seasonCount: number,
  pack: WorldPack,
): number {
  const seasonal = seasonPercent(good, seasonIndex, seasonCount, pack);
  return Math.max(
    1,
    Math.round(
      (basePrice(pack, good) * marketPercent(profile, good) * seasonal) / 10000,
    ),
  );
}

export function pricesOf(
  profile: EconomyProfile,
  pack: WorldPack,
  opts: {
    readonly season?: { readonly index: number; readonly count: number };
    readonly eventPct?: (good: Good) => number;
    readonly festival?: boolean;
  } = {},
): { good: Good; price: number }[] {
  return goodNames(pack).map((good) => {
    const base = opts.season
      ? priceAtSeason(profile, good, opts.season.index, opts.season.count, pack)
      : priceAt(profile, good, pack);
    const pct = opts.eventPct ? opts.eventPct(good) : 100;
    return {
      good,
      price: Math.max(
        1,
        Math.round(
          (base * pct * festivalPercent(good, opts.festival === true, pack)) /
            10000,
        ),
      ),
    };
  });
}
