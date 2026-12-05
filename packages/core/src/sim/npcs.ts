import type { ProgressClock } from "../story/clocks.ts";
import { planRoute } from "../travel/route.ts";
import { followsRoutine } from "../world/whereabouts.ts";
import { timesIn } from "./dice.ts";
import { nameOf } from "./state.ts";
import type { Tick } from "./tick.ts";

/** The most legs one NPC goes in one (summed) tick. */
export const MAX_NPC_LEGS = 12;

/**
 * NPCs with a goal (a personal clock, `clock add --npc`): each makes slow progress on its clock,
 * and one whose clock names a place goes toward it along the ways, a leg a day at most. An NPC
 * with a routine keeps it; one pinned, in a fight or moved by the event itself stays. No tick
 * moves anyone into or out of where the party stands, so the party meets the result where it
 * goes, as it meets anyone. At most `npcActions` NPCs act on a day, taking turns by the day.
 * An NPC works on one goal at a time: the oldest it has not finished (by the event that made
 * it, then its id). A goal is finished when its clock is full and the NPC has reached its place,
 * if it names one; the NPC then goes on to the next, and never back to a finished one (#76).
 */
export function npcsTick(t: Tick): void {
  const { tuning } = t.w;
  const own = new Map<string, ProgressClock>();
  const oldestFirst = [...t.clocks].sort((a, b) =>
    a.made !== b.made ? a.made - b.made : a.id < b.id ? -1 : 1,
  );
  for (const c of oldestFirst) {
    if (
      c.npc === undefined ||
      c.gm !== true ||
      own.has(c.npc) ||
      t.entities.get(c.npc)?.header.kind !== "npc"
    )
      continue;
    const there = c.toward !== undefined && placeOf(t, c.npc) === c.toward;
    // standing at its place: reached, once and for good
    const k = there && c.reached === undefined ? reach(t, c) : c;
    // an NPC that never moves (a routine) cannot reach a place: its full goal is finished
    const travels =
      k.toward !== undefined &&
      k.reached === undefined &&
      !keepsPlace(t, c.npc);
    if (k.value < k.segments || travels) own.set(c.npc, k);
  }
  const ids = [...own.keys()].sort();
  if (ids.length === 0 || tuning.npcActions === 0) return;
  const start = t.day % ids.length;
  const turn = [...ids.slice(start), ...ids.slice(0, start)].slice(
    0,
    tuning.npcActions,
  );
  for (const id of turn) {
    const c = own.get(id);
    const e = t.entities.get(id);
    if (!c || !e) continue;
    const name = e.header.name;
    if (c.value < c.segments) {
      const gains = Math.min(
        c.segments - c.value,
        timesIn(t.days, tuning.npcChance, t.dice.for(`npc:${id}`).d100()),
      );
      if (gains > 0) {
        const value = c.value + gains;
        const filled = value === c.segments;
        const i = t.clocks.findIndex((x) => x.id === c.id);
        t.clocks[i] = {
          ...c,
          value,
          ...(filled ? { filled: t.seq, filledAt: t.minute } : {}),
        };
        t.add({
          kind: filled ? "filled" : "npc",
          text: filled
            ? `${name} reached the goal “${c.name}” (${value}/${c.segments})`
            : `${name}: “${c.name}” ${c.value}/${c.segments} to ${value}/${c.segments}`,
          notable: filled,
          changes: [{ kind: "clock", clock: c.id, by: gains }],
        });
      }
    }
    if (c.toward === undefined || !movable(t, id)) continue;
    let legs = Math.min(
      MAX_NPC_LEGS,
      timesIn(t.days, tuning.moveChance, t.dice.for(`move:${id}`).d100()),
    );
    while (legs-- > 0) {
      const from = t.at.has(id) ? (t.at.get(id) ?? null) : e.header.at;
      if (from === null || from === c.toward) break;
      const route = planRoute({ from, to: c.toward, graph: t.graph });
      const leg = route.ok ? route.legs[0] : undefined;
      if (!leg || t.still.has(from) || t.still.has(leg.to)) break;
      t.at.set(id, leg.to);
      if (leg.to === c.toward) reach(t, c);
      t.moves.push({ who: id, to: leg.to, minute: t.minute });
      t.add({
        kind: leg.to === c.toward ? "arrived" : "moved",
        text: `${name} went from ${nameOf(t.entities, from)} to ${nameOf(t.entities, leg.to)}${leg.to === c.toward ? ", where the goal leads" : ""}`,
        changes: [{ kind: "moved", who: id, from, to: leg.to }],
      });
      if (t.w.encounters)
        t.checks.push({ place: leg.to, minute: t.minute, offscreen: true });
    }
  }
}

/** The clock with the NPC at its goal's place from now on (`reached`), in the tick's clocks. */
function reach(t: Tick, c: ProgressClock): ProgressClock {
  const i = t.clocks.findIndex((x) => x.id === c.id);
  const k = { ...(t.clocks[i] ?? c), reached: t.minute };
  if (i >= 0) t.clocks[i] = k;
  return k;
}

/** An NPC the world never moves, whatever its goal: one with a routine, or pinned to it. */
function keepsPlace(t: Tick, id: string): boolean {
  const e = t.entities.get(id);
  return (
    e === undefined ||
    e.header.pinned === true ||
    followsRoutine(e) ||
    e.header.routine !== undefined
  );
}

/** Where an NPC stands now, this tick's moves included. */
const placeOf = (t: Tick, id: string) =>
  t.at.has(id) ? t.at.get(id) : t.entities.get(id)?.header.at;

/** An NPC a tick may move: one standing at a place, with no routine, not pinned, not busy. */
function movable(t: Tick, id: string): boolean {
  const e = t.entities.get(id);
  if (e?.header.kind !== "npc" || t.busy.has(id)) return false;
  if (e.header.pinned || followsRoutine(e) || e.header.routine !== undefined)
    return false;
  const at = t.at.has(id) ? t.at.get(id) : e.header.at;
  return typeof at === "string" && t.entities.get(at)?.header.kind === "place";
}
