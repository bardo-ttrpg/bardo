import { isValidId } from "../campaign/path.ts";
import { isRefusal, type Refusal, refuse } from "../errors.ts";
import type { FactChange } from "../log/factChanges.ts";
import type { EngineState } from "../state.ts";
import {
  MAX_HINTS,
  MAX_PUZZLES,
  MAX_SOLUTION,
  type Puzzle,
  parsePuzzle,
  puzzleHolder,
  solutionAnswers,
  solves,
  validPuzzleText,
} from "../story/puzzles.ts";
import type { Quest } from "../story/quests.ts";
import type { CommitContext } from "../world.ts";
import { engineOf, type FileWrite, type Plan, plan } from "./plan.ts";
import { decideQuestStep } from "./quest.ts";

/** What a puzzle command reads besides the engine state: the party, and the quests a solve may move on. */
export interface PuzzleWorld {
  readonly party: readonly string[];
  readonly quests: readonly Quest[];
  /** The party characters standing at a place now; absent: the whole party sees every puzzle. */
  readonly present?: (place: string) => readonly string[];
  /** The one place where the whole party stands, or null when it is split or nowhere. */
  readonly partyPlace?: string | null;
  /** The places there are. */
  readonly places?: ReadonlySet<string>;
}

/**
 * Who perceives a puzzle's event, the one presence rule: nobody for a GM-only one; else the party
 * characters standing where the puzzle is, as for anything at a place (the one who answers must
 * be one of them); a puzzle made before puzzles had a place is the whole party's. Whoever
 * perceives an event of it comes upon the whole puzzle in it (factData).
 */
const seenBy = (p: Puzzle, world: PuzzleWorld) =>
  p.gm
    ? []
    : p.at === undefined || world.present === undefined
      ? [...world.party]
      : [...world.present(p.at)];

/** A puzzle as a reply shows it: never its solution. */
export interface PuzzleOutput {
  readonly puzzleId: string;
  readonly puzzleText: string;
  readonly gm: boolean;
  readonly puzzleStatus: "open" | "solved";
  readonly puzzleHints: readonly string[];
  readonly puzzleAttempts: number;
}

export interface PuzzleChangeOutput extends PuzzleOutput {
  readonly puzzleAction: string;
  /** Of an attempt: the answer tried, and whether it solved the puzzle. */
  readonly puzzleAnswer?: string;
  readonly solvedNow?: boolean;
  /** Of a hint: the hint given and its number. */
  readonly hintNo?: number;
  readonly hintText?: string;
}

const puzzlesOf = (e: EngineState): readonly Puzzle[] => e.puzzles ?? [];

export const puzzleOutput = (p: Puzzle): PuzzleOutput => ({
  puzzleId: p.id,
  puzzleText: p.text,
  gm: p.gm === true,
  puzzleStatus: p.solved ? "solved" : "open",
  puzzleHints: p.hints,
  puzzleAttempts: p.attempts,
});

/**
 * The puzzle `id`, or UNKNOWN_PUZZLE. Without --gm (`gm` false) a GM-only puzzle answers as one
 * that does not exist, so a refusal never says whether one does; with it, a puzzle before the
 * party is refused, as its change is no secret. `gm` null: either (reveal, the GM's own).
 */
export function puzzleOf(
  engine: EngineState,
  id: string,
  gm: boolean | null = null,
): Puzzle | Refusal {
  const p = puzzlesOf(engine).find((x) => x.id === id);
  if (p === undefined || (gm === false && p.gm))
    return refuse(
      "UNKNOWN_PUZZLE",
      `No puzzle has the id “${id}”.`,
      "List them with bardo puzzle list.",
    );
  if (gm === true && !p.gm)
    return refuse(
      "USAGE",
      `Puzzle ${id} is before the party: --gm is for a GM-only puzzle.`,
      "Leave out --gm.",
    );
  return p;
}

const change = (
  key: string,
  before: string | number | null,
  after: string | number,
): FactChange => ({ key, before, after, secret: false });

