import { type Attitude, bondKey, isAttitude } from "../playerView/bonds.ts";
import type { ProgressClock } from "../story/clocks.ts";
import type { Entity } from "../world.ts";
import { timesIn } from "./dice.ts";
import { startRumour } from "./rumours.ts";
import type { Tick } from "./tick.ts";

/** The most resources a faction counts for. */
export const MAX_RESOURCES = 5;
const ALLIED: readonly Attitude[] = ["friendly", "loyal", "devoted"];

/**
 * A faction's resources as the world weighs them: the whole number its profile's `resources`
 * starts with (0 to 5), 1 when it names some but no number, 0 with none. The profile is the GM's,
 * so this is never a player view's.
 */
export function resourcesOf(f: Entity): number {
  const text = f.header.profile?.resources;
  if (text === undefined) return 0;
  const m = /^\s*(\d+)/.exec(text);
  return m ? Math.min(MAX_RESOURCES, Number(m[1])) : 1;
}

/** How `from` feels about `toward`, as its file has it (the truth: the world acts on it). */
const attitude = (from: Entity, toward: string): Attitude | null => {
  const v = from.header.facts[bondKey(toward)];
  return isAttitude(v) ? v : null;
};

const clamp = (n: number) => Math.max(0, Math.min(95, n));

/**
 * One that works toward goals: a faction (an entity), or a deep world's polity (the atlas), which
 * counts as many resources as regions it holds (up to 5) and feels as the atlas's relations say.
 */
interface Actor {
  readonly id: string;
  readonly name: string;
  readonly resources: number;
  readonly toward: (id: string) => Attitude | null;
}

/**
 * Every one that works toward goals, from one rule (review m16 round 2 P2-A): a faction file and
 * a deep world's polity of the same id are one actor. Its resources are the regions the polity
 * holds (up to 5), unless its profile's `resources` gives a number; a faction with no polity has
 * its profile's. Its attitude toward another is the atlas's relation between the two, unless a
 * bond on its file names that other one: each bond overrides the one relation it names.
 */
export const actorsOf = (t: Pick<Tick, "entities" | "w">): Actor[] => {
  const relations = t.w.relations ?? [];
  const polities = new Map((t.w.polities ?? []).map((p) => [p.id, p]));
  const files = new Map(
    [...t.entities.values()]
      .filter((e) => e.header.kind === "faction")
      .map((e) => [e.header.id, e] as const),
  );
  const ids = [...new Set([...files.keys(), ...polities.keys()])].sort();
  return ids.map((id) => {
    const file = files.get(id);
    const polity = polities.get(id);
    const stated = file?.header.profile?.resources;
    const number = stated === undefined ? null : /^\s*(\d+)/.exec(stated);
    const resources =
      polity !== undefined && number === null
        ? Math.min(MAX_RESOURCES, polity.regions)
        : file
          ? resourcesOf(file)
          : 0;
    return {
      id,
      name: file?.header.name ?? polity?.name ?? id,
      resources,
      toward: (other: string) => {
        const bond = file ? attitude(file, other) : null;
        if (bond !== null) return bond;
        return (
          relations.find(
            (r) =>
              (r.a === id && r.b === other) || (r.b === id && r.a === other),
          )?.attitude ?? null
        );
      },
    };
  });
};

/**
 * Factions (module factions): each GM goal clock of a faction or a deep world's polity gains by
 * dice weighted by its resources and those friendly toward it; a clock that fills is a notable
 * result, and a rumour from the place its goal was (`clock add --toward`). One hostile toward
 * another may set the other's most advanced GM clock back.
 */
export function factionsTick(t: Tick): void {
  if (!t.w.factions) return;
  const { tuning } = t.w;
  const factions = actorsOf(t);
  const byId = new Map(factions.map((f) => [f.id, f]));
  const clocks = t.clocks;
  const set = (c: ProgressClock) => {
    const i = clocks.findIndex((x) => x.id === c.id);
    if (i >= 0) clocks[i] = c;
  };
  for (const c of [...clocks].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const f = c.faction === undefined ? undefined : byId.get(c.faction);
    // the world moves only the GM's clocks: a public clock's value is the party's to see, so the
    // GM ticks it by hand (review m16 P1-1)
    if (!f || c.gm !== true || c.value >= c.segments) continue;
    const allies = factions.filter((o) => {
      const a = o !== f ? o.toward(f.id) : null;
      return a !== null && ALLIED.includes(a);
    }).length;
    const chance = clamp(
      tuning.factionChance +
        tuning.resourceStep * f.resources +
        tuning.allyStep * allies,
    );
    const gains = Math.min(
      c.segments - c.value,
      timesIn(t.days, chance, t.dice.for(`faction:${c.id}`).d100()),
    );
    if (gains <= 0) continue;
    const value = c.value + gains;
    const filled = value === c.segments;
    set({
      ...c,
      value,
      ...(filled ? { filled: t.seq, filledAt: t.minute } : {}),
    });
    t.add({
      kind: filled ? "filled" : "faction",
      text: filled
        ? `${f.name} completed “${c.name}” (${value}/${c.segments})`
        : `${f.name}: “${c.name}” ${c.value}/${c.segments} to ${value}/${c.segments}`,
      notable: filled,
      changes: [{ kind: "clock", clock: c.id, by: gains }],
    });
    // news of it starts where its goal was (the clock's --toward), a place the GM named for it:
    // never where a member stands, which a secret membership would decide
    if (filled && c.toward !== undefined)
      startRumour(
        t,
        `They say ${t.w.named?.(f.id) ?? "a faction"} got what it was after.`,
        c.toward,
        `faction:${c.id}:${t.day}`,
        "faction",
      );
  }
  for (const a of factions)
    for (const b of factions) {
      if (a === b || a.toward(b.id) !== "hostile") continue;
      const target = clocks
        .filter(
          (c) =>
            c.gm === true &&
            c.faction === b.id &&
            c.value > 0 &&
            c.value < c.segments,
        )
        .sort((x, y) => y.value - x.value || (x.id < y.id ? -1 : 1))[0];
      if (!target) continue;
      const chance = clamp(
        tuning.setbackChance +
          tuning.resourceStep * (a.resources - b.resources),
      );
      const back = Math.min(
        target.value,
        timesIn(t.days, chance, t.dice.for(`setback:${a.id}:${b.id}`).d100()),
      );
      if (back <= 0) continue;
      set({ ...target, value: target.value - back });
      t.add({
        kind: "setback",
        text: `${a.name} set ${b.name} back: “${target.name}” ${target.value}/${target.segments} to ${target.value - back}/${target.segments}`,
        changes: [{ kind: "clock", clock: target.id, by: -back }],
      });
    }
}
