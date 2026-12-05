import type { CampaignConfig } from "../campaign/config.ts";
import {
  type Exit,
  MAX_EXITS,
  serializeEntityFile,
  type WayCrossing,
  type WayKind,
} from "../entity/entityFile.ts";
import { isRefusal, type Refusal, refuse } from "../errors.ts";
import {
  type Claim,
  claimId,
  eventId,
  type Ref,
} from "../knowledge/knowledge.ts";
import { isModuleOn, moduleOffRefusal } from "../modules/enabled.ts";
import type { CalendarDef } from "../time/calendar.ts";
import { peopleAt } from "../world/perception.ts";
import { exitWords, hiddenWrite, wayId, wayKnowledge } from "../world/ways.ts";
import { standingAt } from "../world/whereabouts.ts";
import type { CommitContext, Entity, Knowledge } from "../world.ts";
import { type FileWrite, type Plan, plan, validLine } from "./plan.ts";
import { knowledgeWrite } from "./record.ts";

export const EXPLORATION = "exploration";
const MAX_EXIT_MINUTES = 100_000;

const placeOrRefuse = (
  entities: ReadonlyMap<string, Entity>,
  id: string,
): Entity | Refusal => {
  const e = entities.get(id);
  if (!e) return refuse("UNKNOWN_ENTITY", `No place has the id “${id}”.`);
  if (e.header.kind !== "place")
    return refuse("NOT_A_PLACE", `“${id}” is not a place.`);
  return e;
};

const reasonOk = (reason: string | null) =>
  reason === null || validLine(reason, 200)
    ? null
    : refuse("BAD_TEXT", "--reason must be one line of up to 200 characters.");

export interface ExitInput {
  readonly from: string;
  readonly to: string;
  /** Undefined: leave as it is (a new exit has none). */
  readonly minutes?: number | null;
  /** "none" clears it. */
  readonly kind?: WayKind | "none";
  readonly crossing?: WayCrossing | "none";
  /** The way back too, alike. */
  readonly both: boolean;
  /** The exit is hidden (a secret change: no player view reads it). */
  readonly gm: boolean;
  readonly remove: boolean;
  readonly reason: string | null;
}

export interface ExitOutput {
  readonly from: string;
  readonly to: string;
  readonly action: "add" | "change" | "remove";
  readonly exits: readonly {
    readonly from: string;
    readonly to: string;
    readonly minutes: number | null;
    readonly kind?: WayKind;
    readonly crossing?: WayCrossing;
    readonly hidden?: true;
  }[];
  readonly hidden: boolean;
}

/**
 * Adds, changes or removes the exit from one place to another (and the way back, with --both).
 * A public exit's change is seen by everyone standing where it leaves from; a hidden one (`--gm`,
 * an exit already hidden, or one into a secret place) by nobody. Hiding an exit the party has seen is refused (PARTY_KNOWS):
 * what a view has seen it keeps.
 */
