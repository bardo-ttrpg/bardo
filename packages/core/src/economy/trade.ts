import { madeId, slugify } from "../campaign/path.ts";
import { MAX_COUNTER } from "../commands/counter.ts";
import { splitId } from "../commands/give.ts";
import { engineOf, type Plan, plan, validLine } from "../commands/plan.ts";
import {
  type EntityHeader,
  MAX_ENTITIES,
  MAX_QUANTITY,
  quantityOf,
  type Scalar,
  serializeEntityFile,
} from "../entity/entityFile.ts";
import { type Refusal, refuse } from "../errors.ts";
import { simState } from "../sim/state.ts";
import { setStock, tradeLot } from "../sim/stock.ts";
import { simTuning } from "../sim/tuning.ts";
import type { EngineState } from "../state.ts";
import type { CalendarDef } from "../time/calendar.ts";
import { type EconomyProfile, tradeQuote } from "../world/economy.ts";
import { type Canon, pairKey } from "../world/geography.ts";
import { currenciesOf, goodNames, type WorldPack } from "../world/pack.ts";
import {
  perceiversOfAny,
  placeOf,
  presentAt,
  together,
} from "../world/perception.ts";
import {
  priceCurve,
  pricesAt,
  regionOfPlace,
  type WorldData,
} from "../world/view.ts";
import { standingAt } from "../world/whereabouts.ts";
import type { GeographyDoc } from "../world/worldFiles.ts";
import type { CommitContext, Entity } from "../world.ts";
import {
  amountText,
  type Currency,
  convert,
  moneyText,
  packRate,
  parseAmount,
  purseKey,
  type Rate,
} from "./currency.ts";

/** The fact a bought stack keeps its good in: what grows it, and what a market buys it as. */
export const GOOD_KEY = "good";

const isPerson = (e: Entity | undefined): e is Entity =>
  e !== undefined && (e.header.kind === "character" || e.header.kind === "npc");

/** A currency of the pack by id, or null. */
export const currencyIn = (pack: WorldPack, id: string): Currency | null =>
  currenciesOf(pack).find((c) => c.id === id) ?? null;

/**
 * A currency's exchange rate now: the pack's (the base's [1, 1]), shifted by the engine state's
 * per mille off it (the world's drift, module simulation): a shift of +20 makes its coins worth
 * 2% more of the base.
 */
export function rateOf(
  pack: WorldPack,
  engine: EngineState,
  id: string,
  /** The simulation module is on: its drift counts. Off, the pack's rates stand (its shifts are kept). */
  simulating = true,
): Rate {
  const base = currenciesOf(pack)[0];
  if (base?.id === id) return [1, 1];
  const c = currencyIn(pack, id);
  const [a, b] = c ? packRate(c) : [1, 1];
  const shift = simulating ? (engine.shifts?.[id] ?? 0) : 0;
  if (shift === 0) return [a, b];
  // in lowest terms, so the exchange line reads as a rate, not a thousandfold one
  const x = a * 1000;
  const y = b * (1000 + shift);
  const g = gcd(x, y);
  return [x / g, y / g];
}

const gcd = (x: number, y: number): number => (y === 0 ? x : gcd(y, x % y));

/**
 * The currency a market (a place) trades in: its people's (the place's `people` fact), else its
 * region's (the pack's regionCurrencies), else the base.
 */
