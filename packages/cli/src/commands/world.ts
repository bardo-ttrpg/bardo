import { randomBytes } from "node:crypto";
import {
  CALENDAR_PATH,
  clockView,
  dateFacts,
  decidePackUse,
  decideRoutine,
  decideWorldNpc,
  decideWorldSeed,
  defaultEngine,
  engineOf,
  faithsAt,
  GEOGRAPHY_PATH,
  gmReport,
  HISTORY_PATH,
  isModuleOn,
  isRefusal,
  MARKETS_PATH,
  offscreenAt,
  PACK_PATH,
  type PackUseOutput,
  parseEngine,
  type RealmReport,
  type RoutineView,
  readCalendar,
  routineView,
  type SeedOutput,
  standingAt,
  visitedPlaces,
  wayFor,
} from "@bardo/core";
import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { bardoError } from "../errors.ts";
import {
  anyShown,
  calendarOf,
  committed,
  gmFlag,
  guarded,
  many,
  open,
  opt,
  requireModule,
  run,
  type Shown,
  splitList,
} from "./shared.ts";
import { worldLogCommand } from "./simulation.ts";
import {
  loadWorld,
  placesOf,
  worldLinesAt,
  worldLineText,
} from "./worldLines.ts";

const worldShow = (gm: boolean) =>
  guarded(gm, (view) =>
    Effect.gen(function* () {
      const { store, lens } = yield* view;
      yield* requireModule(store, "world");
      const config = yield* store.config;
      const { map } = yield* store.entities;
      const w = yield* loadWorld(store, store.readRaw, { history: gm });
      const st = yield* store.state;
      const engine = parseEngine(st) ?? defaultEngine;
      const { clock } = engine;
      const calendar = w.world.calendar;
      // the GM's date reads every faith's feast; the party's, the feasts of the faiths practised
      // where it stands and at the holy places it has been (review m17 P2-3)
      const dateFor = (faiths: ReadonlySet<string> | null) => ({
        clock: clockView(clock, calendar),
        ...dateFacts(w.world, clock, faiths),
      });
      const date = dateFor(gm ? null : new Set());
      const viewName = gm ? "gm" : "party";
      if (w.world.seed === null || w.broken) {
        const data = { view: viewName, world: false, date };
        return anyShown({
          command: "world",
          revision: st.revision,
          data,
          warnings: w.warnings,
          text: (d) =>
            `It is ${d.date.clock.text}. This campaign has no generated world${w.broken ? " that reads" : ""} (bardo world seed makes one, only when the player wants it).`,
        } satisfies Shown<typeof data>);
      }
      const standing = standingAt(map, calendar, clock);
      const here = placesOf(config.party, standing);
      const places = worldLinesAt(
        w,
        standing,
        here,
        clock,
        lens,
        engine.weather,
        isModuleOn(config, "exploration"),
      );
      const visited = visitedPlaces(
        (yield* store.logs).events.lines,
        config.party,
      );
      for (const p of here) visited.add(p);
      const partyDate = gm ? date : dateFor(faithsAt(w.world, here, visited));
      const news = offscreenAt(w.world, clock, visited).map((e) => ({
        place: lens.display(e.place),
        text: e.text,
        good: e.good,
        window: e.window,
      }));
      if (!gm) {
        const data = {
          view: "party",
          world: true,
          date: partyDate,
          places,
          events: news,
        };
        return anyShown({
          command: "world",
          revision: st.revision,
          data,
          warnings: w.warnings,
          text: (d) =>
            [
              `It is ${d.date.clock.text}.${d.date.moon ? ` ${d.date.moons.length > 1 ? "The moons" : "The moon"}: ${d.date.moon}.` : ""}${d.date.nextFestival ? ` Next festival: ${d.date.nextFestival.name}, in ${d.date.nextFestival.daysUntil} day(s).` : ""}`,
              ...d.places.map(worldLineText),
              ...(d.events.length
                ? [
                    "Recent news from places the party has been:",
                    ...d.events.map((e) => `- ${e.place.name}: ${e.text}`),
                  ]
                : []),
            ].join("\n"),
        } satisfies Shown<typeof data>);
      }
      const report = gmReport(w.world, map, here, clock, engine.weather);
      const nameOf = (id: string | null) =>
        id === null
          ? null
          : (map.get(id)?.header.name ??
            w.world.geography?.places.find((p) => p.id === id)?.name ??
            id);
      const data = {
        view: "gm",
        world: true,
        date,
        places,
        ...report,
        npcs: report.npcs.map((n) => ({
          ...n,
          name: nameOf(n.id),
        })),
      };
      return anyShown({
        command: "world",
        revision: st.revision,
        data,
        warnings: w.warnings,
        text: (d) =>
          [
            `It is ${d.date.clock.text}.${d.date.season ? ` Season: ${d.date.season}.` : ""}${d.date.moon ? ` Moon: ${d.date.moon}.` : ""}${d.date.festival ? ` Festival: ${d.date.festival}.` : ""}${d.date.nextFestival ? ` Next festival: ${d.date.nextFestival.name} in ${d.date.nextFestival.daysUntil} day(s).` : ""}`,
            ...d.places.map(worldLineText),
            "",
            "Regions:",
            ...d.regions.flatMap((r) => [
              `- ${r.name} [${r.id}] (${r.terrain})`,
              ...r.places.map(
                (p) =>
                  `  - ${p.name} [${p.id}]: ${p.kind}, ${p.terrain}${p.subregion ? `, in ${p.subregion}` : ""}`,
              ),
            ]),
            "Routes:",
            ...d.routes.map(
              (r) =>
                `- ${nameOf(r.a)} - ${nameOf(r.b)}: ${r.mode}, ${r.crossing}, ${r.minutes} min`,
            ),
            "History:",
            ...d.history.flatMap((e) => [
              `- ${e.era}:`,
              ...e.events.map((x) => `  - ${x.date}: ${x.text}`),
            ]),
            ...(d.realm ? realmLines(d.realm) : []),
            "Markets:",
            ...d.markets.map(
              (m) =>
                `- ${nameOf(m.settlement)} (size ${m.size}): makes ${m.produces.join(", ")}; needs ${m.needs.join(", ") || "nothing"}; prices ${m.prices.map((p) => `${p.good} ${p.price}`).join(", ")}`,
            ),
            "Forecast here:",
            ...d.forecast.map(
              (f) => `- day ${f.day}: ${f.weather?.text ?? "unknown"}`,
            ),
            "Offscreen events:",
            ...d.events.map((e) => `- ${nameOf(e.place)}: ${e.text}`),
            "NPCs:",
            ...d.npcs.map(
              (n) =>
                `- ${n.name} [${n.id}]: ${n.now === null ? "nowhere" : nameOf(n.now)}${n.routine ? (n.pinned ? " (pinned; routine paused)" : " (by routine)") : ""}`,
            ),
          ].join("\n"),
      } satisfies Shown<typeof data>);
    }),
  );

