// Lazy offscreen simulation: what happened in a region's settlements between two days,
// computed only when someone asks, never stored, never ticked. Ported from the old
// world/simulation.ts; goods come from the pack. Each (settlement, window) is decided from its
// own seed, so simulating days 0..100 in one call gives exactly the same events as 0..50
// followed by 50..100 (seeded replay), and the cost is bounded by MAX_WINDOWS x settlements.
import { entityId, rngFrom, subSeed, type WorldDna } from "./dna.ts";
import type { EconomyProfile, Good } from "./economy.ts";
import { goodNames, type WorldPack } from "./pack.ts";

export const WINDOW_DAYS = 30;
export const MAX_WINDOWS = 120; // ten years of 12 windows; larger spans are refused
export const EVENT_WINDOWS = 2; // an event matters this many windows

export type SimKind = "shortage" | "glut" | "caravan";
export interface SimEvent {
  readonly id: string;
  readonly window: number; // 0-based window index since day 0
  readonly settlementId: string;
  readonly kind: SimKind;
  readonly good: Good;
}

export const simDna = (regionId: string): WorldDna => ({
  seed: regionId,
  generators: { simulation: 1 },
  constraints: {},
});

export const windowOf = (day: number) => Math.floor(day / WINDOW_DAYS);

function decide(
  dna: WorldDna,
  profile: EconomyProfile,
  window: number,
  pack: WorldPack,
): SimEvent | null {
  const rng = rngFrom(
    subSeed(dna, "simulation", [profile.settlementId, String(window)]),
  );
  const roll = rng.next();
  if (roll >= 0.35) return null; // most windows are quiet
  const kind: SimKind =
    roll < 0.12 ? "shortage" : roll < 0.24 ? "glut" : "caravan";
  // shortages hit what the town does not make, gluts what it does, caravans bring a need
  const pool: readonly Good[] =
    kind === "glut"
      ? profile.produces
      : kind === "caravan"
        ? profile.needs
        : goodNames(pack).filter((g) => !profile.produces.includes(g));
  if (pool.length === 0) return null;
  return {
    id: entityId(dna, "simulation", [profile.settlementId, String(window)]),
    window,
    settlementId: profile.settlementId,
    kind,
    good: rng.pick(pool),
  };
}

export type SimResult =
  | { ok: true; events: SimEvent[] }
  | { ok: false; code: "BAD_DAYS" | "TOO_MANY_WINDOWS" };

// Events whose window starts in [fromDay, toDay). Days are whole numbers >= 0.
export function simulate(
  regionId: string,
  profiles: readonly EconomyProfile[],
  fromDay: number,
  toDay: number,
  pack: WorldPack,
): SimResult {
  if (
    !Number.isSafeInteger(fromDay) ||
    !Number.isSafeInteger(toDay) ||
    fromDay < 0 ||
    toDay < fromDay
  )
    return { ok: false, code: "BAD_DAYS" };
  // a window belongs to the call that contains its first day
  const first = Math.ceil(fromDay / WINDOW_DAYS);
  const last = Math.ceil(toDay / WINDOW_DAYS); // exclusive
  if (last - first > MAX_WINDOWS)
    return { ok: false, code: "TOO_MANY_WINDOWS" };
  const dna = simDna(regionId);
  const ordered = [...profiles].sort((a, b) =>
    a.settlementId < b.settlementId
      ? -1
      : a.settlementId > b.settlementId
        ? 1
        : 0,
  );
  const events: SimEvent[] = [];
  for (let w = first; w < last; w++)
    for (const p of ordered) {
      const e = decide(dna, p, w, pack);
      if (e) events.push(e);
    }
  return { ok: true, events };
}

// Percent applied to a good's price in `settlementId` on `day`, from events in the last
// EVENT_WINDOWS windows. Shortage +30, glut -25, caravan -15; effects add, floor 50.
export function eventPercent(
  events: readonly SimEvent[],
  settlementId: string,
  good: Good,
  day: number,
): number {
  const now = windowOf(day);
  let percent = 100;
  for (const e of events)
    if (
      e.settlementId === settlementId &&
      e.good === good &&
      e.window <= now &&
      now - e.window < EVENT_WINDOWS
    )
      percent += e.kind === "shortage" ? 30 : e.kind === "glut" ? -25 : -15;
  return Math.max(50, percent);
}

// Events that can still matter on `day`: the windows [now-EVENT_WINDOWS+1, now].
export function recentEvents(
  regionId: string,
  profiles: readonly EconomyProfile[],
  day: number,
  pack: WorldPack,
): SimEvent[] {
  const now = windowOf(day);
  const fromWindow = Math.max(0, now - EVENT_WINDOWS + 1);
  const r = simulate(
    regionId,
    profiles,
    fromWindow * WINDOW_DAYS,
    (now + 1) * WINDOW_DAYS,
    pack,
  );
  return r.ok ? r.events : [];
}