export function marketCurrency(
  pack: WorldPack,
  world: WorldData | null,
  place: Entity | undefined,
  /**
   * The place's `people` as the one who reads it knows it (believedFacts): a view, or a party
   * character who trades there, never reads a --gm or secret change to it (review m13 fixes 1
   * P2-B). Absent: the truth, the GM's.
   */
  believed?: { readonly people: Scalar | undefined },
): Currency {
  const all = currenciesOf(pack);
  const base = all[0] as Currency;
  const people =
    believed === undefined ? place?.header.facts.people : believed.people;
  const byPeople =
    typeof people === "string" && pack.peoples
      ? Object.hasOwn(pack.peoples, people)
        ? pack.peoples[people]?.currency
        : undefined
      : undefined;
  const region = place && world ? regionOfPlace(world, place.header.id) : null;
  const byRegion =
    region !== null && pack.regionCurrencies
      ? Object.hasOwn(pack.regionCurrencies, region)
        ? pack.regionCurrencies[region]
        : undefined
      : undefined;
  return (
    all.find((c) => c.id === byPeople) ??
    all.find((c) => c.id === byRegion) ??
    base
  );
}

/** The world map as the route finder reads it. */
export const canonOf = (doc: GeographyDoc): Canon => ({
  places: Object.fromEntries(doc.places.map((p) => [p.id, { ...p }])),
  links: Object.fromEntries(
    doc.routes.map((r) => [pairKey(r.a, r.b), { id: pairKey(r.a, r.b), ...r }]),
  ),
  noLink: [],
});

/** What a market sells: a hamlet or a village (size 1 or 2) only what it produces; a town and up, every good. */
export const sellsGood = (profile: EconomyProfile, good: string) =>
  profile.size >= 3 || profile.produces.includes(good);

/** Each good's quote between two markets: buy here, carry it the route's stages, sell there. */
export const quotesBetween = (
  doc: GeographyDoc,
  from: EconomyProfile,
  to: EconomyProfile,
  pack: WorldPack,
) =>
  goodNames(pack).flatMap((g) => {
    const q = tradeQuote(canonOf(doc), from, to, g, pack);
    return q === null ? [] : [q];
  });

/** A purse's amount of a currency (the counter purse.<currency>), 0 when it holds none. */
export const purseOf = (e: Entity, currency: string) =>
  e.header.counters[purseKey(currency)] ?? 0;

/**
 * NOT_ENOUGH_MONEY. The gap shows only for a purse that is the party's (a party character's), or
 * in the GM's reply (--gm-reply): an NPC's purse is the GM's, so a refusal never prints what
 * they hold (review m13 P2-3).
 */
const notEnough = (
  who: Entity,
  need: number,
  have: number,
  c: Currency,
  shows: boolean,
) =>
  shows
    ? refuse(
        "NOT_ENOUGH_MONEY",
        `${who.header.id} holds ${moneyText(have, c)}, ${amountText(need - have, c)} short of ${amountText(need, c)}.`,
      )
    : refuse(
        "NOT_ENOUGH_MONEY",
        `${who.header.id}'s purse does not hold ${amountText(need, c)} (${c.name}).`,
        `bardo purse ${who.header.id} --gm shows it (never to the player).`,
      );

/** One purse counter an event changed. */
export interface PurseChange {
  readonly id: string;
  readonly name: string;
  readonly before: number | null;
  readonly after: number;
}

export interface PayInput {
  readonly from: string;
  readonly to: string;
  readonly amount: string;
  readonly currency: string;
  readonly force: boolean;
  readonly reason: string | null;
}

export interface PayOutput {
  readonly from: string;
  readonly to: string;
  readonly currency: string;
  readonly amount: number;
  readonly witnesses: readonly string[];
}

/**
 * `bardo pay`: money moves from one purse to another, both in one event (as a give moves a
 * thing). Payer and payee stand together, unless --force with a reason. Those who perceive either
 * see it; the purses are counters, so a party character's are the party's and an NPC's the GM's.
 */
