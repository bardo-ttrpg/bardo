import type { Claim } from "../knowledge/knowledge.ts";
import { type EventLine, undoneSeqs } from "../log/events.ts";
import type { Lens } from "../views/lens.ts";
import type { Entity } from "../world.ts";
import { type EventContext, eventFor } from "./history.ts";

/** The keys of an event's data that name the people, places and things it involved. */
const NAMING_KEYS = [
  "who",
  "target",
  "vs",
  "id",
  "teller",
  "listener",
  "holder",
  "by",
  "witnesses",
  "movers",
  "to",
  "from",
  "at",
] as const;

const ids = (x: unknown): string[] =>
  typeof x === "string"
    ? [x]
    : Array.isArray(x)
      ? x.filter((v): v is string => typeof v === "string")
      : [];

/** The entities an event names in its data (who, where, what), its travel legs' places included. */
export const namedIn = (e: EventLine): string[] => [
  ...NAMING_KEYS.flatMap((k) => ids(e.data[k])),
  ...(Array.isArray(e.data.legs)
    ? e.data.legs.flatMap((l) =>
        typeof l === "object" && l !== null && "to" in l ? ids(l.to) : [],
      )
    : []),
];

/**
 * The entities a player view knows of, by the rule scene and the sheets follow: the viewers
 * themselves and what they carry; where they stand now, the exits from there, and the people and
 * things there; whatever an event the view sees names (who, where, what); what a claim one of
 * them holds is about (a place, a name, a fact's owner); and `also` (the people a thread or quest
 * the view sees names). Built from what the view sees alone, so no hidden event, GM claim or
 * unmet entity adds to it. The GM view knows every entity.
 */
export function knownEntities(
  world: {
    /** The entities as they stand now (routines placed: standingAt). */
    readonly entities: ReadonlyMap<string, Entity>;
    readonly events: readonly EventLine[];
    readonly context: EventContext;
    /** The view's viewers' claims. */
    readonly claims: readonly Claim[];
    readonly also?: readonly string[];
  },
  lens: Lens,
): ReadonlySet<string> {
  const { entities } = world;
  if (lens.kind === "gm") return new Set(entities.keys());
  const known = new Set<string>();
  const add = (id: string) => {
    if (entities.has(id)) known.add(id);
  };
  const here = new Set<string>();
  for (const v of lens.viewers) {
    add(v);
    const at = entities.get(v)?.header.at ?? null;
    if (at === null) continue;
    here.add(at);
    add(at);
    for (const x of entities.get(at)?.header.exits ?? []) add(x.to);
  }
  for (const e of entities.values()) {
    const at = e.header.at;
    if (at === null) continue;
    if (here.has(at) || lens.viewers.includes(at)) add(e.header.id);
  }
  const undone = undoneSeqs(world.events);
  for (const e of world.events) {
    if (e.undoes !== null || undone.has(e.seq)) continue;
    if (eventFor(lens, e, world.context) === null) continue;
    for (const id of namedIn(e)) add(id);
  }
  for (const c of world.claims) {
    if (
      !lens.viewers.includes(c.holder) ||
      c.gmOnly ||
      c.state === "forgotten" ||
      !c.aware
    )
      continue;
    if (c.about.kind === "fact") add(c.about.id.split("#")[0] ?? "");
    else if (c.about.kind === "place" || c.about.kind === "name")
      add(c.about.id);
  }
  for (const id of world.also ?? []) add(id);
  return known;
}