export function decideExit(
  input: ExitInput,
  world: {
    readonly config: CampaignConfig;
    readonly entities: ReadonlyMap<string, Entity>;
    readonly calendar: CalendarDef | null;
    /** Whether the party's map holds the exit from one place to another (playerView/map.ts seenWays). */
    readonly partySaw: (from: string, to: string) => boolean;
    /** The world pack's kinds of way (world/structure.ts); a kind outside them is refused. */
    readonly routes?: readonly string[];
  },
  ctx: CommitContext,
): Plan<ExitOutput> | Refusal {
  const explores = isModuleOn(world.config, EXPLORATION);
  if (
    !explores &&
    (input.gm || input.kind !== undefined || input.crossing !== undefined)
  )
    return moduleOffRefusal(EXPLORATION);
  const bad = reasonOk(input.reason);
  if (bad) return bad;
  if (
    input.kind !== undefined &&
    input.kind !== "none" &&
    world.routes !== undefined &&
    !world.routes.includes(input.kind)
  )
    return refuse(
      "UNKNOWN_WAY_KIND",
      `The world pack has no kind of way “${input.kind}”. Its kinds: ${world.routes.join(", ")}.`,
    );
  if (input.from === input.to)
    return refuse("USAGE", "An exit leads from a place to another place.");
  if (
    input.minutes !== undefined &&
    input.minutes !== null &&
    (!Number.isSafeInteger(input.minutes) ||
      input.minutes < 0 ||
      input.minutes > MAX_EXIT_MINUTES)
  )
    return refuse(
      "USAGE",
      "--minutes is a whole number from 0 to 100000 (a leg's time).",
    );
  const from = placeOrRefuse(world.entities, input.from);
  if (isRefusal(from)) return from;
  const to = placeOrRefuse(world.entities, input.to);
  if (isRefusal(to)) return to;
  const pairs: [Entity, string][] = [[from, to.header.id]];
  if (input.both) pairs.push([to, from.header.id]);
  const changes: FileWrite[] = [];
  const made: ExitOutput["exits"][number][] = [];
  let action: ExitOutput["action"] | null = null;
  let hidden = input.gm;
  for (const [place, target] of pairs) {
    const was = place.header.exits.find((x) => x.to === target);
    if (input.remove) {
      if (!was)
        return refuse(
          "NO_EXIT",
          `There is no exit from ${place.header.name} to ${world.entities.get(target)?.header.name ?? target}.`,
        );
      hidden ||= hiddenWrite(world.entities, was, undefined);
      action = "remove";
      changes.push({
        path: place.path,
        content: serializeEntityFile(
          {
            ...place.header,
            exits: place.header.exits.filter((x) => x.to !== target),
          },
          place.body,
        ),
      });
      made.push({ from: place.header.id, to: target, minutes: was.minutes });
      continue;
    }
    if (!was && place.header.exits.length >= MAX_EXITS)
      return refuse("TOO_LARGE", `A place has at most ${MAX_EXITS} exits.`);
    if (
      input.gm &&
      was &&
      !was.hidden &&
      world.partySaw(place.header.id, target)
    )
      return refuse(
        "PARTY_KNOWS",
        `The party has seen the exit from ${place.header.name}: it cannot be hidden from them now.`,
      );
    const kind = input.kind ?? was?.kind;
    const crossing = input.crossing ?? was?.crossing;
    const exit: Exit = {
      to: target,
      minutes:
        input.minutes === undefined ? (was?.minutes ?? null) : input.minutes,
      ...(kind === undefined || kind === "none" ? {} : { kind }),
      ...(crossing === undefined || crossing === "none" ? {} : { crossing }),
      ...(input.gm || was?.hidden ? { hidden: true as const } : {}),
    };
    hidden ||= hiddenWrite(world.entities, was, exit);
    action ??= was ? "change" : "add";
    if (was) action = action === "add" ? "add" : "change";
    changes.push({
      path: place.path,
      content: serializeEntityFile(
        {
          ...place.header,
          exits: was
            ? place.header.exits.map((x) => (x.to === target ? exit : x))
            : [...place.header.exits, exit],
        },
        place.body,
      ),
    });
    made.push({ from: place.header.id, ...exit });
  }
  const standing = standingAt(world.entities, world.calendar, ctx.minute);
  // a public way is seen by those where it leaves from (both ends, with the way back); a hidden
  // one by nobody
  const witnesses = hidden
    ? []
    : [
        ...new Set(
          pairs.flatMap(([place]) => peopleAt(place.header.id, standing)),
        ),
      ].sort();
  const verb =
    action === "remove"
      ? "no longer leads"
      : action === "add"
        ? "now leads"
        : "changed: it leads";
  const first = made[0];
  const what = first && action !== "remove" ? exitWords(first) : "";
  return plan({
    command: "exit",
    summary: `The way from ${from.header.name} ${verb} to ${to.header.name}${input.both ? " and back" : ""}${what ? ` (${what})` : ""}${hidden ? " [hidden]" : ""}${input.reason ? ` (${input.reason})` : ""}`,
    data: {
      action,
      from: from.header.id,
      to: to.header.id,
      both: input.both,
      exits: made,
      gm: hidden,
      witnesses,
      reason: input.reason,
    },
    changes,
    output: {
      from: from.header.id,
      to: to.header.id,
      action: action ?? "change",
      exits: made,
      hidden,
    },
  });
}

