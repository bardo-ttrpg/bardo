import { madeId } from "../campaign/path.ts";
import {
  type EntityHeader,
  MAX_ENTITIES,
  MAX_QUANTITY,
  quantityOf,
  serializeEntityFile,
} from "../entity/entityFile.ts";
import {
  closedAround,
  containersOf,
  depthBelow,
  isClosed,
  isContainer,
  MAX_NESTING,
  usedOf,
  within,
} from "../entity/inventory.ts";
import { isRefusal, type Refusal, refuse } from "../errors.ts";
import { dueOutOfFight } from "../fight/roundsHolder.ts";
import { claimId } from "../knowledge/claimsFromEvents.ts";
import {
  type Claim,
  eventId,
  knowsName,
  knowsSecret,
  type Ref,
  secretFact,
} from "../knowledge/knowledge.ts";
import type { CalendarDef } from "../time/calendar.ts";
import {
  type EndedSeen,
  endedData,
  endedSummary,
  endedView,
  endedWitnessed,
  endTimed,
  entitiesAfter,
} from "../time/timers.ts";
import type { Lens } from "../views/lens.ts";
import {
  carrierOf,
  perceivedBy,
  perceiversOfAny,
  placeOf,
  together,
} from "../world/perception.ts";
import { standingAt } from "../world/whereabouts.ts";
import type { CommitContext, Entity, Knowledge } from "../world.ts";
import {
  engineOf,
  type FileWrite,
  type Plan,
  plan,
  validLine,
} from "./plan.ts";
import { knowledgeWrite } from "./record.ts";
import { believedFacts, type Seen } from "./set.ts";

export interface GiveInput {
  readonly thing: string;
  /** Who receives it, or the place it is put down at; with `outOf`, null for where the container is. */
  readonly to: string | null;
  /** Put it into this container (a thing with a capacity), instead of `to`. */
  readonly into?: string | null;
  /** Take it out of this container, to `to` or to whoever or wherever holds the container. */
  readonly outOf?: string | null;
  /** How many of a stack change hands; null for the whole thing. */
  readonly count: number | null;
  readonly force: boolean;
  readonly reason: string | null;
}

export interface GiveOutput {
  /** The thing that changed hands: the given one, or the stack split off it, or the stack it joined. */
  readonly id: string;
  readonly from: string | null;
  readonly to: string;
  /** How many changed hands. */
  readonly quantity: number;
  /** How many the receiver's stack holds now, when the part joined one. */
  readonly stackNow: number | null;
  /** The stack the thing came from, when part of one changed hands. */
  readonly splitFrom: string | null;
  /** True when the part joined a stack already at the receiver. */
  readonly merged: boolean;
  readonly forced: boolean;
  readonly witnesses: readonly string[];
  /** The durations in rounds that ended as the thing left the fight, and who saw each end. */
  readonly ended?: readonly EndedSeen[];
  /** It went into a container (`to`). */
  readonly into?: true;
}

const isPerson = (e: Entity | undefined) =>
  e !== undefined && (e.header.kind === "character" || e.header.kind === "npc");

/** Two things that are the same but for their id, holder and count: a split may join such a stack. */
const sameStack = (a: Entity, b: Entity) => {
  const strip = (h: EntityHeader) =>
    JSON.stringify({ ...h, id: "", at: null, quantity: undefined });
  return strip(a.header) === strip(b.header) && a.body === b.body;
};

/**
 * Whether `viewers` take two stacks for alike: each believes the same open facts of both, and
 * knows the true name and each secret of both or of neither. A part joins a stack only when its
 * viewers take them for alike, so a join never tells them a fact, name or secret they did not
 * believe already (review m7-fixes-2 P3-1).
 */
