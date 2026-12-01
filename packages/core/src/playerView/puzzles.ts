import type { SeenEvent } from "../sight/sight.ts";
import { seenFacts } from "./beliefs.ts";

/** A puzzle as a player view knows it: never its solution, which is no fact of it. */
export interface SeenPuzzle {
  readonly puzzleId: string;
  readonly puzzleText: string;
  readonly puzzleStatus: string;
  readonly puzzleHints: readonly string[];
  readonly puzzleAttempts: number;
}

const HOLDER = "puzzle:";

/**
 * The puzzles a player view knows, from its sight log alone (seenFacts, the rule every fact
 * follows): each puzzle it has news of, with the hints it was given, in order. A puzzle it has
 * no news of (the GM's alone) is not in it.
 */
export function seenPuzzles(log: readonly SeenEvent[]): SeenPuzzle[] {
  const by = new Map<string, Map<string, string | number | boolean | null>>();
  for (const [k, v] of seenFacts(log)) {
    if (!k.startsWith(HOLDER)) continue;
    const at = k.indexOf("#");
    const id = k.slice(HOLDER.length, at);
    const facts = by.get(id) ?? new Map();
    facts.set(k.slice(at + 1), v);
    by.set(id, facts);
  }
  return [...by].flatMap(([id, f]) => {
    const text = f.get("text");
    if (typeof text !== "string") return [];
    const n = Number(f.get("hints") ?? 0);
    const hints = Array.from(
      { length: Number.isSafeInteger(n) ? n : 0 },
      (_, i) => f.get(`hint.${i + 1}`),
    ).filter((h): h is string => typeof h === "string");
    return [
      {
        puzzleId: id,
        puzzleText: text,
        puzzleStatus: String(f.get("status") ?? "open"),
        puzzleHints: hints,
        puzzleAttempts: Number(f.get("attempts") ?? 0),
      },
    ];
  });
}