/**
 * Makes a place secret (`bardo hide <place>`): no player view shows it, or a way to it, until one
 * of its characters discovers it. One the party knows of is refused (PARTY_KNOWS). Nobody sees it.
 */
export function decideHide(
  input: { readonly place: string; readonly reason: string | null },
  world: {
    readonly config: CampaignConfig;
    readonly entities: ReadonlyMap<string, Entity>;
    /** Whether the party's map holds the place (playerView/map.ts playerMap: its sights, and what it knows of). */
    readonly partyKnows: (id: string) => boolean;
  },
): Plan<{ readonly place: string }> | Refusal {
  if (!isModuleOn(world.config, EXPLORATION))
    return moduleOffRefusal(EXPLORATION);
  const bad = reasonOk(input.reason);
  if (bad) return bad;
  const place = placeOrRefuse(world.entities, input.place);
  if (isRefusal(place)) return place;
  if (place.header.hidden)
    return refuse("USAGE", `${place.header.name} is hidden already.`);
  if (world.partyKnows(place.header.id))
    return refuse(
      "PARTY_KNOWS",
      `The party knows of ${place.header.name}: it cannot be hidden from them now.`,
    );
  return plan({
    command: "hide",
    summary: `${place.header.name} is now a secret place${input.reason ? ` (${input.reason})` : ""}`,
    data: {
      place: place.header.id,
      gm: true,
      witnesses: [],
      reason: input.reason,
    },
    changes: [
      {
        path: place.path,
        content: serializeEntityFile(
          { ...place.header, hidden: true },
          place.body,
        ),
      },
    ],
    output: { place: place.header.id },
  });
}

export interface DiscoverInput {
  /** A place (the way to it from where they stand, or the place itself), or `<from>:<to>`, an exit. */
  readonly target: string;
  readonly by: string | null;
  readonly reason: string | null;
}

export interface DiscoverOutput {
  readonly by: string | null;
  readonly at: string;
  readonly from: string | null;
  readonly to: string;
  readonly way: boolean;
  readonly place: boolean;
  /** Who learned it: everyone standing there who did not know it yet. */
  readonly learners: readonly string[];
}

/**
 * Discovery (docs/perception.md, "Hidden ways"): a hidden way or a secret place becomes known to
 * everyone standing where it is found, characters and NPCs, as a claim each holds (`link:` for the
 * exit, `place:` for the place), which `tell` passes on. Run it after the check that found it.
 * Those there see it happen; nobody else does.
 */
