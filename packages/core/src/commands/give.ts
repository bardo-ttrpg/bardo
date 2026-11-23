import { isValidId } from "../campaign/path.ts";
import {
  type EntityHeader,
  MAX_ENTITIES,
  MAX_QUANTITY,
  quantityOf,
  serializeEntityFile,
} from "../entity/entityFile.ts";
import { isRefusal, type Refusal, refuse } from "../errors.ts";
import { claimId } from "../knowledge/claimsFromEvents.ts";
import {
  type Claim,
  eventId,
  knowsName,
  knowsSecret,
  type Ref,
  secretFact,
} from "../knowledge/knowledge.ts";
import { witnessesOf } from "../knowledge/witnesses.ts";
import type { CalendarDef } from "../time/calendar.ts";
import type { Lens } from "../views/lens.ts";
import { standingAt } from "../world/whereabouts.ts";
import type { CommitContext, Entity, Knowledge } from "../world.ts";
import { type FileWrite, type Plan, plan, validLine } from "./plan.ts";
import { knowledgeWrite } from "./record.ts";
import { believedFacts, placeOfEntity, type Seen } from "./set.ts";

export interface GiveInput {
  readonly thing: string;
  readonly to: string;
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

/** The id a split stack gets: the thing's own id and the next free number. */
export function splitId(
  id: string,
  entities: ReadonlyMap<string, Entity>,
  paths: ReadonlySet<string>,
): string | null {
  for (let n = 2; n < 10_000; n++) {
    const next = `${id.slice(0, 56).replace(/-+$/, "")}-${n}`;
    if (
      isValidId(next) &&
      !entities.has(next) &&
      !paths.has(`things/${next}.md`)
    )
      return next;
  }
  return null;
}

/**
 * What the setup gate reads of a give (registry: give's creation test): who receives it, whether
 * it is forced, who or what holds the thing now and that holder's kind. The CLI asks the gate with
 * the same data before it decides.
 */
export function giveGateData(
  thing: string,
  to: string,
  forced: boolean,
  entities: ReadonlyMap<string, Entity>,
) {
  const from = entities.get(thing)?.header.at ?? null;
  const fromKind =
    from === null ? null : (entities.get(from)?.header.kind ?? null);
  return { from, fromKind, to, forced };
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
  const to = standing.get(input.to);
  if (!to) return refuse("UNKNOWN_ENTITY", `Nothing has the id “${input.to}”.`);
  if (!isPerson(to) && to.header.kind !== "place")
    return refuse(
      "BAD_LOCATION",
      "A thing goes to a character, an NPC or a place.",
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
  if (t.header.at === to.header.id)
    return refuse("ALREADY_THERE", `${t.header.id} is already there.`);
  const from = t.header.at;
  const giverPlace = placeOfEntity(t, standing);
  const receiverPlace = placeOfEntity(to, standing);
  if (!input.force && (giverPlace === null || giverPlace !== receiverPlace))
    return refuse(
      "NOT_TOGETHER",
      "The thing and its receiver are not at the same place.",
      'Move them together first, or use --force --reason "<why>" for story fiat.',
    );
  const seen = new Set<string>();
  for (const place of new Set([giverPlace, receiverPlace]))
    if (place !== null) {
      const w = witnessesOf(standing, { place, gm: false, who: null });
      if (!("_tag" in w)) for (const id of w.holders) seen.add(id);
    }
  for (const id of [from, input.to])
    if (id !== null && isPerson(standing.get(id))) seen.add(id);
  const witnesses = [...seen].sort();
  const changes: FileWrite[] = [];
  let id = t.header.id;
  let merged = false;
  let stackNow: number | null = null;
  if (count === have) {
    changes.push({
      path: t.path,
      content: serializeEntityFile({ ...t.header, at: input.to }, t.body),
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
        x.header.at === input.to &&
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
      const next = splitId(t.header.id, world.entities, world.paths);
      if (next === null)
        return refuse(
          "ID_TAKEN",
          `No free id is left for a part of ${t.header.id}.`,
        );
      id = next;
      changes.push({
        path: `things/${next}.md`,
        content: serializeEntityFile(
          { ...t.header, id: next, at: input.to, quantity: count },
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
  return plan({
    command: "give",
    summary: `${what} went to ${toName}${input.force ? " [forced]" : ""}${why}`,
    data: {
      thing: t.header.id,
      id,
      ...giveGateData(t.header.id, input.to, input.force, world.entities),
      count,
      merged,
      reason: input.reason,
      witnesses,
    },
    changes,
    output: {
      id,
      from,
      to: input.to,
      quantity: count,
      stackNow,
      splitFrom: count === have ? null : t.header.id,
      merged,
      forced: input.force,
      witnesses,
    },
  });
}

/** A give as the view may see it: every entity named as the view knows it. */
export function giveView(o: GiveOutput, lens: Lens) {
  const name = (id: string | null) => (id === null ? null : lens.display(id));
  return {
    thing: lens.display(o.id),
    givenFrom: name(o.from),
    givenTo: lens.display(o.to),
    giveCount: o.quantity,
    stackNow: o.stackNow,
    splitFrom: name(o.splitFrom),
    joinedStack: o.merged,
    forced: o.forced,
    witnesses: o.witnesses.map((w) => lens.display(w)),
  };
}
export type GiveView = ReturnType<typeof giveView>;
