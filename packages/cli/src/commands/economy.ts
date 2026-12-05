import {
  amountText,
  believedFacts,
  type Claim,
  type Currency,
  clockView,
  convert,
  currenciesOf,
  currencyOfKey,
  decidePay,
  decideTrade,
  defaultEngine,
  type Entity,
  eventContext,
  factHistory,
  knownSets,
  marketCurrency,
  marketLot,
  PURSE_PREFIX,
  parseEngine,
  placeOf,
  pricesAt,
  quotesBetween,
  rateOf,
  rateText,
  seenCounters,
  sellsGood,
  standingAt,
  type WorldData,
} from "@bardo/core";
import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { bardoError } from "../errors.ts";
import { lensOf, lensSource } from "../lens.ts";
import { erased, type Success } from "../output.ts";
import { sightReply } from "./items.ts";
import {
  asFlag,
  calendarOf,
  gmFlag,
  gmMark,
  gmReplyFlag,
  guarded,
  open,
  opt,
  requireModule,
  run,
  sightLogFor,
  viewSpec,
  waitsForSetup,
} from "./shared.ts";
import { loadWorld, packOf } from "./worldLines.ts";

const ECONOMY = "economy";

interface PurseLine {
  readonly currencyId: string;
  readonly currencyName: string;
  readonly purseAmount: number;
  readonly purseText: string;
}
interface PurseShown {
  readonly view: string;
  readonly purseOf: string;
  readonly purseKnown: boolean;
  readonly purseLines: readonly PurseLine[];
}

/** The things a view knows of (commands/known.ts), its sight log, and where its characters stand. */
const viewOf = (input: {
  as: Parameters<typeof viewSpec>[0]["as"];
  gm: boolean;
}) =>
  Effect.gen(function* () {
    const spec = yield* viewSpec(input);
    const store = yield* open;
    yield* requireModule(store, ECONOMY);
    const read = yield* lensSource(store, spec, { gm: "log" });
    const { lens, config, entities, claims } = yield* lensOf(read);
    const { calendar } = yield* calendarOf(store);
    const st = yield* store.state;
    const engine = parseEngine(st) ?? defaultEngine;
    const standing = standingAt(entities, calendar, engine.clock);
    const gm = lens.view === "gm";
    const log = gm ? [] : yield* sightLogFor(store, lens, claims);
    const logs = yield* store.logs;
    const known = gm
      ? new Set(entities.keys())
      : knownSets(
          {
            entities: standing,
            events: logs.events.lines,
            log,
            context: eventContext(
              logs.events.lines,
              claims as readonly Claim[],
            ),
            claims: claims as readonly Claim[],
          },
          lens,
        ).known;
    const pack = yield* packOf(store);
    return {
      logs,
      store,
      lens,
      config,
      entities,
      claims: claims as readonly Claim[],
      standing,
      engine,
      st,
      gm,
      log,
      known,
      pack,
      calendar,
    };
  });

export const purse = Command.make(
  "purse",
  {
    id: Argument.String("character").pipe(
      Argument.withDescription("The character or NPC whose purse to show"),
    ),
    as: asFlag,
    gm: gmFlag,
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const v = yield* viewOf(input);
        const e = v.entities.get(input.id);
        if (
          e === undefined ||
          (e.header.kind !== "character" && e.header.kind !== "npc") ||
          !v.known.has(input.id)
        )
          return yield* bardoError(
            "UNKNOWN_ENTITY",
            `No character or NPC has the id “${input.id}”.`,
          );
        // a purse is counters: a party character's are the party's, as its sight log tells them;
        // an NPC's the GM's
        const mine = v.gm || v.config.party.includes(e.header.id);
        const news = v.gm
          ? new Map<string, number | null>()
          : seenCounters(v.log);
        const prefix = `${e.header.id}#${PURSE_PREFIX}`;
        const amounts = new Map<string, number>();
        if (mine) {
          for (const [k, n] of Object.entries(e.header.counters)) {
            const c = currencyOfKey(k);
            if (c !== null && !news.has(`${e.header.id}#${k}`))
              amounts.set(c, n);
          }
          for (const [k, n] of news)
            if (k.startsWith(prefix)) {
              const c = k.slice(prefix.length);
              if (n === null) amounts.delete(c);
              else amounts.set(c, n);
            }
        }
        const lines = currenciesOf(v.pack).flatMap((c): PurseLine[] => {
          const n = amounts.get(c.id);
          return n === undefined
            ? []
            : [
                {
                  currencyId: c.id,
                  currencyName: c.name,
                  purseAmount: n,
                  purseText: amountText(n, c),
                },
              ];
        });
        const data: PurseShown = {
          view: v.lens.view,
          purseOf: v.lens.display(e.header.id).name,
          purseKnown: mine,
          purseLines: lines,
        };
        const legend = currenciesOf(v.pack)
          .map(
            (c) =>
              `${c.name} [${c.id}]: ${c.coins.map((k) => `${k.id} ${k.name}${k.worth > 1 ? ` = ${k.worth}` : ""}`).join(", ")}`,
          )
          .join("; ");
        return {
          command: "purse",
          revision: v.st.revision,
          warnings: [],
          ...erased<PurseShown>(data, (d) =>
            gmMark(
              d.view,
              [
                !d.purseKnown
                  ? `What ${d.purseOf} holds is not the party's to know.`
                  : d.purseLines.length
                    ? `${d.purseOf}'s purse: ${d.purseLines.map((l) => `${l.purseText} (${l.currencyName})`).join(", ")}.`
                    : `${d.purseOf}'s purse is empty.`,
                `Coins: ${legend}.`,
              ].join("\n"),
            ),
          ),
        } satisfies Success;
      }),
      { gm: input.gm },
    ),
).pipe(
  Command.withDescription(
    "A character's purse, by currency, as the view knows it (the economy module)",
  ),
);

