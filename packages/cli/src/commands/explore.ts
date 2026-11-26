import {
  type Claim,
  decideDiscover,
  decideExit,
  decideHide,
  decideRoute,
  decideWeatherSet,
  defaultEngine,
  eventContext,
  exitWords,
  isRefusal,
  type Knowledge,
  knownSets,
  MAX_FORECAST_DAYS,
  minutesPerDay,
  parseDuration,
  parseEngine,
  type RouteView,
  refuse,
  routeView,
  sightLogOf,
  skyAt,
  standingAt,
  visitedPlaces,
  WAY_CROSSINGS,
  WAY_KINDS,
} from "@bardo/core";
import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { fromRefusal } from "../errors.ts";
import { viewLens } from "../lens.ts";
import { legWords } from "./move.ts";
import {
  calendarOf,
  clockNow,
  gmFlag,
  gmMark,
  gmReplyFlag,
  guarded,
  isUnseen,
  open,
  opt,
  partyReply,
  requireModule,
  run,
  type Shown,
  splitList,
  type UnseenReply,
  unseenText,
  waitsForSetup,
} from "./shared.ts";
import { travelWorld } from "./supplies.ts";
import { loadWorld, placesOf } from "./worldLines.ts";

const reasonFlag = Flag.String("reason").pipe(
  Flag.withDescription("Why (the GM's note)"),
  Flag.optional,
);

/** The places a party character stands at now or has stood at: whose exits the party has seen. */
const partyVisited = (store: Parameters<typeof calendarOf>[0]) =>
  Effect.gen(function* () {
    const config = yield* store.config;
    const { map } = yield* store.entities;
    const { calendar } = yield* calendarOf(store);
    const clock = (parseEngine(yield* store.state) ?? defaultEngine).clock;
    const seen = visitedPlaces((yield* store.logs).events.lines, config.party);
    const standing = standingAt(map, calendar, clock);
    for (const id of config.party) {
      const at = standing.get(id)?.header.at;
      if (at) seen.add(at);
    }
    return seen;
  });

export const exit = Command.make(
  "exit",
  {
    from: Argument.String("from").pipe(
      Argument.withDescription("The place the exit leaves from"),
    ),
    to: Argument.String("to").pipe(
      Argument.withDescription("The place it leads to"),
    ),
    minutes: Flag.Int("minutes").pipe(
      Flag.withDescription("How long the leg takes on foot, in good weather"),
      Flag.optional,
    ),
    kind: Flag.Literals("kind", [...WAY_KINDS, "none"] as const).pipe(
      Flag.withDescription(
        "The exploration module's kind of way: road, trail or river (none clears it)",
      ),
      Flag.optional,
    ),
    crossing: Flag.Literals("crossing", [
      ...WAY_CROSSINGS,
      "none",
    ] as const).pipe(
      Flag.withDescription(
        "The exploration module's crossing on the way: ford, bridge, ferry or pass (none clears it)",
      ),
      Flag.optional,
    ),
    both: Flag.Boolean("both").pipe(
      Flag.withDescription("The way back too, alike"),
      Flag.withDefault(false),
    ),
    remove: Flag.Boolean("remove").pipe(
      Flag.withDescription("Remove the exit (and the way back, with --both)"),
      Flag.withDefault(false),
    ),
    gm: Flag.Boolean("gm").pipe(
      Flag.withDescription(
        "A hidden way (exploration module): no player view shows it until a character discovers it",
      ),
      Flag.withDefault(false),
    ),
    reason: reasonFlag,
    gmReply: gmReplyFlag,
  },
  (input) =>
    guarded(input.gmReply || input.gm, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const { calendar } = yield* calendarOf(store);
        const visited = yield* partyVisited(store);
        const minutes = opt(input.minutes);
        const r = yield* store.commit((ctx) =>
          decideExit(
            {
              from: input.from,
              to: input.to,
              ...(minutes === null ? {} : { minutes }),
              ...(opt(input.kind) === null
                ? {}
                : { kind: opt(input.kind) ?? "none" }),
              ...(opt(input.crossing) === null
                ? {}
                : { crossing: opt(input.crossing) ?? "none" }),
              both: input.both,
              gm: input.gm,
              remove: input.remove,
              reason: opt(input.reason),
            },
            { config, entities: map, calendar, partyVisited: visited },
            ctx,
          ),
        );
        const seen =
          lens.kind === "gm"
            ? null
            : (yield* partyReply(store, lens, r.seq, "exit")).unseen;
        const o = r.plan.output;
        const data = seen ?? {
          action: o.action,
          from: lens.display(o.from),
          to: lens.display(o.to),
          minutes: o.exits[0]?.minutes ?? null,
          ...(o.exits[0]?.kind ? { waykind: o.exits[0].kind } : {}),
          ...(o.exits[0]?.crossing ? { waycrossing: o.exits[0].crossing } : {}),
          ...(o.exits.length > 1 ? { wayBack: true as const } : {}),
          hidden: o.hidden,
        };
        return {
          command: "exit",
          revision: r.seq,
          data,
          warnings: seen ? [] : r.plan.warnings,
          text: (d) =>
            isUnseen(d)
              ? unseenText(d)
              : `${d.action === "remove" ? "Removed" : d.action === "add" ? "Added" : "Changed"} the exit from ${d.from.name} to ${d.to.name}${d.wayBack ? " and back" : ""}${d.action !== "remove" && o.exits[0] && exitWords(o.exits[0]) ? ` (${exitWords(o.exits[0])})` : ""}${d.hidden ? ": a hidden way, which no player view shows until a character discovers it" : ""}.`,
        } satisfies Shown<typeof data | UnseenReply>;
      }),
    ),
).pipe(
  Command.withDescription(
    "Add, change or remove the exit from one place to another (--gm: a hidden way)",
  ),
);