/** The facts an event changed on a puzzle, witnessed by the party unless it is the GM's alone. */
const factData = (
  p: Puzzle,
  _changes: readonly FactChange[],
  witnesses: readonly string[],
) => ({
  puzzle: p.id,
  id: puzzleHolder(p.id),
  gm: p.gm === true,
  ...(p.at === undefined ? {} : { at: p.at }),
  // the whole puzzle as it stands after the event: one who perceives any event of a puzzle comes
  // upon all of it there, whether they arrived, joined the party or saw nothing of it before
  changes: allFacts(p, null),
  witnesses: [...witnesses],
});

/** Everything the party knows of a puzzle, as facts: what reveal teaches. */
const allFacts = (p: Puzzle, from: Puzzle | null): FactChange[] => [
  change("text", from?.text ?? null, p.text),
  change("status", null, p.solved ? "solved" : "open"),
  change("hints", null, p.hints.length),
  ...p.hints.map((h, i) => change(`hint.${i + 1}`, null, h)),
  change("attempts", null, p.attempts),
];

/** The engine with `p` in it, written in the order state.json reads it back (parsePuzzle). */
const withPuzzle = (engine: EngineState, given: Puzzle): EngineState => {
  const p = parsePuzzle(given) ?? given;
  const list = puzzlesOf(engine);
  return {
    ...engine,
    puzzles: list.some((x) => x.id === p.id)
      ? list.map((x) => (x.id === p.id ? p : x))
      : [...list, p],
  };
};

const solvedRefusal = (p: Puzzle) =>
  refuse(
    "PUZZLE_SOLVED",
    `Puzzle ${p.id} is solved already.`,
    "bardo undo takes a solve back, if it was a mistake.",
  );

export interface PuzzleAddInput {
  readonly id: string;
  readonly text: string;
  readonly solution: string;
  readonly gm: boolean;
  readonly quest: string | null;
  readonly step: number | null;
  readonly clue: string | null;
  /** Where the puzzle is (the party's place when it stands at one). */
  readonly at?: string | null;
}

export function decidePuzzleAdd(
  input: PuzzleAddInput,
  world: PuzzleWorld,
  ctx: CommitContext,
): Plan<PuzzleChangeOutput> | Refusal {
  const engine = engineOf(ctx);
  if (!isValidId(input.id)) return refuse("BAD_ID");
  if (puzzlesOf(engine).some((p) => p.id === input.id))
    return refuse(
      "PUZZLE_EXISTS",
      `A puzzle has the id “${input.id}” already.`,
    );
  if (puzzlesOf(engine).length >= MAX_PUZZLES)
    return refuse(
      "TOO_LARGE",
      `A campaign has at most ${MAX_PUZZLES} puzzles.`,
    );
  if (!validPuzzleText(input.text))
    return refuse(
      "BAD_TEXT",
      "The puzzle is one line of up to 300 characters.",
    );
  if (
    !validPuzzleText(input.solution, MAX_SOLUTION) ||
    solutionAnswers(input.solution).length === 0
  )
    return refuse(
      "BAD_TEXT",
      "--solution is one line of up to 200 characters, with letters or digits: several answers split by |.",
    );
  if ((input.quest === null) !== (input.step === null))
    return refuse(
      "USAGE",
      "--quest and --step go together: the step solving it completes.",
    );
  if (input.quest !== null && input.gm)
    return refuse(
      "USAGE",
      "A GM-only puzzle completes no quest step: a step the party sees would tell them it was solved. Add the link to a puzzle before the party.",
    );
  if (input.quest !== null) {
    const q = world.quests.find((x) => x.id === input.quest);
    if (!q)
      return refuse("UNKNOWN_QUEST", `No quest has the id “${input.quest}”.`);
    // a secret quest moving when the party solves its riddle would tell them it exists; the GM
    // marks that step done with bardo quest step instead
    if (q.kind === "secret")
      return refuse(
        "USAGE",
        `Quest ${q.id} is secret: a puzzle the party solves completes no step of it.`,
        `Mark the step done yourself when it is solved: bardo quest step ${q.id} --done ${input.step}.`,
      );
    if (q.steps[(input.step ?? 0) - 1] === undefined)
      return refuse("UNKNOWN_STEP", `Quest ${q.id} has no step ${input.step}.`);
  }
  const at = input.at ?? world.partyPlace ?? null;
  // a GM-only puzzle is no one's until reveal, which takes its place then
  if (world.present !== undefined && at === null && !input.gm)
    return refuse(
      "USAGE",
      "The party stands at no one place: say where the puzzle is with --at <place>.",
    );
  if (at !== null && world.places !== undefined && !world.places.has(at))
    return refuse("UNKNOWN_ENTITY", `No place has the id “${at}”.`);
  if (input.clue !== null && !/^cl\d{1,15}(?:-\d{1,3})?$/.test(input.clue))
    return refuse("UNKNOWN_CLUE", `“${input.clue}” is not a clue id.`);
  const p: Puzzle = {
    id: input.id,
    text: input.text,
    solution: input.solution,
    ...(input.gm ? { gm: true as const } : {}),
    hints: [],
    attempts: 0,
    ...(input.quest !== null && input.step !== null
      ? { quest: { id: input.quest, step: input.step } }
      : {}),
    ...(input.clue !== null ? { clue: input.clue } : {}),
    ...(at !== null && world.present !== undefined ? { at } : {}),
    made: ctx.seq,
  };
  return plan({
    command: "puzzle",
    summary: `Puzzle ${p.id}${p.gm ? " [GM]" : ""}: ${p.text}`,
    data: {
      action: "add",
      ...factData(p, allFacts(p, null), seenBy(p, world)),
    },
    state: withPuzzle(engine, p),
    output: { ...puzzleOutput(p), puzzleAction: "add" },
  });
}