export const pay = Command.make(
  "pay",
  {
    from: Argument.String("from").pipe(Argument.withDescription("Who pays")),
    to: Argument.String("to").pipe(Argument.withDescription("Who is paid")),
    amount: Argument.String("amount").pipe(
      Argument.withDescription(
        "How much: a whole number of the currency's smallest coin, or coins by id (2g5b)",
      ),
    ),
    currency: Argument.String("currency").pipe(
      Argument.withDescription("The currency's id (bardo purse lists them)"),
    ),
    force: Flag.Boolean("force").pipe(
      Flag.withDescription("Story fiat: payer and payee need not be together"),
      Flag.withDefault(false),
    ),
    reason: Flag.String("reason").pipe(
      Flag.withDescription("Why (needed with --force)"),
      Flag.optional,
    ),
    gmReply: gmReplyFlag,
  },
  (input) =>
    guarded(input.gmReply, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        yield* requireModule(store, ECONOMY);
        yield* waitsForSetup(store, "pay");
        const { map } = yield* store.entities;
        const { calendar } = yield* calendarOf(store);
        const { party } = yield* store.config;
        const pack = yield* packOf(store);
        const r = yield* store.commit((ctx) =>
          decidePay(
            {
              from: input.from,
              to: input.to,
              amount: input.amount,
              currency: input.currency,
              force: input.force,
              reason: opt(input.reason),
            },
            { entities: map, calendar, party, pack, gm: lens.kind === "gm" },
            ctx,
          ),
        );
        return yield* sightReply(store, lens, r, "pay", "payLine");
      }),
    ),
).pipe(
  Command.withDescription(
    "Pay money from one purse to another (both in one event, as give moves a thing)",
  ),
);

const trading = (op: "buy" | "sell") =>
  Command.make(
    op,
    {
      who: Argument.String("character").pipe(
        Argument.withDescription(op === "buy" ? "Who buys" : "Who sells"),
      ),
      good: Argument.String("good").pipe(
        Argument.withDescription(
          op === "buy"
            ? "The good, as the world pack names it (or any name, with --price)"
            : "The good, or the id of a thing they carry in hand",
        ),
      ),
      qty: Flag.Int("qty").pipe(
        Flag.withDescription("How many (default 1)"),
        Flag.withDefault(1),
      ),
      at: Flag.String("at").pipe(
        Flag.withDescription(
          "The market: a settlement of the seeded world (default where they stand)",
        ),
        Flag.optional,
      ),
      price: Flag.String("price").pipe(
        Flag.withDescription(
          "The price of one, haggled or set (required without a market), in --in's currency",
        ),
        Flag.optional,
      ),
      in: Flag.String("in").pipe(
        Flag.withDescription(
          "The currency paid in (default the market's): converted at the rate",
        ),
        Flag.optional,
      ),
      gmReply: gmReplyFlag,
    },
    (input) =>
      guarded(input.gmReply, (view) =>
        Effect.gen(function* () {
          const { store, lens } = yield* view;
          yield* requireModule(store, ECONOMY);
          yield* waitsForSetup(store, op);
          const { map, paths } = yield* store.entities;
          const { calendar } = yield* calendarOf(store);
          const { party } = yield* store.config;
          const pack = yield* packOf(store);
          const w = yield* loadWorld(store, store.readRaw, { history: false });
          const engine = parseEngine(yield* store.state) ?? defaultEngine;
          const r = yield* store.commitWitnessed(
            ({ ctx, knowledge, events }) =>
              decideTrade(
                {
                  op,
                  who: input.who,
                  good: input.good,
                  qty: input.qty,
                  at: opt(input.at),
                  price: opt(input.price),
                  in: opt(input.in),
                },
                {
                  entities: map,
                  paths,
                  calendar,
                  party,
                  pack,
                  world: w.broken || w.world.seed === null ? null : w.world,
                  engine,
                  gm: lens.kind === "gm",
                  believedPeople: (place, who) =>
                    believedFacts(
                      place,
                      [who],
                      factHistory(events),
                      knowledge(who).claims,
                    ).people,
                },
                ctx,
              ),
            { events: true },
          );
          return yield* sightReply(store, lens, r, op, "tradeLine");
        }),
      ),
  ).pipe(
    Command.withDescription(
      op === "buy"
        ? "Buy goods at a market's price (or --price), paying from the purse; the goods join the buyer's stack"
        : "Sell goods at a market's price (or --price), paid into the purse",
    ),
  );