export function decidePay(
  input: PayInput,
  world: {
    readonly entities: ReadonlyMap<string, Entity>;
    readonly calendar?: CalendarDef | null;
    readonly party?: readonly string[];
    /** The GM's reply (--gm-reply): a refusal may say what an NPC holds. */
    readonly gm?: boolean;
    readonly pack: WorldPack;
  },
  ctx: CommitContext,
): Plan<PayOutput> | Refusal {
  const standing = standingAt(
    world.entities,
    world.calendar ?? null,
    ctx.minute,
  );
  const from = standing.get(input.from);
  const to = standing.get(input.to);
  for (const [id, e] of [
    [input.from, from],
    [input.to, to],
  ] as const) {
    if (!e) return refuse("UNKNOWN_ENTITY", `Nothing has the id “${id}”.`);
    if (!isPerson(e))
      return refuse(
        "USAGE",
        `“${id}” is not a character or an NPC: a purse is a person's.`,
      );
  }
  if (!from || !to) return refuse("INTERNAL");
  if (from.header.id === to.header.id)
    return refuse("USAGE", "Someone cannot pay themselves.");
  const c = currencyIn(world.pack, input.currency);
  if (!c)
    return refuse(
      "UNKNOWN_CURRENCY",
      `The world pack names no currency “${input.currency}”: ${currenciesOf(
        world.pack,
      )
        .map((x) => x.id)
        .join(", ")}.`,
    );
  const amount = parseAmount(input.amount, c);
  if (amount === null || amount < 1)
    return refuse(
      "BAD_AMOUNT",
      `“${input.amount}” is no amount of ${c.name}: a whole number of its smallest coin, or its coins (${c.coins.map((k) => `${k.id} ${k.name}`).join(", ")}).`,
    );
  if (input.reason !== null && !validLine(input.reason, 200))
    return refuse(
      "BAD_TEXT",
      "--reason must be one line of up to 200 characters.",
    );
  if (input.force && input.reason === null)
    return refuse("REASON_REQUIRED", "--force needs --reason.");
  if (!input.force && !together(from, to, standing))
    return refuse(
      "NOT_TOGETHER",
      "The payer and the payee are not at the same place.",
      'Move them together first, or use --force --reason "<why>" for story fiat.',
    );
  const key = purseKey(c.id);
  const have = purseOf(from, c.id);
  if (have < amount)
    return notEnough(
      from,
      amount,
      have,
      c,
      world.gm === true || (world.party ?? []).includes(from.header.id),
    );
  const got = purseOf(to, c.id);
  if (got + amount > MAX_COUNTER)
    return refuse(
      "USAGE",
      "A purse holds at most 1,000,000,000 of a currency.",
    );
  const counters: PurseChange[] = [
    {
      id: from.header.id,
      name: key,
      before: from.header.counters[key] ?? null,
      after: have - amount,
    },
    {
      id: to.header.id,
      name: key,
      before: to.header.counters[key] ?? null,
      after: got + amount,
    },
  ];
  const party_ = world.party ?? [];
  const witnesses = perceiversOfAny([from, to], standing, party_);
  // a far payer or payee is someone to those who see only the other (as a forced give's far giver)
  const payerSeen = perceiversOfAny([from], standing, party_);
  const payeeSeen = perceiversOfAny([to], standing, party_);
  const write = (e: Entity, after: number) => ({
    path: e.path,
    content: serializeEntityFile(
      { ...e.header, counters: { ...e.header.counters, [key]: after } },
      e.body,
    ),
  });
  const party = (world.party ?? []).filter(
    (p) => p === from.header.id || p === to.header.id,
  );
  return plan({
    command: "pay",
    summary: `${from.header.name} paid ${to.header.name} ${moneyText(amount, c)}${input.force ? " [forced]" : ""}${input.reason ? ` (${input.reason})` : ""}`,
    data: {
      from: from.header.id,
      to: to.header.id,
      currency: c.id,
      amount,
      money: moneyText(amount, c),
      counters,
      party,
      witnesses,
      payerSeen,
      payeeSeen,
      reason: input.reason,
      ...(input.force ? { forced: true } : {}),
    },
    changes: [write(from, have - amount), write(to, got + amount)],
    output: {
      from: from.header.id,
      to: to.header.id,
      currency: c.id,
      amount,
      witnesses,
    },
  });
}