/**
 * `puzzle reveal`: a puzzle comes before the party characters where it is (`--at` gives a GM-only
 * one that has none its place), everything known of it with it: a GM-only one becomes public, a
 * public one is shown again to those there now.
 */
export function decidePuzzleReveal(
  input: { readonly id: string; readonly at?: string | null },
  world: PuzzleWorld,
  ctx: CommitContext,
): Plan<PuzzleChangeOutput> | Refusal {
  const engine = engineOf(ctx);
  const found = puzzleOf(engine, input.id);
  if (isRefusal(found)) return found;
  if (
    found.at !== undefined &&
    input.at !== undefined &&
    input.at !== null &&
    input.at !== found.at
  )
    return refuse(
      "USAGE",
      `Puzzle ${found.id} is at ${found.at} already: --at places only a puzzle that has no place.`,
    );
  const at = found.at ?? input.at ?? world.partyPlace ?? null;
  if (found.at === undefined && world.present !== undefined && at === null)
    return refuse(
      "USAGE",
      "The party stands at no one place: say where the puzzle is with --at <place>.",
    );
  if (at !== null && world.places !== undefined && !world.places.has(at))
    return refuse("UNKNOWN_ENTITY", `No place has the id “${at}”.`);
  const { gm: _, ...open } = found;
  const p: Puzzle = {
    ...open,
    ...(at !== null && world.present !== undefined ? { at } : {}),
  };
  const witnesses = seenBy(p, world);
  if (witnesses.length === 0)
    return refuse(
      "NOT_TOGETHER",
      `No party character is where puzzle ${p.id} is.`,
      found.gm
        ? "Reveal it once one of them is there: a GM-only puzzle comes before nobody by itself."
        : "Nothing to do: whoever arrives there comes upon it by themselves.",
    );
  return plan({
    command: "puzzle",
    summary: `Puzzle ${p.id} revealed: ${p.text}`,
    data: { action: "reveal", ...factData(p, allFacts(p, null), witnesses) },
    state: withPuzzle(engine, p),
    output: { ...puzzleOutput(p), puzzleAction: "reveal" },
  });
}

