import { isValidId } from "../campaign/path.ts";
import { isRecord } from "../guards.ts";
import { LINE_CONTROL } from "../text.ts";

/**
 * Puzzles (module puzzles): a riddle, a lock or a cipher, its solution, the hints given in order,
 * the answers tried, and whether it is solved. Kept in the engine state (.bardo/state.json) with
 * the clocks, so undo restores them. The solution is the GM's and no player view reads it. What
 * the party knows of a puzzle is a fact of it (`puzzle:<id>#text`, `#status`, `#hints`,
 * `#hint.<n>`, `#attempts`), under the belief rule every fact follows.
 */
export interface Puzzle {
  readonly id: string;
  readonly text: string;
  /** The answer, or several split by `|`, compared as puzzleAnswer reads them. */
  readonly solution: string;
  /** The GM's alone, until it is revealed: no player view shows it. */
  readonly gm?: true;
  /** The hints given, in order. */
  readonly hints: readonly string[];
  readonly attempts: number;
  readonly solved?: true;
  /** The quest step it completes when solved. */
  readonly quest?: { readonly id: string; readonly step: number };
  /** The clue it points to (a link, for the GM). */
  readonly clue?: string;
  /** Where it is: those there perceive what is done with it (absent on a puzzle made before). */
  readonly at?: string;
  readonly made: number;
}

export const MAX_PUZZLES = 100;
export const MAX_HINTS = 12;
export const MAX_PUZZLE_TEXT = 300;
export const MAX_SOLUTION = 200;
export const MAX_ATTEMPTS = 10_000;

/** The holder of a puzzle's facts: never an entity's id. */
export const puzzleHolder = (id: string) => `puzzle:${id}`;

const isQuestId = (s: string) => /^q\d{1,15}(?:-\d{1,3})?$/.test(s);
const isClueId = (s: string) => /^cl\d{1,15}(?:-\d{1,3})?$/.test(s);

/** One line of text a puzzle holds: its riddle, a hint, an answer tried. */
export const validPuzzleText = (
  s: unknown,
  max = MAX_PUZZLE_TEXT,
): s is string =>
  typeof s === "string" &&
  s.trim() === s &&
  s.length > 0 &&
  s.length <= max &&
  !LINE_CONTROL.test(s);

/**
 * How an answer is compared, the player's and the solution's alike: Unicode compatibility form,
 * accents dropped, lower case, every run of what is not a letter or a digit one space, trimmed,
 * and a leading "a", "an" or "the" dropped. So "The Moon!" and "moon" are one answer, "moon" and
 * "moons" are two.
 */
export function puzzleAnswer(s: string): string {
  return (
    s
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim()
      // every leading article: stripping one could leave another, and the answer read twice differ
      .replace(/^(?:(?:a|an|the) )+/, "")
  );
}

/** The answers a solution accepts: each of its `|` parts, normalised, the empty ones left out. */
export const solutionAnswers = (solution: string) =>
  solution
    .split("|")
    .map(puzzleAnswer)
    .filter((a) => a !== "");

/** Whether an answer solves the puzzle, as puzzleAnswer reads both. */
export const solves = (p: Pick<Puzzle, "solution">, answer: string) => {
  const a = puzzleAnswer(answer);
  return a !== "" && solutionAnswers(p.solution).includes(a);
};

export function parsePuzzle(x: unknown): Puzzle | null {
  if (!isRecord(x)) return null;
  const { id, text, solution, hints, attempts, made } = x;
  if (
    typeof id !== "string" ||
    !isValidId(id) ||
    !validPuzzleText(text) ||
    !validPuzzleText(solution, MAX_SOLUTION) ||
    solutionAnswers(solution).length === 0 ||
    !Array.isArray(hints) ||
    hints.length > MAX_HINTS ||
    !hints.every((h) => validPuzzleText(h)) ||
    !Number.isSafeInteger(attempts) ||
    (attempts as number) < 0 ||
    (attempts as number) > MAX_ATTEMPTS ||
    !Number.isSafeInteger(made) ||
    (x.gm !== undefined && x.gm !== true) ||
    (x.solved !== undefined && x.solved !== true)
  )
    return null;
  let quest: Puzzle["quest"];
  if (x.quest !== undefined) {
    const q = x.quest;
    if (
      !isRecord(q) ||
      typeof q.id !== "string" ||
      !isQuestId(q.id) ||
      !Number.isSafeInteger(q.step) ||
      (q.step as number) < 1
    )
      return null;
    quest = { id: q.id, step: q.step as number };
  }
  if (x.clue !== undefined && (typeof x.clue !== "string" || !isClueId(x.clue)))
    return null;
  if (x.at !== undefined && (typeof x.at !== "string" || !isValidId(x.at)))
    return null;
  return {
    id,
    text,
    solution,
    ...(x.gm === true ? { gm: true as const } : {}),
    hints: hints as string[],
    attempts: attempts as number,
    ...(x.solved === true ? { solved: true as const } : {}),
    ...(quest ? { quest } : {}),
    ...(typeof x.clue === "string" ? { clue: x.clue } : {}),
    ...(typeof x.at === "string" ? { at: x.at } : {}),
    made: made as number,
  };
}
