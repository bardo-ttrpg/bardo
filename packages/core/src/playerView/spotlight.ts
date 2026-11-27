import type { SeenEvent } from "../sight/sight.ts";
import { undoneIn } from "./rerolls.ts";

/** A player as the spotlight counts them: a name and the characters they play. */
export interface SpotlightPlayer {
  readonly name: string;
  readonly plays: readonly string[];
}

export interface SpotlightLine {
  readonly playerName: string;
  readonly spotlightCount: number;
}

export interface Spotlight {
  readonly spotlightLines: readonly SpotlightLine[];
  /** The players who have had the least, when the balance is uneven; none when it is even. */
  readonly spotlightLeast: readonly string[];
  /** The event the count starts after: the play session's start, or 0 for the whole log. */
  readonly sinceEvent: number;
}

/**
 * The spotlight: how many events each player's characters acted in since the play session began
 * (their rolls and checks, their moves, gives and tellings), from the party's sight log alone, so
 * no GM-only event counts and none the party did not see. An event counts once per player, and
 * an event an undo took back counts for nothing.
 */
export function spotlightOf(
  log: readonly SeenEvent[],
  players: readonly SpotlightPlayer[],
  since: number,
): Spotlight {
  const undone = undoneIn(log);
  const counted = log.filter(
    (s) =>
      s.seq > since &&
      s.sight.line !== null &&
      s.sight.undoes === undefined &&
      !undone.has(s.seq),
  );
  const spotlightLines = players.map((p) => ({
    playerName: p.name,
    spotlightCount: counted.filter((s) =>
      (s.sight.actors ?? []).some((a) => p.plays.includes(a)),
    ).length,
  }));
  const counts = spotlightLines.map((l) => l.spotlightCount);
  const least = Math.min(...counts);
  const even = counts.every((c) => c === least);
  return {
    spotlightLines,
    spotlightLeast:
      players.length < 2 || even
        ? []
        : spotlightLines
            .filter((l) => l.spotlightCount === least)
            .map((l) => l.playerName),
    sinceEvent: since,
  };
}

const times = (n: number) => `${n} action${n === 1 ? "" : "s"}`;
const andList = (xs: readonly string[]) =>
  xs.length <= 1
    ? (xs[0] ?? "")
    : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`;

/** The spotlight in plain words: each player's count, and who should have the next scene. */
export function spotlightText(s: Spotlight): string[] {
  if (s.spotlightLines.length === 0)
    return ['No players yet: bardo player add "<name>" --plays <character>.'];
  const counts = s.spotlightLines
    .map((l) => `${l.playerName} ${times(l.spotlightCount)}`)
    .join(", ");
  return [
    `This session: ${counts}.`,
    s.spotlightLeast.length === 0
      ? s.spotlightLines.length < 2
        ? "One player: the spotlight is theirs."
        : "The spotlight is even."
      : `${andList(s.spotlightLeast)} ${s.spotlightLeast.length === 1 ? "has" : "have"} had the least: give ${s.spotlightLeast.length === 1 ? "their characters" : "each of them"} the next moment.`,
  ];
}
