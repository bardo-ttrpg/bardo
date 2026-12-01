import {
  type Claim,
  decidePuzzleAdd,
  decidePuzzleAttempt,
  decidePuzzleHint,
  decidePuzzleReveal,
  decidePuzzleSolve,
  defaultEngine,
  engineOf,
  type Lens,
  PARTY_VIEWER,
  type PuzzleChangeOutput,
  type PuzzleWorld,
  parseEngine,
  placeOf,
  puzzleGmView,
  readLine,
  type SeenPuzzle,
  seenPuzzles,
  sightLogOf,
  standingAt,
  storedSight,
} from "@bardo/core";
import { Effect, type Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { bardoError } from "../errors.ts";
import { viewLens } from "../lens.ts";
import type { Success } from "../output.ts";
import type { Store } from "../store.ts";
import { questsOf } from "./quest.ts";
import {
  asFlag,
  calendarOf,
  clockNow,
  gmFlag,
  gmMark,
  gmReplyFlag,
  open,
  opt,
  requireModule,
  run,
  unseenText,
  viewSpec,
  waitsForSetup,
} from "./shared.ts";

export const PUZZLES = "puzzles";

const onGmPuzzle = Flag.Boolean("gm").pipe(
  Flag.withDescription(
    "On a GM-only puzzle: the change is the GM's secret, and nobody sees it (never show that output to the player)",
  ),
  Flag.withDefault(false),
);

const idArg = Argument.String("id").pipe(
  Argument.withDescription("The puzzle's id"),
);

/** The puzzles a view knows: the GM's every one, with its solution; a player view's from its sight log alone. */
const puzzlesSeen = (store: Store, spec: Parameters<typeof viewLens>[1]) =>
  Effect.gen(function* () {
    const { lens, claims } = yield* viewLens(store, spec, "fail-closed");
    if (lens.kind === "gm") {
      const engine = parseEngine(yield* store.state) ?? defaultEngine;
      return { lens, puzzles: (engine.puzzles ?? []).map(puzzleGmView) };
    }
    const { events, dice } = yield* store.logs;
    const log = sightLogOf(lens, {
      events: events.lines,
      dice: dice.lines,
      claims: claims as readonly Claim[],
    });
    return {
      lens,
      puzzles: seenPuzzles(log).map(
        (p): SeenPuzzle => ({
          ...p,
          puzzleText: readLine(p.puzzleText, lens),
          puzzleHints: p.puzzleHints.map((h) => readLine(h, lens)),
        }),
      ),
    };
  });

const lineOf = (p: SeenPuzzle & { puzzleSolution?: string; gm?: boolean }) =>
  `${p.puzzleId}: ${p.puzzleText} (${p.puzzleStatus}${p.puzzleHints.length ? `, ${p.puzzleHints.length} hint(s)` : ""}${p.puzzleAttempts ? `, ${p.puzzleAttempts} attempt(s)` : ""})${p.gm ? " [GM only]" : ""}${p.puzzleSolution !== undefined ? ` solution: ${p.puzzleSolution}` : ""}`;

const listBody = (input: { as: Option.Option<string>; gm: boolean }) =>
  run(
    Effect.gen(function* () {
      const store = yield* open;
      yield* requireModule(store, PUZZLES);
      const v = yield* puzzlesSeen(store, yield* viewSpec(input));
      return {
        command: "puzzle",
        revision: (yield* store.state).revision,
        data: { puzzleList: v.puzzles },
        warnings: [],
        text: gmMark(
          v.lens.view,
          v.puzzles.length
            ? v.puzzles.map(lineOf).join("\n")
            : "No puzzle the view knows of. Add one with bardo puzzle add.",
        ),
      } satisfies Success;
    }),
    { gm: input.gm },
  );

const list = Command.make("list", { as: asFlag, gm: gmFlag }, listBody).pipe(
  Command.withDescription(
    "The puzzles the view knows; --gm every one, with its solution",
  ),
);

const show = Command.make(
  "show",
  { id: idArg, as: asFlag, gm: gmFlag },
  (input) =>
    run(
      Effect.gen(function* () {
        const store = yield* open;
        yield* requireModule(store, PUZZLES);
        const v = yield* puzzlesSeen(store, yield* viewSpec(input));
        const p = v.puzzles.find((x) => x.puzzleId === input.id);
        if (!p)
          return yield* bardoError(
            "UNKNOWN_PUZZLE",
            `No puzzle has the id “${input.id}”.`,
            "List them with bardo puzzle list.",
          );
        return {
          command: "puzzle",
          revision: (yield* store.state).revision,
          data: p,
          warnings: [],
          text: gmMark(
            v.lens.view,
            [
              lineOf(p),
              ...p.puzzleHints.map((h, i) => `  hint ${i + 1}: ${h}`),
            ].join("\n"),
          ),
        } satisfies Success;
      }),
      { gm: input.gm },
    ),
).pipe(
  Command.withDescription(
    "One puzzle, its hints and attempts as the view knows them",
  ),
);

/**
 * Commits a puzzle change. A GM-only puzzle's reply is the GM's view (it names it); a public
 * one's is what the party saw, which is all of it but the solution, which no reply holds.
 */
const change = (
  decide: (
    world: PuzzleWorld,
    ctx: Parameters<Parameters<Store["commit"]>[0]>[0],
  ) => ReturnType<typeof decidePuzzleHint>,
  text: (o: PuzzleChangeOutput, lens: Lens) => string,
  gate: Readonly<Record<string, unknown>>,
  gmReply = false,
) =>
  run(
    Effect.gen(function* () {
      const store = yield* open;
      yield* requireModule(store, PUZZLES);
      yield* waitsForSetup(store, "puzzle", gate);
      const config = yield* store.config;
      const quests = yield* questsOf(store);
      const { map } = yield* store.entities;
      const { calendar } = yield* calendarOf(store);
      const r = yield* store.commit((ctx) => {
        // who stands where now: those at a puzzle's place perceive what is done with it
        const standing = standingAt(map, calendar, engineOf(ctx).clock);
        const placeOfChar = (id: string) => {
          const e = standing.get(id);
          return e ? placeOf(e, standing) : null;
        };
        const at = new Set(config.party.map(placeOfChar));
        return decide(
          {
            party: config.party,
            quests,
            present: (place) =>
              config.party.filter((c) => placeOfChar(c) === place),
            partyPlace: at.size === 1 ? ([...at][0] ?? null) : null,
            places: new Set(
              [...map.values()]
                .filter((e) => e.header.kind === "place")
                .map((e) => e.header.id),
            ),
          },
          ctx,
        );
      });
      const gmView = r.plan.output.gm || gmReply;
      // a change no party character perceived answers as any far change does
      if (!gmView) {
        const { events } = yield* store.logs;
        const e = events.lines.find((x) => x.seq === r.seq);
        const sight = e ? storedSight(e, PARTY_VIEWER, config.party) : null;
        if (!sight?.line)
          return {
            command: "puzzle",
            revision: r.seq,
            data: { seen: false, line: null, clock: yield* clockNow(store) },
            warnings: [],
            text: unseenText({
              seen: false,
              line: null,
              clock: yield* clockNow(store),
            }),
          } satisfies Success;
      }
      const { lens, claims } = yield* viewLens(
        store,
        gmView ? { kind: "gm" } : { kind: "party" },
        "fail-closed",
      );
      const o = r.plan.output;
      // the party's reply is the puzzle as its sight log has it now, never the engine's whole
      // puzzle (hints written where nobody stood are no part of it)
      const { events, dice } = yield* store.logs;
      const seen = gmView
        ? null
        : (seenPuzzles(
            sightLogOf(lens, {
              events: events.lines,
              dice: dice.lines,
              claims: claims as readonly Claim[],
            }),
          ).find((x) => x.puzzleId === o.puzzleId) ?? null);
      const known = seen ?? {
        puzzleText: o.puzzleText,
        puzzleHints: o.puzzleHints,
        puzzleStatus: o.puzzleStatus,
        puzzleAttempts: o.puzzleAttempts,
      };
      const shown = {
        ...o,
        puzzleText: readLine(known.puzzleText, lens),
        puzzleHints: known.puzzleHints.map((h) => readLine(h, lens)),
        puzzleStatus: known.puzzleStatus as typeof o.puzzleStatus,
        puzzleAttempts: known.puzzleAttempts,
      };
      return {
        command: "puzzle",
        revision: r.seq,
        data: shown,
        warnings: [...r.plan.warnings],
        text: gmMark(gmView ? "gm" : "party", text(shown, lens)),
      } satisfies Success;
    }),
    { gm: false },
  );

const add = Command.make(
  "add",
  {
    id: idArg,
    text: Argument.String("text").pipe(
      Argument.withDescription(
        "The riddle, the lock or the cipher, as the party meets it",
      ),
    ),
    solution: Flag.String("solution").pipe(
      Flag.withDescription(
        "The answer, the GM's alone (several split by |); no player view shows it",
      ),
    ),
    gm: Flag.Boolean("gm").pipe(
      Flag.withDescription(
        "A GM-only puzzle, not yet before the party (bardo puzzle reveal brings it)",
      ),
      Flag.withDefault(false),
    ),
    quest: Flag.String("quest").pipe(
      Flag.withDescription("The quest whose step solving it completes"),
      Flag.optional,
    ),
    step: Flag.Int("step").pipe(
      Flag.withDescription("That step's number"),
      Flag.optional,
    ),
    clue: Flag.String("clue").pipe(
      Flag.withDescription("The clue it points to (a link for the GM)"),
      Flag.optional,
    ),
    at: Flag.String("at").pipe(
      Flag.withDescription(
        "Where it is (default: where the party stands); those there see what is done with it",
      ),
      Flag.optional,
    ),
  },
  (input) =>
    change(
      (world, ctx) =>
        decidePuzzleAdd(
          {
            id: input.id,
            text: input.text,
            solution: input.solution,
            gm: input.gm,
            quest: opt(input.quest),
            step: opt(input.step),
            clue: opt(input.clue),
            at: opt(input.at),
          },
          world,
          ctx,
        ),
      (o) =>
        `Added the ${o.gm ? "GM-only " : ""}puzzle ${o.puzzleId}: ${o.puzzleText}`,
      { action: "add" },
    ),
).pipe(
  Command.withDescription(
    "Write a puzzle, its solution kept from every player view",
  ),
);

const reveal = Command.make(
  "reveal",
  {
    id: idArg,
    at: Flag.String("at").pipe(
      Flag.withDescription(
        "Where a GM-only puzzle without a place is (default: where the party stands)",
      ),
      Flag.optional,
    ),
    gmReply: gmReplyFlag,
  },
  (input) =>
    change(
      (world, ctx) =>
        decidePuzzleReveal({ id: input.id, at: opt(input.at) }, world, ctx),
      (o) => `Puzzle ${o.puzzleId} is before the party: ${o.puzzleText}`,
      { action: "reveal" },
      input.gmReply,
    ),
).pipe(Command.withDescription("Bring a GM-only puzzle before the party"));

const hintAdd = Command.make(
  "add",
  {
    id: idArg,
    text: Argument.String("text").pipe(
      Argument.withDescription("The hint, given now"),
    ),
    gm: onGmPuzzle,
    gmReply: gmReplyFlag,
  },
  (input) =>
    change(
      (world, ctx) =>
        decidePuzzleHint(
          { id: input.id, text: input.text, gm: input.gm },
          world,
          ctx,
        ),
      (o) => `Puzzle ${o.puzzleId}, hint ${o.hintNo}: ${o.hintText}`,
      { action: "hint" },
      input.gmReply,
    ),
).pipe(
  Command.withDescription(
    "Give the puzzle's next hint, numbered in order; the party's once given",
  ),
);

const hint = Command.make("hint").pipe(
  Command.withDescription("The puzzle's hints: add gives the next one"),
  Command.withSubcommands([hintAdd]),
);

const attempt = Command.make(
  "attempt",
  {
    id: idArg,
    answer: Argument.String("answer").pipe(
      Argument.withDescription("The answer the party tries"),
    ),
    by: Flag.String("by").pipe(
      Flag.withDescription("The party character who answers"),
      Flag.optional,
    ),
    gm: onGmPuzzle,
    gmReply: gmReplyFlag,
  },
  (input) =>
    change(
      (world, ctx) =>
        decidePuzzleAttempt(
          {
            id: input.id,
            answer: input.answer,
            by: opt(input.by),
            gm: input.gm,
          },
          world,
          ctx,
        ),
      (o) => `“${o.puzzleAnswer}”: ${o.solvedNow ? "solved" : "not solved"}.`,
      { action: "attempt" },
      input.gmReply,
    ),
).pipe(
  Command.withDescription(
    "Try an answer: logged, and compared with the solution in lower case, without accents, punctuation or a leading a, an, the; the reply says only solved or not",
  ),
);

const solve = Command.make(
  "solve",
  {
    id: idArg,
    reason: Flag.String("reason").pipe(
      Flag.withDescription("Why it counts as solved"),
      Flag.optional,
    ),
    gm: onGmPuzzle,
    gmReply: gmReplyFlag,
  },
  (input) =>
    change(
      (world, ctx) =>
        decidePuzzleSolve(
          { id: input.id, reason: opt(input.reason), gm: input.gm },
          world,
          ctx,
        ),
      (o) => `Puzzle ${o.puzzleId} is solved.`,
      { action: "solve" },
      input.gmReply,
    ),
).pipe(
  Command.withDescription(
    "Mark a puzzle solved, for an answer right in spirit",
  ),
);

export const puzzle = Command.make(
  "puzzle",
  { as: asFlag, gm: gmFlag },
  listBody,
).pipe(
  Command.withDescription(
    "Puzzles (module puzzles): list, show, add, reveal, hint add, attempt, solve; the solution is the GM's alone",
  ),
  Command.withSubcommands([list, show, add, reveal, hint, attempt, solve]),
);
