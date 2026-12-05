import {
  baseCurrencyOf,
  carrierOf,
  decideEquip,
  decideItemRoll,
  defaultEngine,
  eventContext,
  itemEntryIssue,
  knownSets,
  type Lens,
  namedIn,
  PARTY_VIEWER,
  type Plan,
  parseEngine,
  perceivedBy,
  placeOf,
  seenBondReply,
  standingAt,
  storedSight,
  thingHistoryLines,
} from "@bardo/core";
import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { bardoError } from "../errors.ts";
import { lensOf, lensSource, viewLens } from "../lens.ts";
import { erased, type Success } from "../output.ts";
import type { Store } from "../store.ts";
import {
  anyShown,
  asFlag,
  calendarOf,
  clockNow,
  cryptoRng,
  gmFlag,
  gmMark,
  gmReplyFlag,
  guarded,
  open,
  opt,
  requireModule,
  run,
  type Shown,
  sightLogFor,
  type UnseenReply,
  unseenText,
  viewSpec,
  waitsForSetup,
} from "./shared.ts";
import { tableFiles } from "./table.ts";
import { packOf } from "./worldLines.ts";

/**
 * The reply of event `seq`, made under `command`: the GM's view its whole summary and output; a
 * player view the line its party's stored sight read of it, or, when the party read no line of it,
 * the unseen reply (the clock alone).
 */
export const sightReply = <O>(
  store: Store,
  lens: Lens,
  r: { readonly seq: number; readonly plan: Plan<O> },
  command: string,
  key: string,
) =>
  Effect.gen(function* () {
    const { events } = yield* store.logs;
    const config = yield* store.config;
    const e = events.lines.find((x) => x.seq === r.seq);
    // the party's lens as the event left the campaign: a thing it made is known by its name
    const after =
      lens.kind === "gm"
        ? lens
        : (yield* viewLens(store, { kind: "party" }, "fail-closed")).lens;
    const line =
      lens.kind === "gm"
        ? (e?.summary ?? null)
        : seenBondReply(
            e === undefined
              ? null
              : (storedSight(e, PARTY_VIEWER, config.party) ?? null),
            after,
            command,
          );
    if (line === null)
      return anyShown({
        command,
        revision: r.seq,
        data: { seen: false, line: null, clock: yield* clockNow(store) },
        warnings: [],
        text: (d) => unseenText(d),
      } satisfies Shown<UnseenReply>);
    return anyShown({
      command,
      revision: r.seq,
      data:
        lens.kind === "gm"
          ? { [key]: line, ...(r.plan.output as object) }
          : { [key]: line },
      warnings: lens.kind === "gm" ? r.plan.warnings : [],
      text: (d: Record<string, unknown>) => `${String(d[key])}.`,
    });
  });

const who = Argument.String("character").pipe(
  Argument.withDescription("The character or NPC who carries it"),
);
const thingArg = Argument.String("thing").pipe(
  Argument.withDescription("The thing they carry in hand"),
);

const equipping = (op: "equip" | "unequip") =>
  Command.make(
    op,
    {
      who,
      thing: thingArg,
      ...(op === "equip"
        ? {
            slot: Flag.String("slot").pipe(
              Flag.withDescription(
                "The slot it goes in, a name from the campaign's rules (hand, body); none by default",
              ),
              Flag.optional,
            ),
          }
        : {}),
      gmReply: gmReplyFlag,
    },
    (input) =>
      guarded(input.gmReply, (view) =>
        Effect.gen(function* () {
          const { store, lens } = yield* view;
          yield* waitsForSetup(store, "equip", { action: op });
          const { map } = yield* store.entities;
          const { calendar } = yield* calendarOf(store);
          const { party } = yield* store.config;
          const slot =
            "slot" in input && input.slot !== undefined
              ? opt(input.slot)
              : null;
          const r = yield* store.commit((ctx) =>
            decideEquip(
              { who: input.who, thing: input.thing, slot, op },
              { entities: map, calendar, party, gm: lens.kind === "gm" },
              ctx,
            ),
          );
          return yield* sightReply(store, lens, r, "equip", "equipLine");
        }),
      ),
  ).pipe(
    Command.withDescription(
      op === "equip"
        ? "Wear a thing the character carries, or hold it ready (--slot names where)"
        : "Put away a thing the character wears or holds ready",
    ),
  );

export const equip = equipping("equip");
export const unequip = equipping("unequip");

interface ThingShown {
  readonly view: string;
  readonly thingName: string;
  readonly thingId?: string;
  readonly thingNow: string | null;
  readonly thingLines: readonly string[];
}

