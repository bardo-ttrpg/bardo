import { sha256Hex } from "../hash.ts";
import type { Firing } from "../time/schedule.ts";
import { timesIn } from "./dice.ts";
import { MAX_REACHED, MAX_RUMOURS, type Rumour } from "./state.ts";
import type { Tick } from "./tick.ts";

/**
 * A rumour's arrival at a place: fired with the event's consequences, at the tick's minute, so
 * whoever stands there then hears it (an NPC, or a party character, who learns it as any
 * witness of a firing learns, as a rumour) and the party's views show it only where one of them
 * heard it. Its id is made from the rumour and the place alone: it counts nothing.
 */
const arrival = (t: Tick, r: Rumour, place: string): Firing => ({
  id: `u${sha256Hex(`${r.id}\u0000${place}`).slice(0, 10)}`,
  text: r.text,
  due: t.minute,
  at: place,
  gm: false,
  made: t.seq,
  rumour: true,
});

/** Starts a rumour of result `of` at `place`: those there hear it now. */
export function startRumour(
  t: Tick,
  text: string,
  place: string,
  of: string,
): void {
  if (of === "" || t.entities.get(place)?.header.kind !== "place") return;
  const r: Rumour = {
    id: `u${sha256Hex(`${t.w.seed}\u0000${of}`).slice(0, 10)}`,
    text,
    made: t.day,
    reached: [place],
  };
  if (t.rumours.some((x) => x.id === r.id)) return;
  t.rumours = [...t.rumours, r].slice(-MAX_RUMOURS);
  t.arrivals.push(arrival(t, r, place));
  t.add({
    kind: "rumour",
    text: `A rumour starts at ${t.entities.get(place)?.header.name ?? place}: ${text}`,
    changes: [{ kind: "rumour", rumour: r.id }],
  });
}

/**
 * Rumours travel along the ways: each day, from every place a rumour reached, to each place one
 * way leads with rumourChance, one hop a day (a summed tick, as many hops as its days, at most
 * rumourDays); a rumour stops spreading rumourDays after it started, and is forgotten by the
 * world then (those who heard it keep it).
 */
export function rumoursTick(t: Tick): void {
  const { rumourChance, rumourDays } = t.w.tuning;
  const kept: Rumour[] = [];
  for (const r0 of t.rumours) {
    if (t.day - r0.made > rumourDays) continue;
    // one started today has reached its first place today
    if (r0.made === t.day && t.days === 1) {
      kept.push(r0);
      continue;
    }
    let r = r0;
    const hops = Math.min(t.days, rumourDays);
    for (let h = 0; h < hops; h++) {
      const reached = new Set(r.reached);
      const next = [
        ...new Set(
          r.reached.flatMap((p) => (t.graph.get(p) ?? []).map((x) => x.to)),
        ),
      ]
        .filter((p) => !reached.has(p) && t.graph.has(p))
        .sort();
      const added: string[] = [];
      for (const p of next) {
        if (reached.size + added.length >= MAX_REACHED) break;
        if (timesIn(1, rumourChance, t.dice.d100()) >= 1) added.push(p);
      }
      if (added.length === 0) continue;
      r = { ...r, reached: [...r.reached, ...added].sort() };
      for (const p of added) t.arrivals.push(arrival(t, r, p));
    }
    kept.push(r);
  }
  t.rumours = kept;
}