const worldSeed = Command.make(
  "seed",
  {
    regions: Flag.Int("regions").pipe(
      Flag.withDescription(
        "How many regions the world has (default: the ones there are, else 1)",
      ),
      Flag.optional,
    ),
    seed: Flag.String("seed").pipe(
      Flag.withDescription(
        "The world seed, as hex (default: the one in bardo.json, else a random one)",
      ),
      Flag.optional,
    ),
    join: many(
      "join",
      "A hand-made place to link by road to a generated settlement (repeatable)",
    ),
    routines: Flag.Boolean("routines").pipe(
      Flag.withDescription(
        "Also give every NPC without a routine a generated one",
      ),
      Flag.withDefault(false),
    ),
  },
  (input) =>
    guarded(false, (view) =>
      Effect.gen(function* () {
        const { store } = yield* view;
        yield* requireModule(store, "world");
        const config = yield* store.config;
        const { map, paths } = yield* store.entities;
        const w = yield* loadWorld(store, store.read, { history: true });
        if (w.broken)
          return yield* bardoError(
            "BAD_FILE",
            "A world file does not read, and world seed never writes over one.",
            "Run bardo check and fix it first.",
          );
        const calendarText = yield* store.read(CALENDAR_PATH);
        const fresh = randomBytes(16).toString("hex");
        // the kind of way a --join makes: the pack's in a deep world (a new seed makes one)
        const joinWay =
          config.world?.seed === undefined || config.world.version === 2
            ? wayFor(w.world.pack, "join")
            : "road";
        const text = (d: SeedOutput) =>
          d.files === 0
            ? "Nothing to fill: the world already holds everything this seed makes."
            : `World seeded: ${d.regions} region(s), ${d.places} new place(s)${d.joined ? `, ${d.joined} ${joinWay}(s) to your places` : ""}${d.routines ? `, ${d.routines} routine(s)` : ""}${d.skipped ? ` (${d.skipped} NPC(s) skipped: no place with exits)` : ""}; ${d.files} file(s) written. bardo world --gm lists it (never show that to the player).`;
        const r = yield* store.commitProbed((ctx) => {
          const d = decideWorldSeed(
            {
              seed: opt(input.seed),
              fresh,
              regions: opt(input.regions),
              joins: splitList(input.join),
              routines: input.routines,
            },
            {
              config,
              entities: map,
              paths,
              pack: w.world.pack,
              packExists: w.packExists,
              calendar: readCalendar(calendarText).calendar,
              calendarExists: calendarText !== null,
              geography: w.world.geography,
              history: w.world.history,
              markets: w.world.markets,
              clocks: (engineOf(ctx).clocks ?? []).map((c) => c.id),
              atlas: w.world.atlas ?? null,
              factions: isModuleOn(config, "factions"),
            },
          );
          return isRefusal(d) || d.changes.length > 0
            ? d
            : { noop: true as const, output: d.output };
        });
        if ("noop" in r)
          return {
            command: "world",
            revision: r.seq,
            data: r.output,
            text,
          } satisfies Shown<SeedOutput>;
        return {
          command: r.plan.command,
          revision: r.seq,
          data: r.plan.output,
          warnings: r.plan.warnings,
          text,
        } satisfies Shown<SeedOutput>;
      }),
    ),
).pipe(
  Command.withDescription(
    "Fill the world's blanks from its seed: places, routes, history, markets (only when the player wants a generated world)",
  ),
);