export const hide = Command.make(
  "hide",
  {
    place: Argument.String("place").pipe(
      Argument.withDescription("The place to make secret"),
    ),
    reason: reasonFlag,
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const store = yield* open;
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const { calendar } = yield* calendarOf(store);
        const clock = (parseEngine(yield* store.state) ?? defaultEngine).clock;
        const { lens, claims } = yield* viewLens(
          store,
          { kind: "party" },
          "fail-closed",
        );
        const { events, dice } = yield* store.logs;
        const party = knownSets(
          {
            entities: standingAt(map, calendar, clock),
            events: events.lines,
            log: sightLogOf(lens, {
              events: events.lines,
              dice: dice.lines,
              claims: claims as readonly Claim[],
            }),
            context: eventContext(events.lines, claims as readonly Claim[]),
            claims: claims as readonly Claim[],
          },
          lens,
        ).known;
        const r = yield* store.commit(() =>
          decideHide(
            { place: input.place, reason: opt(input.reason) },
            { config, entities: map, partyKnows: (id) => party.has(id) },
          ),
        );
        return {
          command: "hide",
          revision: r.seq,
          data: r.plan.output,
          warnings: r.plan.warnings,
          text: gmMark(
            "gm",
            `${map.get(input.place)?.header.name ?? input.place} is now a secret place: no player view shows it, or a way to it, until a character discovers it (bardo discover).`,
          ),
        };
      }),
      { gm: true },
    ),
).pipe(
  Command.withDescription(
    "Make a place secret (exploration module); one the party knows of is refused",
  ),
);

export const discover = Command.make(
  "discover",
  {
    target: Argument.String("way-or-place").pipe(
      Argument.withDescription(
        "A place: the hidden way to it from where they stand, or the secret place itself; or <from>:<to>, an exit",
      ),
    ),
    by: Flag.String("by").pipe(
      Flag.withDescription(
        "Who found it (default: the party, when it stands in one place); everyone there learns it",
      ),
      Flag.optional,
    ),
    reason: reasonFlag,
    gmReply: gmReplyFlag,
  },
  (input) =>
    guarded(input.gmReply, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        yield* waitsForSetup(store, "discover");
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const { calendar } = yield* calendarOf(store);
        const r = yield* store.commitWitnessed(({ ctx, knowledge }) =>
          decideDiscover(
            {
              target: input.target,
              by: opt(input.by),
              reason: opt(input.reason),
            },
            { config, entities: map, calendar, knowledge },
            ctx,
          ),
        );
        const seen = (yield* partyReply(store, lens, r.seq, "discover")).unseen;
        const o = r.plan.output;
        const learners = o.learners.filter(
          (id) => lens.kind === "gm" || config.party.includes(id),
        );
        const data = seen ?? {
          by: o.by === null ? null : lens.display(o.by),
          at: lens.display(o.at),
          from: o.from === null ? null : lens.display(o.from),
          to: lens.display(o.to),
          foundWay: o.way,
          foundPlace: o.place,
          learnedBy: learners.map((id) => lens.display(id)),
        };
        return {
          command: "discover",
          revision: r.seq,
          data,
          warnings: seen ? [] : r.plan.warnings,
          text: (d) =>
            isUnseen(d)
              ? unseenText(d)
              : `${d.by?.name ?? "The party"} found ${d.foundWay && d.from ? `a hidden way from ${d.from.name} to ${d.to.name}` : `the secret place ${d.to.name}`}.${d.learnedBy.length ? ` Learned by: ${d.learnedBy.map((l) => l.name).join(", ")}.` : ""}`,
        } satisfies Shown<typeof data | UnseenReply>;
      }),
    ),
).pipe(
  Command.withDescription(
    "A hidden way or secret place is found (exploration module): everyone there learns it",
  ),
);

