import type { Entity } from "../world.ts";
import { type EntityHeader, quantityOf, type Scalar } from "./entityFile.ts";

/**
 * Things inside things (docs/perception.md, "Presence"). A container is a thing with a
 * `capacity:`. It is closed while it has the condition `closed`, and its contents are then
 * perceived by its carrier alone, or by nobody when it lies at a place. A thing that holds others
 * but has no capacity (an older campaign's nesting by hand) is no container: what it holds is
 * perceived as an older Bardo perceived it, through a carrier only.
 */
export const CLOSED = "closed";
/** The condition a thing has while its durability is 0 (the items module). */
export const BROKEN = "broken";
/** How many containers deep a thing may lie: a pouch in a pack in a chest in a cart. */
export const MAX_NESTING = 4;

type Things = ReadonlyMap<string, Entity>;

export const isContainer = (e: Entity | undefined): e is Entity =>
  e !== undefined &&
  e.header.kind === "thing" &&
  e.header.capacity !== undefined;

export const isClosed = (e: Entity) => e.header.conditions.includes(CLOSED);

/** The things lying directly in `id`, by id. */
export const contentsOf = (id: string, entities: Things): Entity[] =>
  [...entities.values()]
    .filter((e) => e.header.kind === "thing" && e.header.at === id)
    .sort((a, b) => (a.header.id < b.header.id ? -1 : 1));

/** How much of a container's capacity is used: its contents, a stack by its quantity. */
export const usedOf = (id: string, entities: Things) =>
  contentsOf(id, entities).reduce((n, e) => n + quantityOf(e.header), 0);

/** The things a thing lies inside, innermost first, up to the person or place that holds them. */
export function containersOf(thing: Entity, entities: Things): Entity[] {
  const out: Entity[] = [];
  let at = (entities.get(thing.header.id) ?? thing).header.at;
  for (let depth = 0; at !== null && depth < 16; depth++) {
    const e = entities.get(at);
    if (e === undefined || e.header.kind !== "thing") break;
    out.push(e);
    at = e.header.at;
  }
  return out;
}

/** Whether `thing` lies (at any depth) inside `container`, or is it. */
export const within = (thing: Entity, container: string, entities: Things) =>
  thing.header.id === container ||
  containersOf(thing, entities).some((c) => c.header.id === container);

/** The innermost closed container a thing lies inside, or null. */
export const closedAround = (thing: Entity, entities: Things): string | null =>
  containersOf(thing, entities).find((c) => isClosed(c))?.header.id ?? null;

/** How deep the things inside `thing` go below it: 0 for a thing that holds nothing. */
export function depthBelow(thing: Entity, entities: Things, depth = 0): number {
  if (depth > MAX_NESTING + 1) return depth;
  const inner = contentsOf(thing.header.id, entities);
  return inner.length === 0
    ? 0
    : 1 + Math.max(...inner.map((e) => depthBelow(e, entities, depth + 1)));
}

/**
 * How the things a thing lies inside keep it from view: `closed` when one of them is closed,
 * `unboxed` when one is no container (nesting by hand), null when each is an open container.
 */
export function sealOf(
  thing: Entity,
  entities: Things,
): "closed" | "unboxed" | null {
  const around = containersOf(thing, entities);
  if (around.some((c) => isClosed(c))) return "closed";
  if (around.some((c) => !isContainer(c))) return "unboxed";
  return null;
}

/** The fact a thing's value is kept in: a whole number of the base currency's smallest coin. */
export const VALUE_KEY = "value";

const amount = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined;

/**
 * A thing's value as a view knows it: the GM's the truth; a player view's what it believes of the
 * open fact (`believed`), or a secret value once one of its characters has learned it (`knows`).
 * Undefined when the view knows none, or the fact is no whole number (an older campaign's own
 * `value`).
 */
export function thingValue(
  e: Entity,
  gm: boolean,
  believed: () => Readonly<Record<string, Scalar>>,
  knows: (value: Scalar) => boolean,
): number | undefined {
  if (Object.hasOwn(e.header.secret, VALUE_KEY)) {
    const v = e.header.secret[VALUE_KEY];
    return v !== undefined && (gm || knows(v)) ? amount(v) : undefined;
  }
  return amount(gm ? e.header.facts[VALUE_KEY] : believed()[VALUE_KEY]);
}

/** The counter a thing's wear is kept in (the items module), and its maximum's. */
export const DURABILITY = "durability";
export const DURABILITY_MAX = "durability_max";

/**
 * A thing's durability after a change, kept between 0 and its maximum while the items module is
 * on, and whether that breaks it (it reached 0) or mends it (above 0 again, while broken).
 */
export function wear(
  header: Pick<EntityHeader, "kind" | "counters" | "conditions">,
  counter: string,
  after: number,
): {
  readonly after: number;
  readonly broke: boolean;
  readonly mended: boolean;
} {
  if (header.kind !== "thing" || counter !== DURABILITY)
    return { after, broke: false, mended: false };
  const max = header.counters[DURABILITY_MAX];
  const kept = Math.max(0, max === undefined ? after : Math.min(max, after));
  const broken = header.conditions.includes(BROKEN);
  return {
    after: kept,
    broke: kept === 0 && !broken,
    mended: kept > 0 && broken,
  };
}

/** The conditions after a wear: broken added, or taken away. */
export const woreConditions = (
  conditions: readonly string[],
  w: { readonly broke: boolean; readonly mended: boolean },
): string[] =>
  w.broke
    ? [...conditions, BROKEN]
    : w.mended
      ? conditions.filter((c) => c !== BROKEN)
      : [...conditions];

/** The facts of a thing a party character carries that are its starting gear's (the setup gate). */
export const GEAR_KEYS: readonly string[] = [VALUE_KEY, "rarity"];