const worldPackUse = Command.make(
  "use",
  {
    name: Argument.String("name").pipe(
      Argument.withDescription(
        "A built-in pack: default, neutral or starfaring",
      ),
    ),
  },
  (input) =>
    guarded(false, (view) =>
      Effect.gen(function* () {
        const { store } = yield* view;
        yield* requireModule(store, "world");
        const world = {
          packText: yield* store.read(PACK_PATH),
          marketsText: yield* store.read(MARKETS_PATH),
          geographyText: yield* store.read(GEOGRAPHY_PATH),
          historyText: yield* store.read(HISTORY_PATH),
        };
        const r = yield* store.commit(() => decidePackUse(input.name, world));
        return {
          command: r.plan.command,
          revision: r.seq,
          data: r.plan.output,
          text: (d) => {
            const kept = [
              ...d.kept.goods,
              ...d.kept.terrains,
              ...(d.kept.kinds ?? []),
            ];
            return `The world pack is now ${d.pack} (${d.path})${kept.length ? `; it keeps ${kept.join(", ")}, which the seeded world already uses (its files keep their words)` : ""}. Adapt its words to the campaign's genre before seeding more.`;
          },
        } satisfies Shown<PackUseOutput>;
      }),
    ),
).pipe(
  Command.withDescription(
    "Copy a built-in world pack (default, neutral or starfaring) into rules/world/pack.json",
  ),
);
const worldPack = Command.make("pack", {}, () =>
  run(Effect.fail(bardoError("USAGE", "Use bardo world pack use <name>."))),
).pipe(
  Command.withDescription("The world's vocabulary: rules/world/pack.json"),
  Command.withSubcommands([worldPackUse]),
);

const worldRoutine = Command.make(
  "routine",
  {
    npc: Argument.String("npc").pipe(Argument.withDescription("The NPC's id")),
    home: Flag.String("home").pipe(
      Flag.withDescription(
        "Where the NPC is when no slot applies (when this is no place: its at:)",
      ),
      Flag.optional,
    ),
    slot: many(
      "slot",
      'A part of the day: "08:00-18:00 <place> [Weekday, Weekday]" (repeatable)',
    ),
    resume: Flag.Boolean("resume").pipe(
      Flag.withDescription(
        "Clear pinned: the NPC keeps to its routine again (bardo move pins it)",
      ),
      Flag.withDefault(false),
    ),
  },
  (input) =>
    guarded(false, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        yield* requireModule(store, "world");
        const { map } = yield* store.entities;
        const { calendar } = yield* calendarOf(store);
        const r = yield* store.commit(() =>
          decideRoutine(
            {
              npc: input.npc,
              home: opt(input.home),
              slots: input.slot,
              resume: input.resume,
            },
            { entities: map, calendar },
          ),
        );
        return {
          command: r.plan.command,
          revision: r.seq,
          data: routineView(r.plan.output, lens),
          text: (d) =>
            d.action === "resume"
              ? `${d.npc.name} keeps to their routine again.`
              : `Routine set for ${d.npc.name}: home ${d.home?.name}${d.slots?.length ? `; ${d.slots.join("; ")}` : ""}.${d.pinned ? " They are pinned where they are until bardo world routine --resume." : ""}`,
        } satisfies Shown<RoutineView>;
      }),
    ),
).pipe(
  Command.withDescription(
    "Give an NPC a daily routine (--home, --slot), or --resume it after a move pinned them. In a slot the NPC is at the slot's place; outside every slot it is at its home (else its at:); pinned (set by bardo move) keeps it at its at:",
  ),
);

