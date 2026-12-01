import type { SeenEvent } from "../sight/sight.ts";
import { type Namer, readLine } from "./history.ts";
import { undoneIn } from "./rerolls.ts";

/** The events a view saw that it still reads: each with a line, but undos and what they took back. */
const standing = (log: readonly SeenEvent[]) => {
  const undone = undoneIn(log);
  return log.filter(
    (s) =>
      s.sight.line !== null &&
      s.sight.undoes === undefined &&
      !undone.has(s.seq),
  );
};

/**
 * What the events a view saw make known to it (who, where, what, the places a viewer left), from
 * its sight log alone: each line's names, but those of a line undone since. Scene, the sheets,
 * search and the recap's leak check know these entities (commands/known.ts).
 */
export const namedInLog = (log: readonly SeenEvent[]): ReadonlySet<string> =>
  new Set(standing(log).flatMap((s) => s.sight.names.map((n) => n.id)));

/**
 * The brief's "Since the session began": each event since event `since` the view saw and that no
 * undo took back, newest first, as `ev-<n> <command>: <line>` (at most `max`).
 */
export const seenSinceLines = (
  log: readonly SeenEvent[],
  since: number,
  namer: Namer,
  max = 40,
): string[] =>
  standing(log)
    .filter((s) => s.seq >= since)
    .map(
      (s) =>
        `ev-${s.seq} ${s.sight.command}: ${readLine(s.sight.line ?? "", namer)}`,
    )
    .reverse()
    .slice(0, max);

/**
 * What a search finds in the history a view saw: every line it read (an undo's included) of an
 * event no undo took back, read as the view names things now.
 */
export const seenHistory = (
  log: readonly SeenEvent[],
  namer: Namer,
): { readonly id: string; readonly text: string }[] => {
  const undone = undoneIn(log);
  return log.flatMap((s) =>
    s.sight.line === null || undone.has(s.seq)
      ? []
      : [{ id: `ev-${s.seq}`, text: readLine(s.sight.line, namer) }],
  );
};

/**
 * A thing's history as a view saw it (`bardo thing`): each event it saw whose line names the
 * thing and that no undo took back, oldest first, as `ev-<n> <command>: <line>`: who held it and
 * where it went, as the view read it then.
 */
export const thingHistoryLines = (
  log: readonly SeenEvent[],
  thing: string,
  namer: Namer,
): string[] =>
  standing(log)
    .filter((s) => s.sight.names.some((n) => n.id === thing))
    .map(
      (s) =>
        `ev-${s.seq} ${s.sight.command}: ${readLine(s.sight.line ?? "", namer)}`,
    );