const routeIds = Argument.String("ids").pipe(
  Argument.withDescription("Who would travel: character or NPC ids"),
  Argument.atLeast(1),
);

export const route = Command.make(
  "route",
  {
    ids: routeIds,
    to: Flag.String("to").pipe(
      Flag.withDescription("The place they would go to (an id)"),
    ),
    by: Flag.String("by").pipe(
      Flag.withDescription("A travel mode from bardo.json"),
      Flag.optional,
    ),
    gm: gmFlag,
  },
  (input) =>
    guarded(input.gm, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const { calendar } = yield* calendarOf(store);
        const st = yield* store.state;
        const engine = parseEngine(st) ?? defaultEngine;
        const ids = splitList(input.ids);
        // a player view plans the party's journeys: where anyone else stands is not its to read
        if (lens.kind !== "gm" && ids.some((id) => !config.party.includes(id)))
          return yield* fromRefusal(
            refuse(
              "USAGE",
              "A player view plans the party's journeys: name party characters.",
              "bardo route --gm plans anyone's.",
            ),
          );
        const claims = new Map<string, Knowledge>();
        for (const id of config.party)
          claims.set(id, yield* store.knowledge(id));
        const explore = yield* travelWorld(store);
        const standing = standingAt(map, calendar, engine.clock);
        const at = ids[0] ? standing.get(ids[0])?.header.at : undefined;
        // the weather the party can see: where it stands, now
        const here =
          lens.kind === "gm"
            ? undefined
            : at && explore.skies
              ? skyAt(explore.skies, engine, at, engine.clock)
              : null;
        const r = decideRoute(
          { ids, to: input.to, by: opt(input.by) },
          {
            config,
            entities: map,
            calendar,
            knowledge: (h) =>
              claims.get(h) ?? {
                path: "",
                holder: h,
                text: null,
                claims: [],
              },
            session: null,
            display: (id) => lens.display(id),
            gmView: lens.kind === "gm",
            ...explore,
          },
          engine,
          here === undefined
            ? undefined
            : here
              ? { name: here.name, travelPercent: here.travelPercent }
              : null,
        );
        if (isRefusal(r)) return yield* fromRefusal(r);
        const data = routeView(r, lens);
        return {
          command: "route",
          revision: st.revision,
          data,
          text: (d: RouteView) =>
            [
              `Route for ${d.movers.map((m) => m.name).join(", ")} to ${d.to.name}${d.by ? ` by ${d.by}` : ""}: ${d.legs.length} leg(s), ${d.minutes} min (a plan: nothing moved).`,
              ...d.legs.map(
                (l, n) =>
                  `  leg ${n + 1}: ${l.from.name} to ${l.to.name}, ${l.minutes} min${legWords(l)}`,
              ),
            ].join("\n"),
        } satisfies Shown<RouteView>;
      }),
    ),
).pipe(
  Command.withDescription(
    "Plan a journey without making it: its legs and their times",
  ),
);