/**
 * A move's or journey's arrivals: the public puzzles where the party characters who moved arrive
 * come before them, everything known of each (the same rule as meeting what lies at a place), as
 * facts of the puzzle in the move's own event (`puzzlesMet`, read by factHistory).
 */
export function withPuzzleMeetings<O>(
  p: Plan<O> | Refusal,
  party: readonly string[],
  ctx: CommitContext,
): Plan<O> | Refusal {
  if (isRefusal(p)) return p;
  const to = p.data.to;
  const movers = Array.isArray(p.data.movers) ? p.data.movers : [];
  const arrivers = movers.filter(
    (m): m is string => typeof m === "string" && party.includes(m),
  );
  if (typeof to !== "string" || arrivers.length === 0) return p;
  const met = puzzlesOf(p.state ?? engineOf(ctx)).filter(
    (x) => !x.gm && x.at === to,
  );
  if (met.length === 0) return p;
  return {
    ...p,
    data: {
      ...p.data,
      puzzlesMet: met.map((x) => ({
        id: puzzleHolder(x.id),
        puzzle: x.id,
        changes: allFacts(x, null),
        witnesses: arrivers,
      })),
    },
  };
}

/** `puzzle hint add`: the next hint, given now; numbered in order, the party's once given. */
export function decidePuzzleHint(
  input: { readonly id: string; readonly text: string; readonly gm?: boolean },
  world: PuzzleWorld,
  ctx: CommitContext,
): Plan<PuzzleChangeOutput> | Refusal {
  const engine = engineOf(ctx);
  const found = puzzleOf(engine, input.id, input.gm === true);
  if (isRefusal(found)) return found;
  if (found.solved) return solvedRefusal(found);
  if (!validPuzzleText(input.text))
    return refuse("BAD_TEXT", "A hint is one line of up to 300 characters.");
  if (found.hints.length >= MAX_HINTS)
    return refuse("TOO_LARGE", `A puzzle has at most ${MAX_HINTS} hints.`);
  const p: Puzzle = { ...found, hints: [...found.hints, input.text] };
  const n = p.hints.length;
  return plan({
    command: "puzzle",
    summary: `Puzzle ${p.id}, hint ${n}${p.gm ? " [GM]" : ""}: ${input.text}`,
    data: {
      action: "hint",
      n,
      ...factData(
        p,
        [change(`hint.${n}`, null, input.text), change("hints", n - 1, n)],
        seenBy(p, world),
      ),
    },
    state: withPuzzle(engine, p),
    output: {
      ...puzzleOutput(p),
      puzzleAction: "hint",
      hintNo: n,
      hintText: input.text,
    },
  });
}

/** The quest step a solve completes, when it can still be: the quest file's new text. */
const stepDone = (
  p: Puzzle,
  world: PuzzleWorld,
  ctx: CommitContext,
): { readonly changes: readonly FileWrite[]; readonly done: boolean } => {
  if (!p.quest) return { changes: [], done: false };
  const r = decideQuestStep(
    { id: p.quest.id, text: null, done: p.quest.step },
    world.quests,
    ctx,
  );
  return isRefusal(r)
    ? { changes: [], done: false }
    : { changes: r.changes, done: true };
};

const solvedPlan = (
  found: Puzzle,
  p: Puzzle,
  extra: {
    readonly action: "attempt" | "solve";
    readonly summary: string;
    readonly changes: readonly FactChange[];
    readonly data: Readonly<Record<string, unknown>>;
    readonly output: Partial<PuzzleChangeOutput>;
    readonly witnesses: readonly string[];
  },
  world: PuzzleWorld,
  ctx: CommitContext,
): Plan<PuzzleChangeOutput> => {
  const step =
    p.solved && !found.solved
      ? stepDone(p, world, ctx)
      : { changes: [], done: false };
  return plan({
    command: "puzzle",
    summary: `${extra.summary}${step.done && p.quest ? `; quest ${p.quest.id} step ${p.quest.step} done` : ""}`,
    data: {
      action: extra.action,
      ...extra.data,
      ...factData(p, extra.changes, extra.witnesses),
      ...(step.done && p.quest ? { questStep: p.quest } : {}),
    },
    changes: step.changes,
    state: withPuzzle(engineOf(ctx), p),
    output: { ...puzzleOutput(p), puzzleAction: extra.action, ...extra.output },
  });
};