const believedAlike = (
  a: Entity,
  b: Entity,
  viewers: readonly string[],
  facts: ReadonlyMap<string, readonly Seen[]>,
  claims: readonly Claim[],
) =>
  viewers.every((v) => {
    const sheet = (e: Entity) =>
      JSON.stringify(
        Object.entries(believedFacts(e, [v], facts, claims)).sort(([x], [y]) =>
          x < y ? -1 : x > y ? 1 : 0,
        ),
      );
    const named = (e: Entity) =>
      knowsName(claims, v, e.header.id, e.header.name, e.header.name);
    const secrets = (e: Entity) =>
      Object.entries(e.header.secret).map(([k, x]) =>
        knowsSecret(claims, v, e.header.id, k, String(x)),
      );
    return (
      sheet(a) === sheet(b) &&
      (a.header.shownAs === undefined || named(a) === named(b)) &&
      JSON.stringify(secrets(a)) === JSON.stringify(secrets(b))
    );
  });

/** The id a split stack gets: the thing's own id and the event that split it (madeId). */
export function splitId(
  id: string,
  seq: number,
  entities: ReadonlyMap<string, Entity>,
  paths: ReadonlySet<string>,
): string | null {
  const next = madeId(id, seq);
  return entities.has(next) || paths.has(`things/${next}.md`) ? null : next;
}

/**
 * What the setup gate reads of a give (registry: give's creation test): who receives it, whether
 * it is forced, who or what holds the thing now and that holder's kind. The CLI asks the gate with
 * the same data before it decides.
 */
export function giveGateData(
  thing: string,
  to: string | null,
  forced: boolean,
  entities: ReadonlyMap<string, Entity>,
) {
  const t = entities.get(thing);
  const direct = t?.header.at ?? null;
  // a thing in a container is held by whoever holds the container, or lies where it lies
  const holderOf = (id: string | null): string | null => {
    const e = id === null ? undefined : entities.get(id);
    if (e === undefined || e.header.kind !== "thing") return id;
    return carrierOf(e, entities) ?? placeOf(e, entities) ?? e.header.at;
  };
  const from = holderOf(direct);
  const fromKind =
    from === null ? null : (entities.get(from)?.header.kind ?? null);
  const toHolder = holderOf(to);
  return {
    from: direct,
    fromKind,
    ...(from !== direct ? { fromHolder: from } : {}),
    to,
    ...(toHolder !== to ? { toHolder } : {}),
    forced,
  };
}

/** Where a give puts the thing: `to`, the container it goes into, or where the one it comes out of is. */
export function giveTarget(
  input: Pick<GiveInput, "thing" | "to" | "into" | "outOf">,
  entities: ReadonlyMap<string, Entity>,
): string | null {
  if (input.into) return input.into;
  if (input.outOf && input.to === null)
    return entities.get(input.outOf)?.header.at ?? null;
  return input.to;
}

/**
 * What anyone knew of a stack, carried over to a part split off as a new thing: each holder's
 * claims about the stack's name and its facts, about the part (review m7 P3-12). Otherwise the
 * part shows its shown_as again, and a secret learned of the stack is hidden on it.
 */
function carriedClaims(
  knowledge: (holder: string) => Knowledge,
  entities: ReadonlyMap<string, Entity>,
  from: string,
  part: string,
  seq: number,
): FileWrite[] | Refusal {
  const out: FileWrite[] = [];
  const ev = eventId(seq);
  for (const e of entities.values()) {
    if (e.header.kind !== "character" && e.header.kind !== "npc") continue;
    const k = knowledge(e.header.id);
    const copies = k.claims.flatMap((c): Claim[] => {
      const about: Ref | null =
        c.about.kind === "name" && c.about.id === from
          ? { kind: "name", id: part }
          : c.about.kind === "fact" && c.about.id.startsWith(`${from}#`)
            ? {
                kind: "fact",
                id: secretFact(part, c.about.id.slice(from.length + 1)),
              }
            : null;
      return about === null
        ? []
        : [
            {
              ...c,
              id: claimId(`${ev}:${c.id}`, k.holder, about),
              about,
              sourceRevision: seq,
            },
          ];
    });
    if (copies.length === 0) continue;
    const w = knowledgeWrite(k, copies);
    if (isRefusal(w)) return w;
    out.push(w);
  }
  return out;
}

