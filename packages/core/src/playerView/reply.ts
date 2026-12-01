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

/**
 * The key of one firing in an event: a one-off's id; one time of a recurring one, its id and
 * minute (c3.t1440); a sum of its times, its first minute and how many (c3.t2880-40). It is a
 * claim's `about` too, so it keeps to a claim id's letters.
 */
export const firedKey = (f: {
  readonly id: string;
  readonly due?: unknown;
  readonly recurs?: unknown;
  readonly summedtimes?: unknown;
}) =>
  f.recurs === true && typeof f.due === "number"
    ? `${f.id}.t${f.due}${typeof f.summedtimes === "number" ? `-${f.summedtimes}` : ""}`
    : f.id;

/**
 * Of the consequences that fired in an event, those its reply may show a player view
 * (docs/perception.md, "Replies"), from the view's sight of it alone: only those its line shows,
 * each with only the witnesses its sight names. A consequence that fired far off is the GM's.
 */
export const seenFired = <
  F extends { readonly id: string; readonly witnesses: readonly string[] },
>(
  sight: Sight | null,
  fired: readonly F[],
): F[] => {
  const shown = new Set(sight?.fired ?? []);
  const names = new Set((sight?.names ?? []).map((n) => n.id));
  return fired
    .filter((f) => shown.has(firedKey(f)))
    .map((f) => ({ ...f, witnesses: f.witnesses.filter((w) => names.has(w)) }));
};