/**
 * `puzzle attempt`: an answer the party tries, logged. It solves the puzzle when it is one of the
 * solution's answers as normalAnswer reads both; the reply says only whether it did.
 */
export function decidePuzzleAttempt(
  input: {
    readonly id: string;
    readonly answer: string;
    readonly by: string | null;
    readonly gm?: boolean;
  },
  world: PuzzleWorld,
  ctx: CommitContext,
): Plan<PuzzleChangeOutput> | Refusal {
  const engine = engineOf(ctx);
  const found = puzzleOf(engine, input.id, input.gm === true);
  if (isRefusal(found)) return found;
  if (found.solved) return solvedRefusal(found);
  const answer = input.answer.trim();
  if (!validPuzzleText(answer, MAX_SOLUTION))
    return refuse("BAD_TEXT", "An answer is one line of up to 200 characters.");
  if (input.by !== null && !world.party.includes(input.by))
    return refuse("NOT_A_CHARACTER", `“${input.by}” is not a party character.`);
  const witnesses = seenBy(found, world);
  if (!found.gm && witnesses.length === 0)
    return refuse(
      "NOT_TOGETHER",
      `No party character is where puzzle ${found.id} is.`,
      "Move one of them there first.",
    );
  if (!found.gm && input.by !== null && !witnesses.includes(input.by))
    return refuse(
      "NOT_TOGETHER",
      `${input.by} is not where puzzle ${found.id} is.`,
      "Move them there first, or give one who is there with --by.",
    );
  const right = solves(found, answer);
  const p: Puzzle = {
    ...found,
    attempts: found.attempts + 1,
    ...(right ? { solved: true as const } : {}),
  };
  return solvedPlan(
    found,
    p,
    {
      action: "attempt",
      summary: `${input.by ?? "The party"} tried “${answer}” on puzzle ${p.id}${p.gm ? " [GM]" : ""}: ${right ? "solved" : "not solved"}`,
      changes: [
        change("attempts", found.attempts, p.attempts),
        ...(right ? [change("status", "open", "solved")] : []),
      ],
      data: { answer, by: input.by, solved: right },
      output: { puzzleAnswer: answer, solvedNow: right },
      witnesses,
    },
    world,
    ctx,
  );
}

/** `puzzle solve`: the GM marks it solved, for an answer right in spirit. */
export function decidePuzzleSolve(
  input: {
    readonly id: string;
    readonly reason: string | null;
    readonly gm?: boolean;
  },
  world: PuzzleWorld,
  ctx: CommitContext,
): Plan<PuzzleChangeOutput> | Refusal {
  const engine = engineOf(ctx);
  const found = puzzleOf(engine, input.id, input.gm === true);
  if (isRefusal(found)) return found;
  if (found.solved) return solvedRefusal(found);
  if (input.reason !== null && !validPuzzleText(input.reason, 200))
    return refuse(
      "BAD_TEXT",
      "--reason must be one line of up to 200 characters.",
    );
  const p: Puzzle = { ...found, solved: true };
  return solvedPlan(
    found,
    p,
    {
      action: "solve",
      summary: `Puzzle ${p.id} solved${p.gm ? " [GM]" : ""}${input.reason ? ` (${input.reason})` : ""}`,
      changes: [change("status", "open", "solved")],
      data: { reason: input.reason },
      output: {},
      witnesses: seenBy(p, world),
    },
    world,
    ctx,
  );
}

/** The GM's list: every puzzle, its solution, links and state. */
export const puzzleGmView = (p: Puzzle) => ({
  ...puzzleOutput(p),
  puzzleSolution: p.solution,
  ...(p.quest ? { quest: p.quest } : {}),
  ...(p.clue ? { clue: p.clue } : {}),
});