export interface TradeInput {
  readonly op: "buy" | "sell";
  readonly who: string;
  /** A good of the pack, or (selling) a thing the seller carries in hand. */
  readonly good: string;
  readonly qty: number;
  /** The market: a settlement of the seeded world; default where the trader stands. */
  readonly at: string | null;
  /** The price of one, haggled or set by the GM, in `in` (or the market's currency). */
  readonly price: string | null;
  /** The currency the trader pays or is paid in; default the market's. */
  readonly in: string | null;
}

export interface TradeOutput {
  readonly op: "buy" | "sell";
  readonly who: string;
  readonly id: string;
  readonly good: string;
  readonly qty: number;
  /** The price of one and of all, in the market's currency. */
  readonly unit: number;
  readonly total: number;
  readonly currency: string;
  /** What changed hands, in the currency paid in. */
  readonly paid: number;
  readonly paidIn: string;
  readonly market: string | null;
  readonly stackNow: number;
  readonly witnesses: readonly string[];
}

/**
 * What a market asks for (`buy`) or pays for (`sell`) `qty` of a good at `minute`: the first unit
 * and the whole lot, in its currency; null when it prices no such good. While the world simulates,
 * each one is priced along the stock it moves, unit by unit on the one curve (the one between
 * stock s and s-1 at the price of s-1, both ways), and a market pays less than it asks: so no
 * sequence of buying and selling, whatever the lots, makes money without time passing (review m16
 * P2-1, round 2 P2-B). The trade planner (market --to) quotes with it too (#76).
 */
export function marketLot(
  world: { readonly pack: WorldPack; readonly world: WorldData | null },
  engine: EngineState,
  marketId: string,
  good: string,
  qty: number,
  op: "buy" | "sell",
  minute: number,
): { readonly first: number; readonly total: number } | null {
  if (world.world === null) return null;
  const curve =
    world.world.stock !== undefined
      ? priceCurve(
          { ...world.world, stock: engine.sim?.stock ?? {} },
          marketId,
          minute,
          good,
        )
      : null;
  if (curve) {
    const off = engine.sim?.stock?.[marketId]?.[good] ?? 0;
    return tradeLot(
      curve,
      off,
      qty,
      op,
      simTuning(world.pack.simulation).sellMargin,
    );
  }
  const price = pricesAt(world.world, marketId, minute)?.find(
    (x) => x.good === good,
  )?.price;
  return price === undefined ? null : { first: price, total: price * qty };
}

/**
 * `bardo buy` and `bardo sell`: one event that moves money and goods together, so undo restores
 * both. The price of one is the market's today (world module: its settlement's economy, season,
 * offscreen events and festival, world/view.ts pricesAt) in the market's currency, or `--price`;
 * without a market, `--price` is required. Paid in another currency, it converts at the rates:
 * rounded up for what a buyer pays, down for what a seller is paid. Buying grows the buyer's
 * stack of the good, or makes one; selling takes from the seller's, and a stack sold whole lies
 * in no place (the market has it).
 */
