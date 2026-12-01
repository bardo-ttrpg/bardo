import { isRecord } from "../guards.ts";
import { type FactChange, factChangesOf } from "../log/factChanges.ts";

/** A puzzle party characters came upon as they arrived where it is: its facts, and who learned them. */
export interface PuzzleMet {
  readonly id: string;
  readonly changes: readonly FactChange[];
  readonly witnesses: readonly string[];
}

/** The puzzles an event's arrivals came upon (`data.puzzlesMet`), as factHistory reads them. */
export function puzzlesMetOf(
  data: Readonly<Record<string, unknown>>,
): PuzzleMet[] {
  const met = data.puzzlesMet;
  return Array.isArray(met)
    ? met.flatMap((m) =>
        isRecord(m) && typeof m.id === "string" && Array.isArray(m.witnesses)
          ? [
              {
                id: m.id,
                changes: factChangesOf(m),
                witnesses: m.witnesses.filter(
                  (w): w is string => typeof w === "string",
                ),
              },
            ]
          : [],
      )
    : [];
}
