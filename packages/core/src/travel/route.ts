// The route from one place to another over exits. Ported from the old gameplay/travelRoute.ts
// (a pure route over the location graph, bounded in length), changed to take the shortest
// route by minutes: each leg takes the minutes its exit records. A leg without a time cannot
// be timed, so the planner prefers a fully timed route and otherwise refuses, naming the first
// untimed leg of the fewest-legs route. Exits are one-way, as in the files.
import type { Exit } from "../entity/entityFile.ts";

export const MAX_TRAVEL_LEGS = 12;
export const MAX_TRAVEL_NODES = 2000;

export interface Leg {
  readonly from: string;
  readonly to: string;
  readonly minutes: number | null;
}

export type Route =
  | {
      readonly ok: true;
      readonly legs: readonly Leg[];
      readonly minutes: number;
    }
  | { readonly ok: false; readonly code: "ALREADY_THERE" | "NO_ROUTE" }
  | {
      readonly ok: false;
      readonly code: "LEG_TIME_UNKNOWN";
      readonly leg: Leg;
    };

const NO_ROUTE = { ok: false, code: "NO_ROUTE" } as const;

export function planRoute(input: {
  readonly from: string;
  readonly to: string;
  // place id -> its exits
  readonly graph: ReadonlyMap<string, readonly Exit[]>;
}): Route {
  const { from, to, graph } = input;
  if (from === to) return { ok: false, code: "ALREADY_THERE" };
  if (graph.size > MAX_TRAVEL_NODES) return NO_ROUTE;
  const exits = (id: string) =>
    [...(graph.get(id) ?? [])].sort((a, b) =>
      a.to < b.to ? -1 : a.to > b.to ? 1 : 0,
    );

  // Dijkstra over timed exits, ordered by (minutes, legs, id), so the answer never depends on
  // the order of the files.
  type Best = {
    minutes: number;
    legs: number;
    prev: string | null;
    via: Exit | null;
  };
  const best = new Map<string, Best>([
    [from, { minutes: 0, legs: 0, prev: null, via: null }],
  ]);
  const done = new Set<string>();
  const better = (a: Best, b: Best | undefined) =>
    b === undefined ||
    a.minutes < b.minutes ||
    (a.minutes === b.minutes && a.legs < b.legs);
  for (;;) {
    let node: string | null = null;
    for (const [id, b] of best) {
      if (done.has(id)) continue;
      const n = node === null ? undefined : best.get(node);
      if (
        node === null ||
        better(b, n) ||
        (n && b.minutes === n.minutes && b.legs === n.legs && id < node)
      )
        node = id;
    }
    if (node === null || node === to) break;
    done.add(node);
    const here = best.get(node) as Best;
    for (const e of exits(node)) {
      if (e.minutes === null || done.has(e.to)) continue;
      const next: Best = {
        minutes: here.minutes + e.minutes,
        legs: here.legs + 1,
        prev: node,
        via: e,
      };
      if (better(next, best.get(e.to))) best.set(e.to, next);
    }
  }
  const found = best.get(to);
  if (found) {
    const legs: Leg[] = [];
    for (let id = to, b = found; b.prev !== null; ) {
      legs.unshift({ from: b.prev, to: id, minutes: (b.via as Exit).minutes });
      id = b.prev;
      b = best.get(id) as Best;
    }
    if (legs.length > MAX_TRAVEL_LEGS) return NO_ROUTE;
    return { ok: true, legs, minutes: found.minutes };
  }

  // No timed route: is there one at all? The fewest-legs route names the untimed leg.
  const parent = new Map<string, Exit & { from: string }>();
  const seen = new Set([from]);
  let layer = [from];
  for (let depth = 0; depth < MAX_TRAVEL_LEGS && layer.length; depth++) {
    const next: string[] = [];
    for (const node of layer)
      for (const e of exits(node)) {
        if (seen.has(e.to)) continue;
        seen.add(e.to);
        parent.set(e.to, { ...e, from: node });
        if (e.to === to) {
          const path: Leg[] = [];
          for (let id = to; id !== from; ) {
            const p = parent.get(id) as Exit & { from: string };
            path.unshift({ from: p.from, to: id, minutes: p.minutes });
            id = p.from;
          }
          const leg = path.find((l) => l.minutes === null);
          return leg ? { ok: false, code: "LEG_TIME_UNKNOWN", leg } : NO_ROUTE;
        }
        next.push(e.to);
      }
    layer = next;
  }
  return NO_ROUTE;
}