const worldNpc = Command.make(
  "npc",
  {
    of: Argument.String("of").pipe(
      Argument.withDescription(
        "A polity's id (its ruler) or a faith's id (one of its clergy)",
      ),
    ),
    at: Flag.String("at").pipe(
      Flag.withDescription(
        "Where a faith's clergy stands (default: its first holy place)",
      ),
      Flag.optional,
    ),
    id: Flag.String("id").pipe(
      Flag.withDescription("Its id (default: made from the name)"),
      Flag.optional,
    ),
    shownAs: Flag.String("shown-as").pipe(
      Flag.withDescription("How the party sees them until they learn the name"),
      Flag.optional,
    ),
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const store = yield* open;
        yield* requireModule(store, "world");
        const config = yield* store.config;
        const { map, paths } = yield* store.entities;
        const w = yield* loadWorld(store, store.read, { history: false });
        const r = yield* store.commit((ctx) =>
          decideWorldNpc(
            {
              of: input.of,
              at: opt(input.at) ?? undefined,
              id: opt(input.id) ?? undefined,
              shownAs: opt(input.shownAs) ?? undefined,
            },
            { config, entities: map, paths, world: w.world },
            ctx,
          ),
        );
        const o = r.plan.output;
        return committed(
          r,
          `Added npc ${o.id} (${o.path})${o.at ? ` at ${o.at}` : ""}${o.shownAs ? `, shown as “${o.shownAs}”` : ""}: ${o.role === "ruler" ? "the ruler the atlas names" : "one of a faith's clergy, named by the people there"}. bardo world --gm says whom they serve.`,
        );
      }),
    ),
).pipe(
  Command.withDescription(
    "Make a deep world's NPC on demand: a polity's ruler at its seat, or a faith's clergy at a holy place (or --at), named by the people of their region",
  ),
);

export const world = Command.make("world", { gm: gmFlag }, (input) =>
  worldShow(input.gm),
).pipe(
  Command.withDescription(
    "The world here and now: weather, festival, prices, news; --gm the full report",
  ),
  Command.withSubcommands([
    worldSeed,
    worldPack,
    worldRoutine,
    worldNpc,
    worldLogCommand,
  ]),
);

/** A deep world's realm in the GM's report: lands, seas, polities, faiths, peoples, chokepoints. */
const realmLines = (r: RealmReport): string[] => [
  "Lands:",
  ...r.lands.map(
    (l) => `- ${l.name} [${l.id}] (${l.kind}): ${l.regions.join(", ")}`,
  ),
  ...(r.seas.length
    ? [
        `Seas (${r.words.sea}):`,
        ...r.seas.map(
          (s) => `- ${s.name} [${s.id}]: between ${s.between.join(" and ")}`,
        ),
      ]
    : []),
  "Where the regions lie:",
  ...r.regions.map(
    (x) =>
      `- ${x.name}: ${x.land}, ${x.band}, ${x.height}; held by ${x.polity}${x.people ? `; ${x.people}` : ""}`,
  ),
  `Polities (${r.words.polity}):`,
  ...r.polities.map(
    (p) =>
      `- ${p.name} [${p.id}]: seat ${p.seat.name}; ruler ${p.ruler.name}, ${p.ruler.title}${p.ruler.npc ? ` [${p.ruler.npc}]` : ` (no NPC yet: bardo world npc ${p.id})`}${p.faith ? `; faith ${p.faith}` : ""}; regions ${p.regions.join(", ")}${p.relations.length ? `; ${p.relations.map((x) => `${x.attitude} toward ${x.with}`).join(", ")}` : ""}`,
  ),
  `Faiths (${r.words.faith}):`,
  ...r.faiths.map(
    (f) =>
      `- ${f.name} [${f.id}]: ${f.god}; tenets ${f.tenets.join(", ")}; holy places ${f.holy.join(", ")}${f.festival ? `; ${f.festival.name} on ${f.festival.date} (${f.festival.days} day(s))` : ""}`,
  ),
  ...(r.peoples.length
    ? [
        "Peoples:",
        ...r.peoples.map(
          (p) =>
            `- ${p.name} [${p.id}]: homeland ${p.homeland}${p.spread.length ? `; also in ${p.spread.join(", ")}` : ""}; speaks ${p.tongue}`,
        ),
      ]
    : []),
  ...(r.chokepoints.length
    ? [
        "Chokepoints:",
        ...r.chokepoints.map((c) => `- ${c.a} - ${c.b} (${c.by})`),
      ]
    : []),
];
