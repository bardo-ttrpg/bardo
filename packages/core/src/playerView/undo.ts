import type { SeenEvent } from "../sight/sight.ts";
import { type Namer, readLine } from "./history.ts";

/**
 * An event as undo's reply and refusals name it to a player view, from its sight log alone
 * (docs/perception.md, "Undo"): the line it read, read as it names things now, under the command
 * it read it as; null when it saw no line of it, so the reply names it only as "an event hidden
 * from the party".
 */
export function undoneAsSeen(
  log: readonly SeenEvent[],
  seq: number,
  namer: Namer,
): { readonly command: string; readonly summary: string } | null {
  const seen = log.find((s) => s.seq === seq);
  return seen === undefined || seen.sight.line === null
    ? null
    : {
        command: seen.sight.command,
        summary: readLine(seen.sight.line, namer),
      };
}

/** Whether the view saw event `seq` (a line of it): what a refusal may name of it. */
export const seesEvent = (log: readonly SeenEvent[]) => {
  const seen = new Set(
    log.flatMap((s) => (s.sight.line === null ? [] : [s.seq])),
  );
  return (seq: number) => seen.has(seq);
};