/**
 * `bardo give`: a thing changes hands, or is put down at a place. Giver and receiver must be at
 * the same place, unless --force with a reason. With --count, part of a stack changes hands: the
 * part becomes a new thing (splitId), or joins the one identical stack the receiver already has
 * that the party and the witnesses take for alike (believedAlike; none, or more than one, makes a
 * new thing). Those at the place learn it (witnesses).
 */
export function decideGive(
  input: GiveInput,
  world: {
    readonly entities: ReadonlyMap<string, Entity>;
    readonly paths: ReadonlySet<string>;
    readonly calendar?: CalendarDef | null;
    /** Each holder's knowledge, for what a part split off keeps (carriedClaims). */
    readonly knowledge?: (holder: string) => Knowledge;
    /** The facts `bardo set` changed so far (factHistory), for what the viewers believe of a stack. */
    readonly facts?: ReadonlyMap<string, readonly Seen[]>;
    /** The party, who see a join as the witnesses do. */
    readonly party?: readonly string[];
  },
  ctx: CommitContext,
): Plan<GiveOutput> | Refusal {
  const standing = standingAt(
    world.entities,
    world.calendar ?? null,
    ctx.minute,
  );
  const t = standing.get(input.thing);
  if (!t)
    return refuse("UNKNOWN_ENTITY", `Nothing has the id “${input.thing}”.`);
  if (t.header.kind !== "thing")
    return refuse(
      "USAGE",
      `“${input.thing}” is not a thing: bardo give hands over things. Move people with bardo move.`,
    );
  // nothing comes out of a closed container, whatever way it is given (review m13 P3-1)
  const shut = closedAround(t, standing);
  if (shut !== null)
    return refuse(
      "CONTAINER_CLOSED",
      `${t.header.id} lies inside ${shut}, which is closed.`,
      `Open it first: bardo condition ${shut} remove closed`,
    );
  const into = input.into ?? null;
  const outOf = input.outOf ?? null;
  if (into !== null && (input.to !== null || outOf !== null))
    return refuse(
      "USAGE",
      "--into names where the thing goes: give it no --to or --out-of.",
    );
  if (into === null && outOf === null && input.to === null)
    return refuse("USAGE", "Say where it goes: --to, --into or --out-of.");
  if (outOf !== null) {
    const box = standing.get(outOf);
    if (!box) return refuse("UNKNOWN_ENTITY", `Nothing has the id “${outOf}”.`);
    if (t.header.at !== outOf)
      return refuse(
        "NOT_INSIDE",
        `${t.header.id} is not inside ${outOf}.`,
        `bardo thing ${t.header.id} --gm shows where it is.`,
      );
  }
  const toId = giveTarget(input, standing);
  if (toId === null)
    return refuse(
      "BAD_LOCATION",
      `${outOf ?? input.thing} lies nowhere: say where the thing goes with --to.`,
    );
  const to = standing.get(toId);
  if (!to) return refuse("UNKNOWN_ENTITY", `Nothing has the id “${toId}”.`);
  if (into !== null) {
    if (!isContainer(to))
      return refuse(
        "NOT_A_CONTAINER",
        `${into} is no container: a container is a thing with a capacity.`,
        "Give it one by hand (capacity: <n> in its file), or add it with bardo add thing --capacity <n>.",
      );
    // nor goes into one, or into a container inside one (review m13 P3-2)
    const shutTo = isClosed(to) ? to.header.id : closedAround(to, standing);
    if (shutTo !== null)
      return refuse(
        "CONTAINER_CLOSED",
        `${shutTo} is closed.`,
        `Open it first: bardo condition ${shutTo} remove closed`,
      );
    if (within(to, t.header.id, standing))
      return refuse(
        "CONTAINER_LOOP",
        `${into} is ${into === t.header.id ? "the thing itself" : `inside ${t.header.id}`}: a thing cannot go inside itself.`,
      );
    if (
      containersOf(to, standing).length + 1 + depthBelow(t, standing) >
      MAX_NESTING
    )
      return refuse(
        "CONTAINER_LOOP",
        `Things nest at most ${MAX_NESTING} containers deep.`,
      );
  } else if (!isPerson(to) && to.header.kind !== "place")
    return refuse(
      "BAD_LOCATION",
      "A thing goes to a character, an NPC or a place.",
      isContainer(to)
        ? `To put it inside, use --into ${to.header.id}.`
        : undefined,
    );
  if (input.reason !== null && !validLine(input.reason, 200))
    return refuse(
      "BAD_TEXT",
      "--reason must be one line of up to 200 characters.",
    );
  if (input.force && input.reason === null)
    return refuse("REASON_REQUIRED", "--force needs --reason.");
  const have = quantityOf(t.header);
  const count = input.count ?? have;
  if (!Number.isSafeInteger(count) || count < 1 || count > have)
    return refuse(
      "USAGE",
      `--count takes 1 to ${have}: ${t.header.id} is ${have === 1 ? "a single thing" : `a stack of ${have}`}.`,
    );
  if (
    into !== null &&
    t.header.at !== into &&
    usedOf(into, standing) + count > (to.header.capacity ?? 0)
  )
    // what it holds already is not said: a closed one's contents are its carrier's alone
    // what it holds is not said, nor bounded, unless the party perceives the container
    return perceivedBy(world.party ?? [], to, standing, world.party ?? [])
      ? refuse(
          "CONTAINER_FULL",
          `${into} holds at most ${to.header.capacity ?? 0}, and ${count === 1 ? "this" : `these ${count}`} would be too many.`,
        )
      : refuse("CONTAINER_FULL");
  if (t.header.at === to.header.id)
    return refuse("ALREADY_THERE", `${t.header.id} is already there.`);
  const from = t.header.at;
  if (!input.force && !together(t, to, standing))
    return refuse(
      "NOT_TOGETHER",
      "The thing and its receiver are not at the same place.",
      'Move them together first, or use --force --reason "<why>" for story fiat.',
    );
  // who sees it change hands: whoever perceives the one who had it (or where it lay) and the one
  // who gets it
  const holderOf = (id: string | null) => {
    const e = id === null ? undefined : standing.get(id);
    return e && e.header.kind !== "thing" ? e : undefined;
  };
  const witnesses = perceiversOfAny(
    [
      holderOf(carrierOf(t, standing) ?? from) ??
        holderOf(placeOf(t, standing)),
      to,
    ],
    standing,
    world.party ?? [],
  );
  const changes: FileWrite[] = [];
  let id = t.header.id;
  let merged = false;
  let stackNow: number | null = null;
  // a thing that changes hands is no longer worn: what is left of a split stack still is
  const { equipped: _worn, ...unworn } = t.header;
  if (count === have) {
    changes.push({
      path: t.path,
      content: serializeEntityFile({ ...unworn, at: toId }, t.body),
    });
  } else {
    changes.push({
      path: t.path,
      content: serializeEntityFile(
        { ...t.header, quantity: have - count },
        t.body,
      ),
    });
    const viewers = [...new Set([...(world.party ?? []), ...witnesses])];
    const claims = viewers.flatMap((v) => world.knowledge?.(v).claims ?? []);
    const stacks = [...world.entities.values()].filter(
      (x) =>
        x.header.kind === "thing" &&
        x.header.at === toId &&
        x.header.id !== t.header.id &&
        sameStack(x, t) &&
        believedAlike(x, t, viewers, world.facts ?? new Map(), claims),
    );
    const [only] = stacks;
    if (only && stacks.length === 1) {
      merged = true;
      id = only.header.id;
      stackNow = quantityOf(only.header) + count;
      if (stackNow > MAX_QUANTITY)
        return refuse("USAGE", "A stack holds at most 1,000,000.");
      changes.push({
        path: only.path,
        content: serializeEntityFile(
          { ...only.header, quantity: stackNow },
          only.body,
        ),
      });
    } else {
      if (world.entities.size >= MAX_ENTITIES)
        return refuse("TOO_MANY_ENTITIES");
      const next = splitId(t.header.id, ctx.seq, world.entities, world.paths);
      if (next === null)
        return refuse(
          "ID_TAKEN",
          `The id ${madeId(t.header.id, ctx.seq)} a part of ${t.header.id} would get is held by a file made by hand.`,
        );
      id = next;
      changes.push({
        path: `things/${next}.md`,
        content: serializeEntityFile(
          { ...unworn, id: next, at: toId, quantity: count },
          t.body,
        ),
      });
      if (world.knowledge) {
        const kept = carriedClaims(
          world.knowledge,
          world.entities,
          t.header.id,
          next,
          ctx.seq,
        );
        if (isRefusal(kept)) return kept;
        changes.push(...kept);
      }
    }
  }
  const what =
    count === have && have === 1
      ? t.header.name
      : `${count} × ${t.header.name}`;
  const why = input.reason ? ` (${input.reason})` : "";
  const toName = to.header.name;
  // given away from the fight, a thing's durations in rounds end in the give (outOfFight)
  const engine = engineOf(ctx);
  const part = {
    fight: engine.fight,
    calendar: world.calendar ?? null,
    clock: ctx.minute,
  };
  const out = dueOutOfFight(
    engine,
    { ...part, entities: world.entities },
    { ...part, entities: entitiesAfter(world.entities, changes) },
  );
  const timed = endTimed(engine, out, world.entities, changes);
  const ended = endedWitnessed(
    timed.ended,
    world.entities,
    timed.changes,
    world.calendar ?? null,
    ctx.minute,
    world.party ?? [],
  );
  const shown = `${what} went ${into !== null ? "into" : "to"} ${toName}${outOf !== null ? ` out of ${standing.get(outOf)?.header.name ?? outOf}` : ""}${input.force ? " [forced]" : ""}${why}`;
  const stops =
    JSON.stringify([timed.timers, timed.masks, timed.told]) !==
    JSON.stringify([
      engine.timers ?? [],
      engine.masks ?? [],
      engine.told ?? [],
    ]);
  return plan({
    command: "give",
    summary: `${shown}${endedSummary(ended, (id) => world.entities.get(id)?.header.name ?? id)}`,
    data: {
      thing: t.header.id,
      id,
      ...giveGateData(t.header.id, toId, input.force, world.entities),
      ...(into !== null
        ? {
            into,
            // who perceived the container it went into: only they read its name
            intoSeen: perceiversOfAny([to], standing, world.party ?? []),
          }
        : {}),
      ...(outOf !== null
        ? {
            outOf,
            outOfSeen: perceiversOfAny(
              [standing.get(outOf)],
              standing,
              world.party ?? [],
            ),
          }
        : {}),
      count,
      // what a player line is built from: all of the thing or part of it, and one or a stack
      whole: count === have,
      single: have === 1,
      merged,
      reason: input.reason,
      witnesses,
      ...(ended.length ? { ended: endedData(ended), shown } : {}),
    },
    changes: timed.changes,
    ...(stops
      ? {
          state: {
            ...engine,
            timers: timed.timers,
            masks: timed.masks,
            told: timed.told,
          },
        }
      : {}),
    output: {
      id,
      from,
      to: toId,
      quantity: count,
      stackNow,
      splitFrom: count === have ? null : t.header.id,
      merged,
      forced: input.force,
      witnesses,
      ...(ended.length ? { ended } : {}),
      ...(into !== null ? { into: true as const } : {}),
    },
  });
}

/** A give as the view may see it: every entity named as the view knows it. */
export function giveView(
  o: GiveOutput,
  lens: Lens,
  knew?: (holder: string, condition: string) => boolean,
) {
  const name = (id: string | null) => (id === null ? null : lens.display(id));
  const ended = o.ended?.length ? endedView(o.ended, lens, knew) : [];
  return {
    ...(ended.length ? { ended } : {}),
    thing: lens.display(o.id),
    givenFrom: name(o.from),
    givenTo: lens.display(o.to),
    giveCount: o.quantity,
    stackNow: o.stackNow,
    splitFrom: name(o.splitFrom),
    joinedStack: o.merged,
    forced: o.forced,
    witnesses: o.witnesses.map((w) => lens.display(w)),
    ...(o.into ? { intoContainer: true as const } : {}),
  };
}
export type GiveView = ReturnType<typeof giveView>;
