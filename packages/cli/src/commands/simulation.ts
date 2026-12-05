import {
  CHRONICLE_PATH,
  type Claim,
  currenciesOf,
  decideOverrule,
  defaultEngine,
  digestLines,
  eventContext,
  isModuleOn,
  knownSets,
  type Lens,
  minutesPerDay,
  type OverruleOutput,
  parseEngine,
  routineWhere,
  runTicks,
  type SimRecord,
  type SimWorld,
  sha256Hex,
  simRecord,
  simTuning,
  simView,
  worldLog,
  worldLogLines,
} from "@bardo/core";
import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { bardoError } from "../errors.ts";
import { lensOf, lensSource } from "../lens.ts";
import type { Store } from "../store.ts";
import { checksEncounters, encounterWorld } from "./encounter.ts";
import {
  calendarOf,
  gmFlag,
  guarded,
  opt,
  requireModule,
  type Shown,
  sightLogFor,
} from "./shared.ts";
import { loadWorld } from "./worldLines.ts";

const SIMULATION = "simulation";

/**
 * What the world's ticks read (module simulation), or null while the module is off: the seed
 * (the world's, else one made from the campaign's name), the pack's tuning, the factions, the
 * markets (economy module, seeded world), the encounter tables (encounters module) and the
 * chronicle.
 */
export const simWorldOf = (store: Store) =>
  Effect.gen(function* () {
    const config = yield* store.config;
    if (!isModuleOn(config, SIMULATION)) return null;
    const { calendar } = yield* calendarOf(store);
    const w = yield* loadWorld(store, store.read, { history: false });
    const world = w.broken ? null : w.world;
    const pack = w.world.pack;
    const markets =
      isModuleOn(config, "economy") &&
      world !== null &&
      world.seed !== null &&
      world.markets?.length
        ? {
            pack,
            markets: world.markets,
            currencies: currenciesOf(pack)
              .slice(1)
              .map((c) => c.id),
          }
        : null;
    const seed =
      config.world?.seed ??
      sha256Hex(`bardo-world:${config.name}`).slice(0, 16);
    const named = yield* partyNamer(store);
    return {
      seed,
      tuning: simTuning(pack.simulation),
      calendar,
      factions: isModuleOn(config, "factions"),
      markets,
      encounters: (yield* checksEncounters(store))
        ? yield* encounterWorld(store)
        : null,
      chronicle: yield* store.read(CHRONICLE_PATH),
      named,
      // a deep world's polities work toward goals as factions do
      ...(isModuleOn(config, "factions") && world?.atlas
        ? {
            polities: world.atlas.polities.map((p) => ({
              id: p.id,
              name: p.name,
              regions:
                world.atlas?.regions.filter((r) => r.polity === p.id).length ??
                0,
            })),
            relations: world.atlas.relations,
          }
        : {}),
    } satisfies SimWorld;
  });

/**
 * How the party knows what a rumour names: a place by the name the party's view shows (its
 * shown-as until learned; a secret place as none), a faction only when the party's view knows of
 * it (review m16 P2-3). Its sight log is read only when some GM faction clock could start a rumour.
 */
const partyNamer = (store: Store) =>
  Effect.gen(function* () {
    const read = yield* lensSource(store, { kind: "party" });
    const { lens, entities, claims } = yield* lensOf(read);
    const st = yield* store.state;
    const engine = parseEngine(st) ?? defaultEngine;
    const factionNews = (engine.clocks ?? []).some(
      (c) => c.gm === true && c.faction !== undefined && c.toward !== undefined,
    );
    let known: ReadonlySet<string> = new Set();
    if (factionNews) {
      const log = yield* sightLogFor(store, lens, claims);
      const logs = yield* store.logs;
      known = knownSets(
        {
          entities,
          events: logs.events.lines,
          log,
          context: eventContext(logs.events.lines, claims as readonly Claim[]),
          claims: claims as readonly Claim[],
        },
        lens,
      ).known;
    }
    return (id: string): string | null => {
      const e = entities.get(id);
      if (!e) return null;
      if (e.header.kind === "faction")
        return known.has(id) ? lens.display(id).name : null;
      if (e.header.kind === "place" && e.header.hidden !== true)
        return lens.display(id).name;
      return null;
    };
  });

/** What the world did in an event, for the GM's reply alone ("While you were away"). */
export const simShown = (o: { readonly sim?: SimRecord }, lens: Lens) =>
  simView(o, lens);

export { digestLines };

