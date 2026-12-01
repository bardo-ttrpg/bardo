import {
  type CalendarDef,
  type Claim,
  decideEncounterRoll,
  decideTableAdd,
  defaultEngine,
  ENCOUNTER_STARTERS,
  type EncounterConditions,
  type EncounterRollOutput,
  type EncounterView,
  type EncounterWorld,
  encounterChance,
  encounterList,
  encounterView,
  encounterWords,
  factHistory,
  isModuleOn,
  isTableId,
  type Lens,
  NO_CONDITIONS,
  parseEngine,
  placesAsBelieved,
  rerollBetween,
  rerollOf,
  type TableAddOutput,
  TIMES_OF_DAY,
  tablePath,
  undoneSeqs,
  type Warning,
} from "@bardo/core";
import { Effect, type Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { bardoError } from "../errors.ts";
import { viewLens } from "../lens.ts";
import type { Store } from "../store.ts";
import {
  calendarOf,
  cryptoRng,
  gmFlag,
  gmReplyFlag,
  guarded,
  many,
  opt,
  partyRerollOf,
  reasonOf,
  requireModule,
  type Shown,
  waitsForSetup,
} from "./shared.ts";
import { pickLines, tableFiles } from "./table.ts";
import { loadWorld } from "./worldLines.ts";

export const ENCOUNTERS = "encounters";

/** The events no undo has taken back, and no undo itself. */
const liveEvents = <
  E extends { readonly seq: number; readonly undoes: number | null },
>(
  events: readonly E[],
) => {
  const undone = undoneSeqs(events as never);
  return events.filter((e) => e.undoes === null && !undone.has(e.seq));
};

/** What an encounter check reads: the tables, the world (with its module on), the people and the calendar. */
export const encounterWorld = (store: Store) =>
  Effect.gen(function* () {
    const config = yield* store.config;
    const { map } = yield* store.entities;
    const { calendar } = yield* calendarOf(store);
    const w = isModuleOn(config, "world")
      ? yield* loadWorld(store, store.read, { history: false })
      : null;
    const engine = parseEngine(yield* store.state) ?? defaultEngine;
    return {
      files: yield* tableFiles(store),
      world: w && !w.broken ? w.world : null,
      entities: map,
      calendar,
      ...(engine.weather ? { weather: engine.weather } : {}),
    } satisfies EncounterWorld;
  });

/** Whether time passing checks for encounters: the module is on. */
export const checksEncounters = (store: Store) =>
  Effect.map(store.config, (c) => isModuleOn(c, ENCOUNTERS));

/** The GM reply's lines for the checks an event made. */
export const encounterLines = (d: { readonly encounters?: EncounterView }) =>
  (d.encounters ?? []).map(
    (e) =>
      `Encounter check at ${e.place.name}, ${e.at.text}${e.offscreen ? " (off screen)" : ""}: ${e.table} ${e.total} against ${e.chance}%${e.hit ? `: an encounter: ${e.entry ?? "(the table gave nothing)"}` : ", nothing"}.`,
  );

/** The checks of an event in the view's reply: the GM's alone. */
export const encountersShown = (
  o: { readonly encounters?: Parameters<typeof encounterView>[0] },
  lens: Lens,
  calendar: CalendarDef | null,
) => encounterView(o.encounters, lens, calendar);

const words = (name: string, what: string) =>
  Flag.String(name).pipe(Flag.withDescription(what), Flag.optional);

const conditionFlags = {
  terrain: words(
    "terrain",
    "Where it fits: terrains, split by commas (forest, hills)",
  ),
  place: words(
    "place",
    "Where it fits: the world map's place kinds (region, subregion, settlement, landmark)",
  ),
  region: words("region", "Where it fits: region ids of the world map"),
  time: words("time", `When it fits: ${TIMES_OF_DAY.join(", ")}`),
  season: words("season", "When it fits: the calendar's seasons"),
  weather: words("weather", "When it fits: the day's weather (rain, storm)"),
  chance: Flag.Int("chance").pipe(
    Flag.withDescription(
      "The percent chance of an encounter at each check (0 to 50); else the region's or the pack's, else 15",
    ),
    Flag.optional,
  ),
};

type ConditionInput = {
  readonly [K in keyof typeof conditionFlags]: Option.Option<
    K extends "chance" ? number : string
  >;
};

const conditionsOf = (input: ConditionInput) =>
  Effect.gen(function* () {
    let c: EncounterConditions = NO_CONDITIONS;
    for (const k of [
      "terrain",
      "place",
      "region",
      "time",
      "season",
      "weather",
    ] as const) {
      const v = opt(input[k]);
      if (v === null) continue;
      const w = encounterWords(v);
      if (
        w === null ||
        (k === "time" &&
          !w.every((x) => (TIMES_OF_DAY as readonly string[]).includes(x)))
      )
        return yield* bardoError(
          "USAGE",
          k === "time"
            ? `--time lists times of day: ${TIMES_OF_DAY.join(", ")}.`
            : `--${k} is a list of up to 12 words, split by commas.`,
        );
      c = { ...c, [k]: w };
    }
    const chance = opt(input.chance);
    if (chance !== null) {
      const n = encounterChance(chance);
      if (n === null)
        return yield* bardoError(
          "USAGE",
          "--chance is a whole percent from 0 to 50.",
        );
      c = { ...c, chance: n };
    }
    return c;
  });

const encounterAdd = Command.make(
  "add",
  {
    id: Argument.String("id").pipe(
      Argument.withDescription("The table's id (tables/<id>.md)"),
    ),
    name: words("name", "The table's name"),
    entry: many(
      "entry",
      'One entry (repeatable): "3-5: <text>" with --dice, "<weight>: <text>" or "<text>" without',
    ),
    dice: words(
      "dice",
      "The dice (1d6, 2d6, d66); without them the entries are rolled by weight",
    ),
    gm: Flag.Boolean("gm").pipe(
      Flag.withDescription(
        "A GM-only table: no player view shows it or what it gives",
      ),
      Flag.withDefault(false),
    ),
    text: words("text", "What the table is for, in your own words"),
    from: words(
      "from",
      `Copy a starter encounter table: ${ENCOUNTER_STARTERS.map((n) => `starter:${n}`).join(", ")}`,
    ),
    ...conditionFlags,
  },
  (input) =>
    guarded(input.gm, (view) =>
      Effect.gen(function* () {
        const { store } = yield* view;
        yield* requireModule(store, ENCOUNTERS);
        const from = opt(input.from);
        if (
          from !== null &&
          !ENCOUNTER_STARTERS.includes(from.replace(/^starter:/, ""))
        )
          return yield* bardoError(
            "USAGE",
            `--from names a starter encounter table: ${ENCOUNTER_STARTERS.map((n) => `starter:${n}`).join(", ")}.`,
          );
        const encounter = yield* conditionsOf(input);
        const r = yield* store.commit((ctx) =>
          Effect.gen(function* () {
            const files = yield* tableFiles(store);
            const exists = isTableId(input.id)
              ? (yield* store.read(tablePath(input.id))) !== null
              : false;
            return decideTableAdd(
              {
                id: input.id,
                name: opt(input.name),
                entries: input.entry,
                dice: opt(input.dice),
                gm: input.gm,
                text: opt(input.text),
                from,
                ...(from === null ? { encounter } : {}),
              },
              { exists, files },
              ctx,
            );
          }),
        );
        return {
          command: r.plan.command,
          revision: r.seq,
          data: r.plan.output,
          warnings: r.plan.warnings,
          text: (o) =>
            `Added the ${o.gm ? "GM-only " : ""}encounter table ${o.tableId}: ${o.tableName} (${o.tableDice}, ${o.entryCount} entries)${o.starterFrom ? `, copied from the starter ${o.starterFrom}` : ""}. Edit tables/${o.tableId}.md to fit the campaign, then run bardo check --accept.`,
        } satisfies Shown<TableAddOutput>;
      }),
    ),
).pipe(
  Command.withDescription(
    "Write an encounter table: a table with the terrain, place, region, time, season and weather it fits, and its chance",
  ),
);

const encounterRoll = Command.make(
  "roll",
  {
    at: words(
      "at",
      "The place (an id); the party's place when it stands at one",
    ),
    reason: words(
      "reason",
      "Why this roll happens (else: encounter, and the clock)",
    ),
    gm: Flag.Boolean("gm").pipe(
      Flag.withDescription(
        "A GM-only roll: no player view shows it; it also weighs the GM-only encounter tables",
      ),
      Flag.withDefault(false),
    ),
    gmReply: gmReplyFlag,
  },
  (input) =>
    guarded(input.gm || input.gmReply, (view) =>
      Effect.gen(function* () {
        const { store } = yield* view;
        yield* requireModule(store, ENCOUNTERS);
        yield* waitsForSetup(store, "table", {
          action: "roll",
          who: null,
          ...(input.gm ? { gm: true } : {}),
        });
        const before = yield* store.logs;
        const config = yield* store.config;
        const truth = yield* encounterWorld(store);
        // a public roll reads the places as the party believes them; the GM's reads the truth
        const party = input.gm
          ? null
          : yield* viewLens(store, { kind: "party" }, "fail-closed");
        const w = party
          ? {
              ...truth,
              entities: placesAsBelieved(
                truth.entities,
                party.lens.viewers,
                factHistory(before.events.lines),
                party.claims as readonly Claim[],
              ),
            }
          : truth;
        const r = yield* store.commit((ctx) =>
          decideEncounterRoll(
            { at: opt(input.at), reason: opt(input.reason), gm: input.gm },
            { ...w, party: config.party },
            ctx,
            cryptoRng,
          ),
        );
        const warnings: Warning[] = [];
        const first = r.plan.rolls[0];
        const of =
          first === undefined
            ? null
            : first.gm === true
              ? rerollOf(before.dice.lines, before.events.lines, {
                  ...first,
                  seq: r.seq,
                })
              : yield* partyRerollOf(store, first.id, (earlier) => [
                  first.reason,
                  reasonOf(before.dice.lines, earlier),
                ]);
        if (of && first)
          warnings.push({
            code: "REROLL",
            message: `${first.id} repeats ${of.of} ${rerollBetween(of)}. Narrate the first result.`,
          });
        return {
          command: r.plan.command,
          revision: r.seq,
          data: r.plan.output,
          warnings: [...r.plan.warnings, ...warnings],
          text: (o) =>
            [
              `An encounter (${o.tableName}, ${o.clock.text}):`,
              ...o.tablePicks.flatMap((p) => pickLines(p)),
            ].join("\n"),
        } satisfies Shown<EncounterRollOutput>;
      }),
    ),
).pipe(
  Command.withDescription(
    "Roll the encounter table that fits the place now: its terrain, region, time of day, season and weather",
  ),
);

export const encounter = Command.make("encounter", { gm: gmFlag }, (input) =>
  guarded(input.gm, (view) =>
    Effect.gen(function* () {
      const { store, lens } = yield* view;
      yield* requireModule(store, ENCOUNTERS);
      const { calendar } = yield* calendarOf(store);
      const list = encounterList(yield* tableFiles(store), input.gm);
      // the GM's own: the last checks that found an encounter, from the log
      const recent = input.gm
        ? liveEvents((yield* store.logs).events.lines)
            .flatMap((e) =>
              Array.isArray(e.data.encounters)
                ? e.data.encounters.map((x) => ({ seq: e.seq, ...x }))
                : [],
            )
            .filter((x) => x.hit === true)
            .slice(-10)
        : [];
      const data = {
        view: input.gm ? "gm" : "party",
        encounterList: list,
        ...(input.gm
          ? {
              ...encounterView(
                recent.map((x) => ({
                  place: String(x.place),
                  minute: Number(x.minute),
                  offscreen: x.offscreen === true,
                  table: String(x.table),
                  chance: Number(x.chance),
                  roll: String(x.roll),
                  total: Number(x.total),
                  hit: true,
                  entry: typeof x.entry === "string" ? x.entry : null,
                  picks: [],
                })),
                lens,
                calendar,
              ),
            }
          : {}),
      };
      return {
        command: "encounter",
        revision: (yield* store.state).revision,
        data,
        text: (d) =>
          [
            ...(d.encounterList.length
              ? d.encounterList.map(
                  (t) =>
                    `${t.tableId}  ${t.tableName}${t.gm ? "  GM only" : ""}  ${
                      Object.entries(t.conditions)
                        .map(([k, v]) => `${k}: ${v.join(", ")}`)
                        .join("; ") || "anywhere, any time"
                    }${t.chance === null ? "" : `  chance ${t.chance}%`}`,
                )
              : [
                  `No encounter tables yet. Write one with bardo encounter add, or copy a starter: ${ENCOUNTER_STARTERS.map((n) => `starter:${n}`).join(", ")}.`,
                ]),
            ...("encounters" in d && d.encounters?.length
              ? ["", "Recent encounters:", ...encounterLines(d)]
              : []),
          ].join("\n"),
      } satisfies Shown<typeof data>;
    }),
  ),
).pipe(
  Command.withDescription(
    "Encounter tables (module encounters): list, add, roll; --gm also lists the last encounters the checks found",
  ),
  Command.withSubcommands([encounterAdd, encounterRoll]),
);
