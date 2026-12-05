import { readFileSync } from "node:fs";
import {
  bardoWrote,
  decideHandout,
  decidePlayerAdd,
  decidePlayerRemove,
  isRefusal,
  PLAYERS,
  PLAYERS_PATH,
  type Player,
  playersNow,
  type RecapLeak,
  spotlightOf,
  spotlightText,
} from "@bardo/core";
import { Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { bardoError, fromRefusal } from "../errors.ts";
import type { Success } from "../output.ts";
import type { Store } from "../store.ts";
import { leakCheck, sessionsOf } from "./session.ts";
import {
  committed,
  many,
  open,
  partySightLog,
  requireModule,
  run,
} from "./shared.ts";

/** The players at the table, from their file (none without one). */
const playersOf = (store: Store) =>
  Effect.gen(function* () {
    const text = yield* store.read(PLAYERS_PATH);
    const { events } = yield* store.logs;
    const now = playersNow(text, bardoWrote(events.lines, PLAYERS_PATH));
    if (isRefusal(now)) return yield* fromRefusal(now);
    return now;
  });

const playerLines = (
  players: readonly Player[],
  name: (id: string) => string,
) =>
  players.length === 0
    ? [
        'No players yet. Add each person at the table: bardo player add "<name>" --plays <character>.',
      ]
    : players.map(
        (p) => `  ${p.name} plays ${p.plays.map((c) => name(c)).join(", ")}`,
      );

const charName = (store: Store) =>
  Effect.gen(function* () {
    const { map } = yield* store.entities;
    return (id: string) => map.get(id)?.header.name ?? id;
  });

const add = Command.make(
  "add",
  {
    name: Argument.String("name").pipe(
      Argument.withDescription("The player's name, in quotes"),
    ),
    plays: many(
      "plays",
      "A party character they play (repeatable, or a comma list)",
    ),
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const store = yield* open;
        yield* requireModule(store, PLAYERS);
        const players = yield* playersOf(store);
        const { party } = yield* store.config;
        const { map } = yield* store.entities;
        const r = yield* store.commit(() =>
          decidePlayerAdd(
            { name: input.name, plays: input.plays },
            { players, party, entities: map },
          ),
        );
        const name = yield* charName(store);
        const o = r.plan.output;
        return committed(
          r,
          `${o.playerName} joins the table, playing ${o.playsCharacters.map(name).join(", ")}. A player's name is table information: no view of the story names them.`,
        );
      }),
    ),
).pipe(Command.withDescription("Seat a player, with the characters they play"));

const remove = Command.make(
  "remove",
  {
    name: Argument.String("name").pipe(
      Argument.withDescription("The player's name"),
    ),
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const store = yield* open;
        yield* requireModule(store, PLAYERS);
        const players = yield* playersOf(store);
        const { map } = yield* store.entities;
        const r = yield* store.commit(() =>
          decidePlayerRemove({ name: input.name }, { players, entities: map }),
        );
        return committed(
          r,
          `${r.plan.output.playerName} leaves the table. Their handouts are kept.`,
        );
      }),
    ),
).pipe(Command.withDescription("A player leaves the table"));

export const player = Command.make("player", {}, () =>
  run(
    Effect.gen(function* () {
      const store = yield* open;
      yield* requireModule(store, PLAYERS);
      const players = yield* playersOf(store);
      const name = yield* charName(store);
      return {
        command: "player",
        revision: (yield* store.state).revision,
        data: { playerList: players },
        warnings: [],
        text: [
          ...(players.length ? ["The players at the table:"] : []),
          ...playerLines(players, name),
        ].join("\n"),
      } satisfies Success;
    }),
  ),
).pipe(
  Command.withDescription(
    "The players at the table and the characters each plays",
  ),
  Command.withSubcommands([add, remove]),
);

/** The spotlight this session, from the party's sight log alone. */
export const spotlightNow = (store: Store) =>
  Effect.gen(function* () {
    const players = yield* playersOf(store);
    const sessions = yield* sessionsOf(store);
    const running = sessions.find((s) => s.end === null);
    const since = running?.start ?? sessions.at(-1)?.start ?? 0;
    return spotlightOf(yield* partySightLog(store), players, since);
  });

export const spotlight = Command.make("spotlight", {}, () =>
  run(
    Effect.gen(function* () {
      const store = yield* open;
      yield* requireModule(store, PLAYERS);
      const s = yield* spotlightNow(store);
      return {
        command: "spotlight",
        revision: (yield* store.state).revision,
        data: s,
        warnings: [],
        text: spotlightText(s).join("\n"),
      } satisfies Success;
    }),
  ),
).pipe(
  Command.withDescription(
    "Who has had the spotlight this session, and who has had the least",
  ),
);

export const handout = Command.make(
  "handout",
  {
    player: Argument.String("player").pipe(
      Argument.withDescription("The player it is for"),
    ),
    text: Argument.String("text").pipe(
      Argument.withDescription("What it says, in quotes (or --file)"),
      Argument.optional,
    ),
    file: Flag.String("file").pipe(
      Flag.withDescription("Read what it says from this file"),
      Flag.optional,
    ),
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const store = yield* open;
        yield* requireModule(store, PLAYERS);
        const path = Option.getOrNull(input.file);
        if ((path === null) === Option.isNone(input.text))
          return yield* bardoError(
            "USAGE",
            "Give the handout's text in quotes, or --file <path>, not both.",
          );
        const text =
          path === null
            ? Option.getOrElse(input.text, () => "")
            : yield* Effect.try({
                try: () => readFileSync(path, "utf8"),
                catch: () =>
                  bardoError(
                    "USAGE",
                    "The handout file cannot be read.",
                    "Pass a readable text file.",
                  ),
              });
        const players = yield* playersOf(store);
        const { map } = yield* store.entities;
        const given = new Map<string, number[]>();
        for (const p of players)
          given.set(
            p.id,
            (yield* store.listMarkdown(`handouts/${p.id}`)).flatMap((n) =>
              /^[1-9]\d{0,2}\.md$/.test(n) ? [Number(n.slice(0, -3))] : [],
            ),
          );
        const leaks = yield* leakCheck(store);
        const byHolder = new Map<string, (t: string) => RecapLeak | null>();
        // only party characters have a view of their own (a hand edit may leave one out)
        const party = new Set((yield* store.config).party);
        for (const holder of new Set(players.flatMap((p) => p.plays)))
          if (party.has(holder))
            byHolder.set(
              holder,
              yield* leakCheck(store, { kind: "character", id: holder }),
            );
        const r = yield* store.commitWitnessed(({ ctx, knowledge }) =>
          decideHandout(
            { player: input.player, text },
            {
              players,
              given: (id) => given.get(id) ?? [],
              knowledge,
              entities: map,
              leaks,
              leaksOf: (h) => byHolder.get(h),
            },
            ctx,
          ),
        );
        const o = r.plan.output;
        const name = yield* charName(store);
        return committed(
          r,
          `Handout ${o.handoutNo} for ${o.playerName} is in ${o.handoutPath}: show it to them alone. ${o.playsCharacters.map(name).join(" and ")} now know${o.playsCharacters.length === 1 ? "s" : ""} it; every other view reads only that a handout was given.`,
        );
      }),
    ),
).pipe(
  Command.withDescription(
    "Write a handout for one player alone: their characters learn it",
  ),
);
