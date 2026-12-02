import { sha256Hex } from "../hash.ts";
import type { Firing } from "../time/schedule.ts";
import { rngFrom } from "../world/dna.ts";
import type { Rumour } from "./state.ts";
import type { Tick } from "./tick.ts";

/**
 * A rumour's arrival at a place: fired with the event's consequences at the minute it arrives, so
 * whoever stands there then hears it (an NPC, or a party character, who learns it as any witness
 * of a firing learns, as a rumour). It is fired only where someone stands: a place nobody stands
 * at hears nothing, and loses nothing (review m16 round 3 F-1). Its id is made from the rumour
 * and the place alone: it counts nothing.
 */
const arrival = (
  t: Tick,
  r: Rumour,
  place: string,
  minute: number,
): Firing => ({
  id: `u${sha256Hex(`${r.id}\u0000${place}`).slice(0, 10)}`,
  text: r.text,
  due: minute,
  at: place,
  gm: false,
  made: t.seq,
  rumour: true,
});

/**
 * Starts a rumour at `place`, made from `key` (what it tells of, never a count): those there hear
 * it now. No cap drops one: a rumour ends only when its days are over (review m16 round 2 P1-A).
 */
export function startRumour(
  t: Tick,
  text: string,
  place: string,
  key: string,
  of: Rumour["of"],
): void {
  if (t.entities.get(place)?.header.kind !== "place") return;
  const r: Rumour = {
    id: `u${sha256Hex(`${t.w.seed}\u0000${key}`).slice(0, 10)}`,
    of,
    text,
    made: t.day,
    from: place,
  };
  if (t.rumours.some((x) => x.id === r.id)) return;
  t.rumours = [...t.rumours, r];
  if (t.heard(place, t.minute)) t.arrivals.push(arrival(t, r, place, t.minute));
  t.add({
    kind: "rumour",
    text: `A rumour starts at ${t.entities.get(place)?.header.name ?? place}: ${text}`,
    changes: [{ kind: "rumour", rumour: r.id }],
  });
}

/** 32-bit FNV-1a of a string: what mixes a way into its rumour's seed. */
const fnv = (s: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
};

/**
 * The day a rumour reaches each place, from where it started: along each way, a delay of days
 * drawn for that rumour and that way alone (from the seed: a d100 is its first die, the chance of
 * a day `rumourChance`, so the delay is one more day for each day it fails), the shortest route
 * of delays, no later than `rumourDays` after it started. Nothing else counts: no cap, no order,
 * so a hidden place or way changes when a public place hears it only when the rumour travels
 * through it (review m16 P1-3, round 2 P1-A). Where it has reached is never stored: the state
 * keeps only where and when it started (round 3 F-1).
 */
export function rumourDays(
  r: Rumour,
  graph: ReadonlyMap<string, readonly { readonly to: string }[]>,
  seed: string,
  chance: number,
  days: number,
): Map<string, { day: number; d100: number }> {
  const base = fnv(`${seed}\u0000${r.id}`);
  const delay = (from: string, to: string) => {
    const rng = rngFrom((base ^ fnv(`${from}>${to}`)) >>> 0);
    const u = rng.next();
    const d100 = 1 + Math.floor(u * 100);
    if (chance <= 0) return { d: Number.POSITIVE_INFINITY, d100 };
    if (chance >= 100) return { d: 1, d100 };
    // a day's die is a success with `chance`%: the days until the first success
    return {
      d: 1 + Math.floor(Math.log(1 - u) / Math.log(1 - chance / 100)),
      d100,
    };
  };
  const out = new Map<string, { day: number; d100: number }>([
    [r.from, { day: r.made, d100: 0 }],
  ]);
  const last = r.made + days;
  // Dijkstra over days; ties by place id, so the order is the world's alone
  const open: string[] = [r.from];
  const done = new Set<string>();
  while (open.length) {
    open.sort((a, b) => {
      const x = out.get(a)?.day ?? 0;
      const y = out.get(b)?.day ?? 0;
      return x - y || (a < b ? -1 : a > b ? 1 : 0);
    });
    const at = open.shift() as string;
    if (done.has(at)) continue;
    done.add(at);
    const day = out.get(at)?.day ?? 0;
    for (const x of graph.get(at) ?? []) {
      if (!graph.has(x.to) || done.has(x.to)) continue;
      const { d, d100 } = delay(at, x.to);
      const when = day + d;
      if (when > last) continue;
      const was = out.get(x.to);
      if (was === undefined || when < was.day) {
        out.set(x.to, { day: when, d100 });
        open.push(x.to);
      }
    }
  }
  return out;
}

/**
 * Rumours travel along the ways (rumourDays): each tick fires the arrivals due in its days, where
 * someone stands, and logs each such way's die with the tick's dice; a rumour is forgotten by the
 * world `rumourDays` after it started (those who heard it keep it).
 */
export function rumoursTick(t: Tick): void {
  const { rumourDays: span } = t.w.tuning;
  const kept: Rumour[] = [];
  for (const r of t.rumours) {
    if (t.day - r.made > span) continue;
    kept.push(r);
    for (const [place, a] of t.reach(r)) {
      if (place === r.from || a.day > t.day || a.day <= t.day - t.days)
        continue;
      const minute = t.days === 1 ? t.minute : a.day * t.perDay;
      if (!t.heard(place, minute)) continue;
      t.dice.note(100, a.d100);
      t.arrivals.push(arrival(t, r, place, minute));
    }
  }
  t.rumours = kept;
}