export function decideTrade(
  input: TradeInput,
  world: {
    readonly entities: ReadonlyMap<string, Entity>;
    readonly paths: ReadonlySet<string>;
    readonly calendar?: CalendarDef | null;
    readonly party?: readonly string[];
    /** The GM's reply (--gm-reply): a refusal may say what an NPC holds. */
    readonly gm?: boolean;
    readonly pack: WorldPack;
    /** The world data while the world module is on and the world is seeded; else null. */
    readonly world: WorldData | null;
    readonly engine: EngineState;
    /** A place's `people` as a party character believes it (believedFacts). */
    readonly believedPeople?: (
      place: Entity,
      who: string,
    ) => Scalar | undefined;
  },
  ctx: CommitContext,
): Plan<TradeOutput> | Refusal {
  const standing = standingAt(
    world.entities,
    world.calendar ?? null,
    ctx.minute,
  );
  const who = standing.get(input.who);
  if (!who)
    return refuse("UNKNOWN_ENTITY", `Nothing has the id “${input.who}”.`);
  if (!isPerson(who))
    return refuse("USAGE", `“${input.who}” is not a character or an NPC.`);
  if (
    !Number.isSafeInteger(input.qty) ||
    input.qty < 1 ||
    input.qty > MAX_QUANTITY
  )
    return refuse(
      "USAGE",
      `--qty takes a whole number from 1 to ${MAX_QUANTITY}.`,
    );
  const here = placeOf(who, standing);
  const marketId = input.at ?? here;
  const place = marketId === null ? undefined : standing.get(marketId);
  if (input.at !== null && place?.header.kind !== "place")
    return refuse("UNKNOWN_ENTITY", `No place has the id “${input.at}”.`);
  if (input.at !== null && input.at !== here)
    return refuse(
      "NOT_TOGETHER",
      `${who.header.id} is not at ${input.at}.`,
      "Move them there first: a trade is made at the market.",
    );
  const profile =
    marketId !== null
      ? (world.world?.markets ?? []).find((m) => m.settlementId === marketId)
      : undefined;
  const market = world.world !== null && profile !== undefined ? profile : null;
  // the stack: the good the buyer gets, or the thing the seller gives up
  const stackOf = (good: string) =>
    [...world.entities.values()].find(
      (e) =>
        e.header.kind === "thing" &&
        e.header.at === who.header.id &&
        e.header.facts[GOOD_KEY] === good &&
        e.header.shownAs === undefined &&
        e.header.capacity === undefined &&
        e.header.equipped === undefined &&
        Object.keys(e.header.secret).length === 0,
    );
  const sold =
    input.op === "sell"
      ? (() => {
          const t = world.entities.get(input.good);
          return t?.header.kind === "thing" && t.header.at === who.header.id
            ? t
            : stackOf(input.good);
        })()
      : undefined;
  if (input.op === "sell" && !sold)
    return refuse(
      "NOT_CARRIED",
      `${who.header.id} carries no ${input.good} in hand.`,
    );
  const good =
    input.op === "buy"
      ? input.good.trim()
      : String(sold?.header.facts[GOOD_KEY] ?? sold?.header.id ?? input.good);
  if (input.op === "buy" && (!validLine(good, 30) || good === ""))
    return refuse("BAD_TEXT", "A good is one line of up to 30 characters.");
  if (sold && input.qty > quantityOf(sold.header))
    return refuse(
      "USAGE",
      `${sold.header.id} is ${quantityOf(sold.header) === 1 ? "a single thing" : `a stack of ${quantityOf(sold.header)}`}.`,
    );
  // the market's currency, and the currency the trader pays in
  // the market's currency as the trader knows it: a party character never trades by a truth it
  // never saw (review m13 fixes 1 P2-B)
  const marketC = marketCurrency(
    world.pack,
    world.world,
    place,
    place && world.believedPeople && (world.party ?? []).includes(who.header.id)
      ? { people: world.believedPeople(place, who.header.id) }
      : undefined,
  );
  const paidC = input.in === null ? marketC : currencyIn(world.pack, input.in);
  if (!paidC)
    return refuse(
      "UNKNOWN_CURRENCY",
      `The world pack names no currency “${input.in}”: ${currenciesOf(
        world.pack,
      )
        .map((x) => x.id)
        .join(", ")}.`,
    );
  let unit: number;
  /** What the whole lot costs on the stock curve, while the world simulates. */
  let lotTotal: number | null = null;
  if (input.price !== null) {
    // a price given is in the currency paid in
    const p = parseAmount(input.price, paidC);
    if (p === null || p < 0)
      return refuse(
        "BAD_AMOUNT",
        `“${input.price}” is no amount of ${paidC.name}: a whole number of its smallest coin, or its coins (${paidC.coins.map((k) => `${k.id} ${k.name}`).join(", ")}).`,
      );
    unit = p;
  } else {
    if (market === null)
      return world.world === null
        ? refuse(
            "PRICE_REQUIRED",
            "There is no market price without the world module's seeded world: give the price with --price <amount>.",
          )
        : refuse(
            "NO_MARKET",
            `${marketId ?? "Nowhere"} is no market of the seeded world.`,
            "Trade at a settlement's market, or give the price with --price <amount>.",
          );
    if (!goodNames(world.pack).includes(good))
      return input.op === "buy"
        ? refuse(
            "NOT_SOLD_HERE",
            `No market sells “${good}”: it is no good of the world pack.`,
          )
        : refuse(
            "PRICE_REQUIRED",
            `${sold?.header.id} is no good of the world pack: give the price with --price <amount>.`,
          );
    if (input.op === "buy" && !sellsGood(market, good))
      return refuse(
        "NOT_SOLD_HERE",
        `The market at ${marketId} has no ${good}: it sells only what it produces (${market.produces.join(", ")}).`,
      );
    const lot = marketLot(
      world,
      engineOf(ctx),
      market.settlementId,
      good,
      input.qty,
      input.op,
      ctx.minute,
    );
    unit = lot?.first ?? 0;
    lotTotal = lot?.total ?? null;
  }
  // a market price is in the market's currency; a given one in the currency paid in
  const priceC = input.price !== null ? paidC : marketC;
  const total = lotTotal ?? unit * input.qty;
  // the world's drift counts while it simulates (a seeded world with the module on: stock set)
  const simulatingNow = world.world?.stock !== undefined;
  const rates = {
    price: rateOf(world.pack, world.engine, priceC.id, simulatingNow),
    paid: rateOf(world.pack, world.engine, paidC.id, simulatingNow),
  };
  const paid =
    priceC.id === paidC.id
      ? total
      : convert(
          total,
          rates.price,
          rates.paid,
          input.op === "buy" ? "up" : "down",
        );
  if (paid > MAX_COUNTER || total > MAX_COUNTER)
    return refuse("USAGE", "That trade is more than a purse can hold.");
  const key = purseKey(paidC.id);
  const have = purseOf(who, paidC.id);
  if (input.op === "buy" && have < paid)
    return notEnough(
      who,
      paid,
      have,
      paidC,
      world.gm === true || (world.party ?? []).includes(who.header.id),
    );
  const purseAfter = input.op === "buy" ? have - paid : have + paid;
  if (purseAfter > MAX_COUNTER)
    return refuse(
      "USAGE",
      "A purse holds at most 1,000,000,000 of a currency.",
    );
  // the goods
  const changes: { path: string; content: string }[] = [];
  let thingId: string;
  let stackNow: number;
  let created = false;
  if (input.op === "buy") {
    const stack = stackOf(good);
    if (stack) {
      stackNow = quantityOf(stack.header) + input.qty;
      if (stackNow > MAX_QUANTITY)
        return refuse("USAGE", "A stack holds at most 1,000,000.");
      thingId = stack.header.id;
      changes.push({
        path: stack.path,
        content: serializeEntityFile(
          { ...stack.header, quantity: stackNow },
          stack.body,
        ),
      });
    } else {
      if (world.entities.size >= MAX_ENTITIES)
        return refuse("TOO_MANY_ENTITIES");
      const id = splitId(
        slugify(good) ?? "goods",
        ctx.seq,
        world.entities,
        world.paths,
      );
      if (id === null)
        return refuse(
          "ID_TAKEN",
          `The id ${madeId(slugify(good) ?? "goods", ctx.seq)} is held by a file made by hand.`,
        );
      thingId = id;
      stackNow = input.qty;
      created = true;
      const header: EntityHeader = {
        kind: "thing",
        id,
        name: good.charAt(0).toUpperCase() + good.slice(1),
        at: who.header.id,
        ...(input.qty > 1 ? { quantity: input.qty } : {}),
        exits: [],
        facts: { [GOOD_KEY]: good },
        counters: {},
        conditions: [],
        managed: {},
        secret: {},
        extra: [],
      };
      changes.push({
        path: `things/${id}.md`,
        content: serializeEntityFile(header, ""),
      });
    }
  } else {
    const t = sold as Entity;
    thingId = t.header.id;
    stackNow = quantityOf(t.header) - input.qty;
    const { equipped: _worn, ...unworn } = t.header;
    changes.push({
      path: t.path,
      content: serializeEntityFile(
        stackNow === 0
          ? { ...unworn, at: null }
          : { ...t.header, quantity: stackNow },
        t.body,
      ),
    });
  }
  changes.push({
    path: who.path,
    content: serializeEntityFile(
      {
        ...who.header,
        counters: { ...who.header.counters, [key]: purseAfter },
      },
      who.body,
    ),
  });
  const witnesses = presentAt(
    who,
    world.entities,
    world.calendar ?? null,
    ctx.minute,
    world.party ?? [],
  );
  const what = `${input.qty} × ${good}`;
  const atText = place && market !== null ? ` at ${place.header.name}` : "";
  const conv =
    priceC.id === paidC.id
      ? ""
      : `, ${input.op === "buy" ? "paid" : "paid in"} ${moneyText(paid, paidC)}`;
  const summary = `${who.header.name} ${input.op === "buy" ? "bought" : "sold"} ${what} for ${moneyText(total, priceC)}${atText}${conv}`;
  // while the world simulates, a trade at a market moves its stock: its prices follow
  const traded =
    world.world?.stock !== undefined &&
    market !== null &&
    goodNames(world.pack).includes(good)
      ? tradedStock(
          engineOf(ctx),
          market.settlementId,
          good,
          input.op === "buy" ? -input.qty : input.qty,
        )
      : null;
  return plan({
    command: input.op,
    summary,
    data: {
      who: who.header.id,
      id: thingId,
      good,
      qty: input.qty,
      unit,
      total,
      currency: priceC.id,
      paidIn: paidC.id,
      paid,
      ...(priceC.id === paidC.id ? {} : { rates: [rates.price, rates.paid] }),
      price: input.price === null ? "market" : "given",
      // what a player line is built from (registry tradeSeen)
      money: moneyText(total, priceC),
      ...(priceC.id === paidC.id ? {} : { paidMoney: moneyText(paid, paidC) }),
      ...(market !== null && marketId !== null ? { at: marketId } : {}),
      stackNow,
      ...(created ? { created: true } : {}),
      counters: [
        {
          id: who.header.id,
          name: key,
          before: who.header.counters[key] ?? null,
          after: purseAfter,
        },
      ],
      party: (world.party ?? []).includes(who.header.id) ? [who.header.id] : [],
      witnesses,
    },
    changes,
    output: {
      op: input.op,
      who: who.header.id,
      id: thingId,
      good,
      qty: input.qty,
      unit,
      total,
      currency: priceC.id,
      paid,
      paidIn: paidC.id,
      market: market !== null ? marketId : null,
      stackNow,
      witnesses,
    },
    ...(traded ? { state: traded } : {}),
  });
}

/** The engine state with a market's stock of a good moved by `by` (module simulation). */
function tradedStock(
  engine: EngineState,
  market: string,
  good: string,
  by: number,
): EngineState {
  const stock = Object.fromEntries(
    Object.entries(engine.sim?.stock ?? {}).map(([m, g]) => [m, { ...g }]),
  );
  setStock(stock, market, good, (stock[market]?.[good] ?? 0) + by);
  return {
    ...engine,
    sim: simState(stock, engine.sim?.rumours ?? []),
  };
}