export const thing = Command.make(
  "thing",
  {
    id: Argument.String("id").pipe(Argument.withDescription("The thing")),
    as: asFlag,
    gm: gmFlag,
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const spec = yield* viewSpec(input);
        const store = yield* open;
        const read = yield* lensSource(store, spec, { gm: "log" });
        const { lens, config, entities, claims } = yield* lensOf(read);
        const { calendar } = yield* calendarOf(store);
        const st = yield* store.state;
        const clock = (parseEngine(st) ?? defaultEngine).clock;
        const standing = standingAt(entities, calendar, clock);
        const logs = yield* store.logs;
        const log =
          lens.view === "gm" ? [] : yield* sightLogFor(store, lens, claims);
        // a thing the view never saw nor perceives reads as an id nothing has
        const known =
          lens.view === "gm" ||
          knownSets(
            {
              entities: standing,
              events: logs.events.lines,
              log,
              context: eventContext(logs.events.lines, claims),
              claims,
            },
            lens,
          ).known.has(input.id);
        const t = entities.get(input.id);
        // one the view knows of that is no thing says what it is (#77); one it does not know of
        // reads as nothing at all, so no answer confirms it is there
        if (t !== undefined && known && t.header.kind !== "thing")
          return yield* bardoError(
            "UNKNOWN_ENTITY",
            `${lens.display(input.id).name} is ${t.header.kind === "npc" ? "an NPC" : `a ${t.header.kind}`}, not a thing.`,
            `bardo thing shows a thing; bardo scene shows people and places.`,
          );
        if (t === undefined || t.header.kind !== "thing" || !known)
          return yield* bardoError(
            "UNKNOWN_ENTITY",
            `Nothing has the id “${input.id}”.`,
          );
        const gm = lens.view === "gm";
        const lines = gm
          ? logs.events.lines
              .filter(
                (e) =>
                  e.undoes === null &&
                  namedIn(e, config.party).includes(t.header.id),
              )
              .map((e) => `ev-${e.seq} ${e.command}: ${e.summary}`)
          : thingHistoryLines(log, t.header.id, lens);
        // where it is now, as the view perceives it
        const seen = gm || perceivedBy(lens.viewers, t, standing, config.party);
        const holder = seen ? carrierOf(t, standing) : null;
        const box = seen ? standing.get(t.header.at ?? "") : undefined;
        const place = seen ? placeOf(t, standing) : null;
        const name = (id: string) => lens.display(id).name;
        const now = !seen
          ? null
          : box?.header.kind === "thing"
            ? `inside ${name(box.header.id)}${holder ? `, carried by ${name(holder)}` : ""}`
            : holder
              ? `carried by ${name(holder)}`
              : place
                ? `at ${name(place)}`
                : "in no place";
        const shown = lens.display(t.header.id);
        const data: ThingShown = {
          view: lens.view,
          thingName: shown.name,
          ...(shown.id === undefined ? {} : { thingId: shown.id }),
          thingNow: now,
          thingLines: lines,
        };
        return {
          command: "thing",
          revision: st.revision,
          warnings: [],
          ...erased<ThingShown>(data, (d) =>
            gmMark(
              d.view,
              [
                `${d.thingName}${d.thingId ? ` [${d.thingId}]` : ""}: ${d.thingNow ?? "where it is now is not known"}.`,
                ...(d.thingLines.length
                  ? d.thingLines
                  : ["No event the view saw names it."]),
              ].join("\n"),
            ),
          ),
        } satisfies Success;
      }),
      { gm: input.gm },
    ),
).pipe(
  Command.withDescription(
    "A thing's history as the view saw it: who held it and where it went",
  ),
);

const itemRoll = Command.make(
  "roll",
  {
    table: Argument.String("table").pipe(
      Argument.withDescription("A table whose entries describe items"),
    ),
    to: Flag.String("to").pipe(
      Flag.withDescription("Who receives the item (a character or an NPC)"),
      Flag.optional,
    ),
    at: Flag.String("at").pipe(
      Flag.withDescription("The place the item lies at"),
      Flag.optional,
    ),
    reason: Flag.String("reason").pipe(
      Flag.withDescription("Why it is rolled (the loot of a fight, a find)"),
      Flag.optional,
    ),
    gm: Flag.Boolean("gm").pipe(
      Flag.withDescription(
        "The GM's secret: no player view shows the roll or the item (never show that output to the player)",
      ),
      Flag.withDefault(false),
    ),
    gmReply: gmReplyFlag,
  },
  (input) =>
    guarded(input.gm || input.gmReply, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        yield* requireModule(store, "items");
        yield* waitsForSetup(store, "item", { action: "roll" });
        const { map, paths } = yield* store.entities;
        const { calendar } = yield* calendarOf(store);
        const { party } = yield* store.config;
        const base = baseCurrencyOf(yield* packOf(store));
        const files = yield* tableFiles(store);
        const r = yield* store.commit((ctx) =>
          decideItemRoll(
            {
              table: input.table,
              to: opt(input.to),
              at: opt(input.at),
              reason: opt(input.reason),
              gm: input.gm,
            },
            { files, entities: map, paths, calendar, party, base },
            ctx,
            cryptoRng,
          ),
        );
        return yield* sightReply(store, lens, r, "item", "itemLine");
      }),
    ),
).pipe(
  Command.withDescription(
    "Roll an item on a table whose entries describe items, and make it: logged dice; undo takes it away",
  ),
);

export const item = Command.make("item", {}, () =>
  run(
    Effect.gen(function* () {
      const store = yield* open;
      yield* requireModule(store, "items");
      const files = yield* tableFiles(store);
      const ids = [...files]
        .filter(
          ([, f]) =>
            f.parse.ok &&
            !f.parse.table.gm &&
            !f.gmLogged &&
            f.parse.table.entries.every((e) => itemEntryIssue(e.text) === null),
        )
        .map(([id]) => id)
        .sort();
      const st = yield* store.state;
      return {
        command: "item",
        revision: st.revision,
        data: { itemTables: ids },
        warnings: [],
        text: ids.length
          ? `Tables that describe items: ${ids.join(", ")}. Roll one with bardo item roll <table> --to <holder> or --at <place>.`
          : "No table describes items yet. Copy a starter one: bardo table add loot --from starter:items-gear",
      } satisfies Success;
    }),
  ),
).pipe(
  Command.withDescription("The tables item roll can roll (the items module)"),
  Command.withSubcommands([itemRoll]),
);