const tick = Command.make(
  "tick",
  {
    days: Flag.Int("days").pipe(
      Flag.withDescription("How many days ahead to preview (1 to 3650)"),
    ),
    dryRun: Flag.Boolean("dry-run").pipe(
      Flag.withDescription(
        "Preview only: write nothing (required; time advance runs the ticks)",
      ),
      Flag.withDefault(false),
    ),
    gm: gmFlag,
  },
  (input) =>
    guarded(input.gm, (view) =>
      Effect.gen(function* () {
        const { store } = yield* view;
        if (!input.dryRun || !input.gm)
          return yield* bardoError(
            "USAGE",
            "bardo tick only previews what the world would do: give it --dry-run --gm (time advance runs the ticks).",
          );
        yield* requireModule(store, SIMULATION);
        if (input.days < 1 || input.days > 3650)
          return yield* bardoError(
            "BAD_DURATION",
            "--days is a whole number of days from 1 to 3650.",
          );
        const w = yield* simWorldOf(store);
        if (w === null) return yield* bardoError("INTERNAL");
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const st = yield* store.state;
        const engine = parseEngine(st) ?? defaultEngine;
        const to = engine.clock + input.days * minutesPerDay(w.calendar);
        const ran = runTicks({
          engine,
          to,
          entities: map,
          party: config.party,
          where: routineWhere(map, w.calendar),
          w,
          seq: st.revision + 1,
        });
        const record = ran ? simRecord(ran) : null;
        const data = {
          days: input.days,
          dryRun: true,
          results: record?.results ?? [],
          ...(record?.more ? { more: record.more } : {}),
        };
        return {
          command: "tick",
          revision: st.revision,
          data,
          text: (d) =>
            [
              `If ${d.days} day${d.days === 1 ? "" : "s"} passed now (nothing was written; the same days of a time advance give the same):`,
              ...(d.results.length
                ? d.results.map(
                    (r) => `- day ${r.day + 1}: ${r.text} [${r.id}]`,
                  )
                : ["- the world would do nothing of note."]),
              ...(d.more ? [`...and ${d.more} more.`] : []),
            ].join("\n"),
        } satisfies Shown<typeof data>;
      }),
    ),
).pipe(
  Command.withDescription(
    "Preview what the world would do on its own over the next days, writing nothing: bardo tick --days 30 --dry-run --gm (the simulation module)",
  ),
);

export const worldLogCommand = Command.make(
  "log",
  {
    days: Flag.Int("days").pipe(
      Flag.withDescription("Only the last this many days that have anything"),
      Flag.optional,
    ),
    gm: gmFlag,
  },
  (input) =>
    guarded(input.gm, (view) =>
      Effect.gen(function* () {
        const { store } = yield* view;
        yield* requireModule(store, SIMULATION);
        if (!input.gm)
          return yield* bardoError(
            "USAGE",
            "What the world did on its own is the GM's: bardo world log --gm (never show it to the player).",
          );
        const { calendar } = yield* calendarOf(store);
        const st = yield* store.state;
        const log = worldLog(
          (yield* store.logs).events.lines,
          calendar,
          opt(input.days),
        );
        const data = { worldlog: log };
        return {
          command: "world",
          revision: st.revision,
          data,
          text: (d) => worldLogLines(d.worldlog).join("\n"),
        } satisfies Shown<typeof data>;
      }),
    ),
).pipe(
  Command.withDescription(
    "What the world did on its own, by day, with each result's id (the simulation module; --gm only)",
  ),
);

const overrule = Command.make(
  "overrule",
  {
    id: Argument.String("result").pipe(
      Argument.withDescription(
        "The result's id, as bardo world log --gm lists it (w12-3)",
      ),
    ),
    reason: Flag.String("reason").pipe(
      Flag.withDescription("Why the world does not go so: logged"),
      Flag.optional,
    ),
    gmReply: Flag.Boolean("gm-reply").pipe(
      Flag.withDescription(
        "GM view of the reply: what was taken back; it changes nothing anyone sees (never show it to the player)",
      ),
      Flag.withDefault(false),
    ),
  },
  (input) =>
    guarded(input.gmReply, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        yield* requireModule(store, SIMULATION);
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const { calendar } = yield* calendarOf(store);
        const chronicle = yield* store.read(CHRONICLE_PATH);
        const rateCap = (yield* simWorldOf(store))?.tuning.rateCap;
        const r = yield* store.commitWitnessed(
          ({ ctx, events }) =>
            decideOverrule(
              {
                id: input.id,
                reason: opt(input.reason),
                gm: lens.kind === "gm",
              },
              {
                events,
                entities: map,
                party: config.party,
                calendar,
                chronicle,
                ...(rateCap === undefined ? {} : { rateCap }),
              },
              ctx,
            ),
          { events: true },
        );
        // nobody perceives an overrule: the party's reply says only that
        const data: OverruleOutput | { readonly overruled: false } =
          lens.kind === "gm" ? r.plan.output : { overruled: false };
        return {
          command: "overrule",
          revision: r.seq,
          data,
          text: (d) =>
            "id" in d
              ? `Overruled ${d.id} (${d.reason}): ${d.text}.${d.reverted.length ? ` Taken back: ${d.reverted.join("; ")}.` : " Nothing it changed still stood."}`
              : "Done: nothing the party sees changed.",
        } satisfies Shown<typeof data>;
      }),
    ),
).pipe(
  Command.withDescription(
    'Overrule one thing the world did, with a stated reason, logged: it takes back what that result changed (bardo overrule w12-3 --reason "…"; the simulation module)',
  ),
);

export const simulationCommands = [tick, overrule] as const;