export const buy = trading("buy");
export const sell = trading("sell");

interface MarketGood {
  readonly marketGood: string;
  readonly marketPrice: string;
}
interface MarketShown {
  readonly view: string;
  readonly marketList: readonly {
    readonly marketId?: string;
    readonly marketName: string;
    readonly marketCurrency: string;
    readonly marketNow: boolean;
    readonly marketWhen: string;
    readonly marketGoods: readonly MarketGood[];
  }[];
  readonly quoteTo?: readonly string[];
}

/** When a minute was, as a market line reads it: the clock's own words. */
const whenText = (w: WorldData, minute: number) =>
  clockView(minute, w.calendar).text;

export const market = Command.make(
  "market",
  {
    id: Argument.String("settlement").pipe(
      Argument.withDescription(
        "One market (default every market the view knows)",
      ),
      Argument.optional,
    ),
    to: Flag.String("to").pipe(
      Flag.withDescription(
        "Another market: what each good would make carried there (buy here, transport, sell there)",
      ),
      Flag.optional,
    ),
    as: asFlag,
    gm: gmFlag,
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const v = yield* viewOf(input);
        const w = yield* loadWorld(v.store, v.store.readRaw, {
          history: false,
        });
        const world = w.broken || w.world.seed === null ? null : w.world;
        const markets = world?.markets ?? [];
        const minute = v.engine.clock;
        // where the view's characters stand now: today's prices there
        const here = new Set(
          v.lens.viewers.flatMap((id) => {
            const e = v.standing.get(id);
            const p = e ? placeOf(e, v.standing) : null;
            return p === null ? [] : [p];
          }),
        );
        // when the view last saw each market: the latest event it went on that took it there,
        // or the latest thing one of its characters was told of it
        const seen = new Map<string, number>();
        if (!v.gm) {
          for (const s of v.log)
            for (const p of s.sight.visits ?? [])
              seen.set(p, Math.max(seen.get(p) ?? -1, s.minute));
          const at = new Map(v.log.map((s) => [s.seq, s.minute]));
          for (const c of v.claims)
            if (
              v.lens.viewers.includes(c.holder) &&
              !c.gmOnly &&
              c.state !== "forgotten" &&
              // told of the market itself, never of its name alone (review m13 P3-8)
              c.about.kind === "place"
            ) {
              const m = at.get(c.at);
              if (m !== undefined)
                seen.set(c.about.id, Math.max(seen.get(c.about.id) ?? -1, m));
            }
        }
        // while the world simulates, a market's prices move by the world's ticks, which are the GM's
        // until perceived: a player view knows the prices where its characters stand, today, alone
        const simulating = world?.stock !== undefined;
        const knownAt = (id: string): number | null =>
          v.gm || here.has(id)
            ? minute
            : simulating
              ? null
              : (seen.get(id) ?? null);
        const wanted = opt(input.id);
        const list = markets.filter(
          (m) =>
            (wanted === null || m.settlementId === wanted) &&
            v.known.has(m.settlementId) &&
            knownAt(m.settlementId) !== null,
        );
        if (wanted !== null && list.length === 0)
          return yield* bardoError(
            "NO_MARKET",
            `The view knows no market at “${wanted}”.`,
            "A market is a settlement of the seeded world the party has been to, stands at, or was told of.",
          );
        // a market's currency as the view believes its place's people (review m13 fixes 1 P2-B)
        const history = factHistory(v.logs.events.lines);
        const believedOf = (place: Entity | undefined) =>
          v.gm || place === undefined
            ? undefined
            : {
                people: believedFacts(place, v.lens.viewers, history, v.claims)
                  .people,
              };
        const nameOf = (id: string) => v.lens.display(id).name;
        const shown = (m: (typeof markets)[number]) => {
          const at = knownAt(m.settlementId) ?? minute;
          const place: Entity | undefined = v.entities.get(m.settlementId);
          const c = marketCurrency(v.pack, world, place, believedOf(place));
          const prices = world
            ? (pricesAt(world, m.settlementId, at) ?? [])
            : [];
          return {
            ...v.lens.display(m.settlementId),
            marketName: nameOf(m.settlementId),
            marketCurrency: c.name,
            marketNow: at === minute,
            marketWhen: world ? whenText(world, at) : "",
            marketGoods: prices
              .filter((p) => m.size >= 3 || m.produces.includes(p.good))
              .map((p) => ({
                marketGood: p.good,
                marketPrice: amountText(p.price, c),
              })),
          };
        };
        const to = opt(input.to);
        let quoteTo: string[] | undefined;
        if (to !== null && world?.geography) {
          const from = list[0];
          const dest = markets.find(
            (m) =>
              m.settlementId === to && v.known.has(to) && knownAt(to) !== null,
          );
          if (from === undefined || dest === undefined || list.length !== 1)
            return yield* bardoError(
              "NO_MARKET",
              "--to needs one market named, and another the view knows.",
            );
          const c = marketCurrency(
            v.pack,
            world,
            v.entities.get(from.settlementId),
            believedOf(v.entities.get(from.settlementId)),
          );
          // what buy here and sell there would do (#76): today's stock and the sell discount
          const unit = (market: string, good: string, op: "buy" | "sell") =>
            marketLot(
              { pack: v.pack, world },
              v.engine,
              market,
              good,
              1,
              op,
              knownAt(market) ?? minute,
            )?.first;
          // the sale is paid in the destination's currency: shown in the first market's, converted
          // as a trade converts what a seller is paid (rounded down) (PR #90 review)
          const destPlace = v.entities.get(dest.settlementId);
          const dc = marketCurrency(
            v.pack,
            world,
            destPlace,
            believedOf(destPlace),
          );
          const simulatingNow = world.stock !== undefined;
          const inFrom = (amount: number) =>
            dc.id === c.id
              ? amount
              : convert(
                  amount,
                  rateOf(v.pack, v.engine, dc.id, simulatingNow),
                  rateOf(v.pack, v.engine, c.id, simulatingNow),
                  "down",
                );
          quoteTo = quotesBetween(world.geography, from, dest, v.pack)
            // only what the first market sells can be bought there (PR #90 review)
            .filter((q) => sellsGood(from, q.good))
            .map((q) => {
              const buy = unit(from.settlementId, q.good, "buy") ?? q.buy;
              const sell = inFrom(
                unit(dest.settlementId, q.good, "sell") ?? q.sell,
              );
              const margin = sell - buy - q.transport;
              return `${q.good}: buy ${amountText(buy, c)}, carry ${q.stages} stage${q.stages === 1 ? "" : "s"} for ${amountText(q.transport, c)}, sell ${amountText(sell, c)}: ${margin >= 0 ? "makes" : "loses"} ${amountText(Math.abs(margin), c)}`;
            });
        }
        const base = currenciesOf(v.pack)[0] as Currency;
        // the rates drift with the world's ticks: a player view reads them at a market it stands at
        const ratesKnown =
          !simulating || v.gm || list.some((m) => here.has(m.settlementId));
        const rates = (ratesKnown ? currenciesOf(v.pack) : [])
          .slice(1)
          .map(
            (c) =>
              `${c.name}: ${rateText(rateOf(v.pack, v.engine, c.id, simulating), c, base)}`,
          );
        const data: MarketShown = {
          view: v.lens.view,
          marketList: list.map(shown),
          ...(quoteTo ? { quoteTo } : {}),
        };
        return {
          command: "market",
          revision: v.st.revision,
          warnings: [],
          ...erased<MarketShown>(data, (d) =>
            gmMark(
              d.view,
              [
                ...(world === null
                  ? ["No markets: there is no seeded world (the world module)."]
                  : d.marketList.length === 0
                    ? [
                        "No market the view knows: it has been to none, stands at none and was told of none.",
                      ]
                    : d.marketList.map(
                        (m) =>
                          `${m.marketName} (${m.marketCurrency}, ${m.marketNow ? "today" : `as of ${m.marketWhen}`}): ${m.marketGoods.map((g) => `${g.marketGood} ${g.marketPrice}`).join(", ") || "nothing for sale"}`,
                      )),
                ...(d.quoteTo?.length
                  ? [
                      `To ${to ? nameOf(to) : ""}:`,
                      ...d.quoteTo.map((q) => `  ${q}`),
                    ]
                  : []),
                ...(rates.length
                  ? [
                      `Exchange: ${rates.join("; ")} (${base.name} is the base).`,
                    ]
                  : []),
              ].join("\n"),
            ),
          ),
        } satisfies Success;
      }),
      { gm: input.gm },
    ),
).pipe(
  Command.withDescription(
    "The markets the view knows and their prices: today where it stands, as last seen elsewhere (the economy module)",
  ),
);