const weatherSet = Command.make(
  "set",
  {
    kind: Argument.String("kind").pipe(
      Argument.withDescription("A kind of weather from the world pack"),
    ),
    at: Flag.String("at").pipe(
      Flag.withDescription(
        "Where (place ids, comma-separated; default: everywhere)",
      ),
      Flag.atLeast(0),
    ),
    for: Flag.String("for").pipe(
      Flag.withDescription("How long it holds (2h, 3d; default: one day)"),
      Flag.optional,
    ),
    gmReply: gmReplyFlag,
  },
  (input) =>
    guarded(input.gmReply, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        yield* requireModule(store, "exploration");
        yield* waitsForSetup(store, "weather");
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const { calendar } = yield* calendarOf(store);
        const w = yield* loadWorld(store, store.readRaw, { history: false });
        const spanText = opt(input.for);
        const span =
          spanText === null
            ? null
            : parseDuration(spanText, minutesPerDay(calendar));
        if (span !== null && !span.ok)
          return yield* fromRefusal(
            refuse("BAD_DURATION", "--for is a span like 2h or 3d."),
          );
        const r = yield* store.commit((ctx) =>
          decideWeatherSet(
            {
              kind: input.kind,
              at: splitList(input.at),
              span: span === null ? null : span.minutes,
            },
            { config, entities: map, calendar, pack: w.world.pack },
            ctx,
          ),
        );
        const seen = (yield* partyReply(store, lens, r.seq, "weather")).unseen;
        const o = r.plan.output;
        const data = seen ?? {
          kind: o.kind,
          text: o.text,
          travelPercent: o.travelPercent,
          // the party sees the sky where it stands: no other place the change named
          at:
            o.at === null
              ? null
              : o.at
                  .filter(
                    (id) =>
                      lens.kind === "gm" ||
                      config.party.some((c) => map.get(c)?.header.at === id),
                  )
                  .map((id) => lens.display(id)),
          clock: yield* clockNow(store),
          witnesses: o.witnesses
            .filter((id) => lens.kind === "gm" || config.party.includes(id))
            .map((id) => lens.display(id)),
        };
        return {
          command: "weather",
          revision: r.seq,
          data,
          warnings: seen ? [] : r.plan.warnings,
          text: (d) =>
            isUnseen(d)
              ? unseenText(d)
              : `The weather turns${d.at ? ` at ${d.at.map((p) => p.name).join(", ")}` : ""}: ${d.text} (travel ${d.travelPercent}%).`,
        } satisfies Shown<typeof data | UnseenReply>;
      }),
    ),
).pipe(
  Command.withDescription(
    "Set the weather at places (default everywhere) for a span; those under that sky see it",
  ),
);

export const weather = Command.make(
  "weather",
  {
    at: Flag.String("at").pipe(
      Flag.withDescription("The GM's: the place (default: where the party is)"),
      Flag.optional,
    ),
    days: Flag.Int("days").pipe(
      Flag.withDescription(
        "The GM's forecast: this many days from today (1 to 31)",
      ),
      Flag.optional,
    ),
    gm: gmFlag,
  },
  (input) =>
    guarded(input.gm, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        yield* requireModule(store, "exploration");
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const { calendar } = yield* calendarOf(store);
        const st = yield* store.state;
        const engine = parseEngine(st) ?? defaultEngine;
        const w = yield* loadWorld(store, store.readRaw, { history: false });
        const standing = standingAt(map, calendar, engine.clock);
        const partyAt = placesOf(config.party, standing);
        const gm = lens.kind === "gm";
        const days = opt(input.days);
        if (!gm && (days !== null || opt(input.at) !== null))
          return yield* fromRefusal(
            refuse(
              "USAGE",
              "The party sees the weather where it stands, today: --at and --days are the GM's (with --gm).",
            ),
          );
        if (days !== null && (days < 1 || days > MAX_FORECAST_DAYS))
          return yield* fromRefusal(
            refuse("USAGE", `--days is 1 to ${MAX_FORECAST_DAYS}.`),
          );
        const place = opt(input.at);
        if (place !== null && map.get(place)?.header.kind !== "place")
          return yield* fromRefusal(
            refuse("NOT_A_PLACE", `“${place}” is not a place.`),
          );
        const perDay = minutesPerDay(calendar);
        const places = place !== null ? [place] : partyAt;
        // the GM's forecast is the weather a journey will meet, day by day (travel/sky.ts)
        const data = {
          view: gm ? "gm" : "party",
          places: places.map((p) => ({
            place: lens.display(p),
            weatherDays: Array.from({ length: days ?? 1 }, (_, i) => {
              const sky = skyAt(w.world, engine, p, engine.clock + i * perDay);
              return {
                day: Math.floor(engine.clock / perDay) + i + 1,
                weather: sky,
              };
            }),
          })),
        };
        return {
          command: "weather",
          revision: st.revision,
          data,
          warnings: w.warnings,
          text: (d: typeof data) =>
            d.places.length === 0
              ? "The party stands at no place."
              : d.places
                  .flatMap((p) =>
                    p.weatherDays.map(
                      (x, i) =>
                        `${i === 0 ? `${p.place.name}: ` : `  day ${x.day}: `}${x.weather ? `${x.weather.text} (travel ${x.weather.travelPercent}%)` : "fair, as far as anyone knows (no world weather, none set)"}`,
                    ),
                  )
                  .join("\n"),
        } satisfies Shown<typeof data>;
      }),
    ),
).pipe(
  Command.withSubcommands([weatherSet]),
  Command.withDescription(
    "Today's weather where the party is; --gm a forecast; set changes it (exploration module)",
  ),
);
