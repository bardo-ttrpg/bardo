import type { EconomyProfile, Good } from "../world/economy.ts";
import { goodNames, type WorldPack } from "../world/pack.ts";
import { signText } from "../world/words.ts";
import { timesIn } from "./dice.ts";
import { startRumour } from "./rumours.ts";
import { MAX_STOCK } from "./state.ts";
import { nameOf, type Tick } from "./tick.ts";
import { type SimTuning, simTuning } from "./tuning.ts";

/** The most market checks one tick makes, whatever the number of markets. */
export const MAX_MARKET_CHECKS = 4;
/** The most days of recovery one summed tick works out one by one; it is near the usual by then. */
const MAX_RECOVERY_DAYS = 365;

/** A market's usual stock of a good: what its size, and whether it makes or lacks it, give. */
export const usualStock = (p: EconomyProfile, good: Good) =>
  p.size * (p.produces.includes(good) ? 20 : p.needs.includes(good) ? 5 : 10);

/**
 * The percent of its usual price a good sells at for the stock a market has: its usual stock
 * over what it has, within the pack's caps (priceMin to priceMax). `off` is the stock off its
 * usual (the engine state's, module simulation).
 */
export function stockPercent(
  p: EconomyProfile,
  good: Good,
  off: number,
  tuning: SimTuning,
): number {
  const usual = usualStock(p, good);
  const have = Math.max(1, usual + off);
  return Math.max(
    tuning.priceMin,
    Math.min(tuning.priceMax, Math.round((100 * usual) / have)),
  );
}

/** The tuning a pack gives the stock rules. */
export const stockTuning = (pack: WorldPack) => simTuning(pack.simulation);

/**
 * Stock (the economy module, a seeded world with markets): what a market has off its usual comes
 * back toward it each day (production and demand), and a few markets a day may have a shortage,
 * a glut or a caravan (the old window events, now results), each a notable result and a rumour
 * from that market.
 */
export function stockTick(t: Tick): void {
  const m = t.w.markets;
  if (!m) return;
  const { tuning } = t.w;
  const days = Math.min(t.days, MAX_RECOVERY_DAYS);
  for (const market of Object.keys(t.stock).sort()) {
    const goods = t.stock[market] ?? {};
    for (const good of Object.keys(goods).sort()) {
      let off = goods[good] ?? 0;
      for (let d = 0; d < days && off !== 0 && tuning.recovery > 0; d++) {
        const step = Math.max(
          1,
          Math.floor((Math.abs(off) * tuning.recovery) / 100),
        );
        off = off > 0 ? Math.max(0, off - step) : Math.min(0, off + step);
      }
      if (off === 0) delete goods[good];
      else goods[good] = off;
    }
    if (Object.keys(goods).length === 0) delete t.stock[market];
  }
  const markets = [...m.markets].sort((a, b) =>
    a.settlementId < b.settlementId ? -1 : 1,
  );
  if (markets.length === 0 || tuning.marketEvents === 0) return;
  const checks = Math.min(markets.length, MAX_MARKET_CHECKS);
  // per mille a check finds something, so the markets together keep the pack's rate a day
  const permille = Math.min(
    1000,
    (markets.length * tuning.marketEvents) / checks,
  );
  for (let i = 0; i < checks; i++) {
    const dice = t.dice.for(`market:${i}`);
    if (timesIn(t.days, permille / 10, dice.d100()) < 1) continue;
    const p = dice.pick(markets);
    if (!p) continue;
    const roll = dice.d100();
    const kind = roll <= 33 ? "shortage" : roll <= 66 ? "glut" : "caravan";
    const pool =
      kind === "glut"
        ? p.produces
        : kind === "caravan"
          ? p.needs
          : goodNames(m.pack).filter((g) => !p.produces.includes(g));
    const good = dice.pick([...pool].sort());
    if (good === undefined) continue;
    const usual = usualStock(p, good);
    const off = t.stock[p.settlementId]?.[good] ?? 0;
    const target =
      kind === "shortage"
        ? -Math.round(usual * 0.6)
        : kind === "glut"
          ? usual
          : Math.round(usual / 2);
    // what happens, and its rumour, is the dice's alone; the stock it leaves follows what was there
    // (a shortage never fills a market up), so a trade nobody saw changes no news
    const by =
      kind === "shortage"
        ? Math.min(0, target - off)
        : Math.max(0, target - off);
    setStock(t.stock, p.settlementId, good, off + by);
    const place = nameOf(t.entities, p.settlementId);
    t.add({
      kind,
      text: `${place}: ${signText(kind, good, m.pack)}`,
      notable: true,
      changes:
        by === 0 ? [] : [{ kind: "stock", market: p.settlementId, good, by }],
    });
    startRumour(
      t,
      `They say that at ${t.w.named?.(p.settlementId) ?? "a market"} ${signText(kind, good, m.pack)}.`,
      p.settlementId,
      `market:${t.day}:${p.settlementId}:${kind}:${good}`,
      "market",
    );
  }
}

/**
 * What a lot costs or fetches along a price curve (`price(off)`, the stock off its usual): unit
 * by unit, the one moved between stock s and s-1 priced at `price(s-1)` both ways, a sale paying
 * `sellMargin` percent under, rounded down. So a buy from s to s-q and a sale back from s-q to s
 * cross the same edges, and the sale never fetches more than the buy cost: no round of buying
 * and selling, in any lots, makes money (property in m16-review-2). `first` is the first unit's.
 */
export function tradeLot(
  price: (off: number) => number,
  off: number,
  qty: number,
  op: "buy" | "sell",
  sellMargin: number,
): { readonly first: number; readonly total: number } {
  let total = 0;
  let first = 0;
  for (let i = 0; i < qty; i++) {
    const p =
      op === "buy"
        ? price(off - i - 1)
        : Math.floor((price(off + i) * (100 - sellMargin)) / 100);
    if (i === 0) first = p;
    total += p;
  }
  return { first, total };
}

/** Sets a market's stock off its usual of a good, within the state's bounds (0 leaves it out). */
export function setStock(
  stock: Record<string, Record<string, number>>,
  market: string,
  good: Good,
  off: number,
): void {
  const n = Math.max(-MAX_STOCK, Math.min(MAX_STOCK, off));
  const goods = { ...(stock[market] ?? {}) };
  if (n === 0) delete goods[good];
  else goods[good] = n;
  if (Object.keys(goods).length === 0) delete stock[market];
  else stock[market] = goods;
}