export function decideDiscover(
  input: DiscoverInput,
  world: {
    readonly config: CampaignConfig;
    readonly entities: ReadonlyMap<string, Entity>;
    readonly calendar: CalendarDef | null;
    readonly knowledge: (holder: string) => Knowledge;
  },
  ctx: CommitContext,
): Plan<DiscoverOutput> | Refusal {
  if (!isModuleOn(world.config, EXPLORATION))
    return moduleOffRefusal(EXPLORATION);
  const bad = reasonOk(input.reason);
  if (bad) return bad;
  const standing = standingAt(world.entities, world.calendar, ctx.minute);
  let here: string | null;
  if (input.by !== null) {
    const finder = standing.get(input.by);
    if (
      !finder ||
      (finder.header.kind !== "character" && finder.header.kind !== "npc")
    )
      return refuse(
        "UNKNOWN_ENTITY",
        `No character or NPC has the id “${input.by}”.`,
      );
    here = finder.header.at;
  } else {
    const at = new Set(
      world.config.party.map((id) => standing.get(id)?.header.at ?? null),
    );
    if (at.size !== 1)
      return refuse(
        "USAGE",
        "The party is not all in one place: name who found it (--by <character>).",
      );
    here = [...at][0] ?? null;
  }
  if (here === null || standing.get(here)?.header.kind !== "place")
    return refuse(
      "USAGE",
      "Whoever finds it must stand at a place: move them there first.",
    );
  const [a, b] = input.target.split(":");
  const explicit = b !== undefined;
  const fromId = explicit ? (a ?? "") : here;
  const toId = explicit ? b : input.target;
  const to = placeOrRefuse(world.entities, toId);
  if (isRefusal(to)) return to;
  let exit: Exit | undefined;
  if (explicit) {
    const from = placeOrRefuse(world.entities, fromId);
    if (isRefusal(from)) return from;
    exit = from.header.exits.find((x) => x.to === to.header.id);
    if (!exit)
      return refuse(
        "NO_EXIT",
        `There is no exit from ${from.header.name} to ${to.header.name}.`,
      );
  } else
    exit = world.entities
      .get(here)
      ?.header.exits.find((x) => x.to === to.header.id);
  const way = exit?.hidden === true;
  const place = to.header.hidden === true;
  if (!way && !place)
    return refuse(
      "NOTHING_HIDDEN",
      `Nothing about ${exit ? `the way to ${to.header.name}` : to.header.name} is hidden.`,
    );
  const from = exit ? fromId : null;
  const fromName =
    from === null ? null : (world.entities.get(from)?.header.name ?? from);
  const ev = eventId(ctx.seq);
  const sentence =
    way && fromName !== null
      ? `There is a hidden way from ${fromName} to ${to.header.name}.`
      : `${to.header.name} is a secret place.`;
  // a way found teaches the secret places at either end of it: every view then agrees it is
  // there (the map, search, the brief; review m14 P3-5)
  const fromSecret =
    from !== null && world.entities.get(from)?.header.hidden === true;
  const refs: Ref[] = [
    ...(way && from !== null
      ? [{ kind: "link" as const, id: wayId(from, to.header.id) }]
      : []),
    ...(place ? [{ kind: "place" as const, id: to.header.id }] : []),
    ...(fromSecret && from !== null
      ? [{ kind: "place" as const, id: from }]
      : []),
  ];
  const there = peopleAt(here, standing);
  const writes: FileWrite[] = [];
  const learners: string[] = [];
  for (const holder of there) {
    const k = world.knowledge(holder);
    const knows = wayKnowledge(k.claims, [holder]);
    const fresh = refs.filter((r) =>
      r.kind === "link"
        ? from === null || !knows.knowsWay(from, to.header.id)
        : !knows.knowsPlace(r.id),
    );
    if (fresh.length === 0) continue;
    const claims: Claim[] = fresh.map((about) => ({
      id: claimId(ev, holder, about),
      holder,
      about,
      mode: "observed",
      aware: true,
      state: "active",
      // each claim says its own thing: the way, or a secret place at either end of it (#77)
      asserts:
        about.kind === "link"
          ? sentence
          : `${world.entities.get(about.id)?.header.name ?? about.id} is a secret place.`,
      source: { kind: "event", ref: ev },
      sourceRevision: ctx.seq,
      at: ctx.seq,
      time: ctx.minute,
      secret: false,
    }));
    const write = knowledgeWrite(k, claims);
    if (isRefusal(write)) return write;
    writes.push(write);
    learners.push(holder);
  }
  if (learners.length === 0)
    return refuse(
      "NOTHING_HIDDEN",
      "Everyone there knows of it already.",
      "bardo tell passes it on to someone who does not.",
    );
  const finder =
    input.by === null
      ? "The party"
      : (world.entities.get(input.by)?.header.name ?? input.by);
  return plan({
    command: "discover",
    summary: `${finder} found ${way && fromName !== null ? `a hidden way from ${fromName} to ${to.header.name}` : `the secret place ${to.header.name}`}${input.reason ? ` (${input.reason})` : ""}`,
    data: {
      by: input.by,
      at: here,
      from,
      to: to.header.id,
      way,
      place,
      learners,
      witnesses: there,
      reason: input.reason,
    },
    changes: writes,
    output: {
      by: input.by,
      at: here,
      from,
      to: to.header.id,
      way,
      place,
      learners,
    },
  });
}
