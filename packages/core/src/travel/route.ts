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

  // Dijkstra over (place, legs used) states and timed exits, ordered by (minutes, legs, id), so
  // the cheapest route of at most MAX_TRAVEL_LEGS legs is found even when a cheaper route has
  // more legs (review m2 F8), and the answer never depends on the order of the files. A state
  // is skipped when the same place was already reached in no more legs (it can do no better).
  type State = {
    id: string;
    minutes: number;
    legs: number;
    prev: State | null;
    via: Exit | null;
  };
  const before = (a: State, b: State) =>
    a.minutes !== b.minutes
      ? a.minutes < b.minutes
      : a.legs !== b.legs
        ? a.legs < b.legs
        : a.id < b.id;
  const heap: State[] = [];
  const push = (x: State) => {
    heap.push(x);
    for (let i = heap.length - 1; i > 0; ) {
      const up = (i - 1) >> 1;
      if (!before(heap[i] as State, heap[up] as State)) break;
      [heap[i], heap[up]] = [heap[up] as State, heap[i] as State];
      i = up;
    }
  };
  const pop = (): State | undefined => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length > 0 && last) {
      heap[0] = last;
      for (let i = 0; ; ) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < heap.length && before(heap[l] as State, heap[m] as State))
          m = l;
        if (r < heap.length && before(heap[r] as State, heap[m] as State))
          m = r;
        if (m === i) break;
        [heap[i], heap[m]] = [heap[m] as State, heap[i] as State];
        i = m;
      }
    }
    return top;
  };
  // The fewest legs in which each place was settled so far (settled in order of minutes).
  const settled = new Map<string, number>();
  push({ id: from, minutes: 0, legs: 0, prev: null, via: null });
  let found: State | null = null;
  for (let s = pop(); s; s = pop()) {
    const fewest = settled.get(s.id);
    if (fewest !== undefined && fewest <= s.legs) continue;
    settled.set(s.id, s.legs);
    if (s.id === to) {
      found = s;
      break;
    }
    if (s.legs >= MAX_TRAVEL_LEGS) continue;
    for (const e of exits(s.id)) {
      if (e.minutes === null) continue;
      const seen = settled.get(e.to);
      if (seen !== undefined && seen <= s.legs + 1) continue;
      push({
        id: e.to,
        minutes: s.minutes + e.minutes,
        legs: s.legs + 1,
        prev: s,
        via: e,
      });
    }
  }
  if (found) {
    const legs: Leg[] = [];
    for (let s: State = found; s.prev !== null; s = s.prev)
      legs.unshift({
        from: s.prev.id,
        to: s.id,
        minutes: (s.via as Exit).minutes,
      });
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
