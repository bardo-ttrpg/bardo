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

/**
 * What a command's reply may show a player view of the event it made (docs/perception.md,
 * "Replies"), from the view's sight of it alone. In full, when the view read the event's own line
 * (under the command that made it), naming only those its line names (`names`: a witness the
 * view did not perceive stays out of the reply). Otherwise only the line it read in its place
 * (time passing, a defeat seen without its cause), or nothing at all.
 */
export type SeenEventReply =
  | { readonly full: true; readonly names: ReadonlySet<string> }
  | { readonly full: false; readonly line: string | null };

export function seenEventReply(
  sight: Sight | null,
  command: string,
  namer: Namer,
): SeenEventReply {
  if (sight === null || sight.line === null) return { full: false, line: null };
  if (sight.command !== command)
    return { full: false, line: readLine(sight.line, namer) };
  return { full: true, names: new Set(sight.names.map((n) => n.id)) };
}
