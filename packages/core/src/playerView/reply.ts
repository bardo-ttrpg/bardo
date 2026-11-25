import type { Sight } from "../sight/sight.ts";
import { type Namer, readLine } from "./history.ts";

/**
 * What a move's or journey's reply may show a player view (docs/perception.md, "Replies"), from
 * the view's sight of it alone: all of it, when one of its viewers went on it (the places it went
 * to are in the sight); otherwise only the line it read (`Hollis leaves.`, time passing), read as
 * it names things now, or nothing at all. A sight says nothing else of whether its line stood in
 * for the event: time passing reads exactly as a time advance does.
 */
export type SeenReply =
  | { readonly full: true }
  | { readonly full: false; readonly line: string | null };

export function seenMoveReply(sight: Sight | null, namer: Namer): SeenReply {
  if (sight !== null && sight.line !== null && (sight.visits ?? []).length > 0)
    return { full: true };
  return {
    full: false,
    line:
      sight === null || sight.line === null
        ? null
        : readLine(sight.line, namer),
  };
}
