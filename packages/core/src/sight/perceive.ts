import type { CampaignConfig } from "../campaign/config.ts";
import { fightStatus, secretStats } from "../commands/fight.ts";
import {
  type EventContext,
  eventContext,
  firedOf,
  type ShownEvent,
  shownEvent,
} from "../commands/history.ts";
import { bystandersIn, lineNames, wentOn } from "../commands/named.ts";
import {
  believedHeld,
  playerSheetValues,
  type SceneTiming,
} from "../commands/scene.ts";
import {
  beliefOf,
  beliefsOf,
  believedFacts,
  type factHistory,
} from "../commands/set.ts";
import type { Exit } from "../entity/entityFile.ts";
import { quantityOf } from "../entity/entityFile.ts";
import {
  contentsOf,
  MAX_NESTING,
  thingValue,
  VALUE_KEY,
} from "../entity/inventory.ts";
import { PROFILE_FIELDS } from "../entity/profile.ts";
import { isRefusal } from "../errors.ts";
import { DEFEATED } from "../fight/tracker.ts";
import { seenViewCount, viewCount } from "../fight/viewCount.ts";
import {
  type Claim,
  claimedStamp,
  knowsSecret,
  nameStamp,
  visibleClaims,
} from "../knowledge/knowledge.ts";
import { decidesFollowing } from "../languages/speakers.ts";
import {
  type DiceLine,
  type EventLine,
  type RollLine,
  undoneSeqs,
} from "../log/events.ts";
import type { HeldChange } from "../log/heldChanges.ts";
import { rollPerceives, SOMEONE } from "../log/perceived.ts";
import { eventSpecOf, isStoryEvent } from "../log/registry.ts";
import { BOND_PREFIX } from "../playerView/bonds.ts";
import { firedKey } from "../playerView/reply.ts";
import type { SuppliesRule } from "../rules/supplies.ts";
import { stripGmOnly } from "../secrets.ts";
import type { EngineState } from "../state.ts";
import type { CalendarDef } from "../time/calendar.ts";
import { shownConditions } from "../time/masks.ts";
import { partyHoldsStock } from "../travel/supplies.ts";
import {
  believedCounter,
  believedCounters,
  type HeldHistory,
  knewBefore,
} from "../views/held.ts";
import {
  HIDDEN,
  type Lens,
  type Protected,
  type ViewSpec,
} from "../views/lens.ts";
import { lensFor, viewClaims } from "../views/viewLens.ts";
import { fightSeenBy, perceivedBy } from "../world/perception.ts";
import {
  exitsSeen,
  isHiddenWay,
  seesExit,
  seesPlace,
  wayEnds,
  wayKnowledge,
} from "../world/ways.ts";
import { standingAt } from "../world/whereabouts.ts";
import type { Entity } from "../world.ts";
import {
  namePart,
  nameToken,
  PARTY_VIEWER,
  type PresentFight,
  type PresentHeld,
  type PresentMap,
  type PresentRef,
  type PresentScene,
  type PresentSight,
  reasonPart,
  type SeenEvent,
  type Sight,
  type SightCondition,
  type SightDie,
  type SightExit,
  type SightFact,
  type SightHeld,
  type SightViewer,
  type SightWays,
  type StoredSights,
  storedSight,
  tokenIds,
  unmarked,
} from "./sight.ts";

/**
 * The world an event is perceived in. When the event is decided: the campaign as the event leaves
 * it, and the log up to and including it. When an old event without sights is read: the campaign
 * as it stands, and the whole log (legacyPerceiver).
 */
export interface PerceiveWorld {
  readonly config: CampaignConfig;
  readonly entities: ReadonlyMap<string, Entity>;
  /** A party character's knowledge claims. */
  readonly claimsOf: (holder: string) => readonly Claim[];
  readonly retired: readonly Protected[];
  readonly events: readonly EventLine[];
  /** The dice log: the rolls of the events, at least. */
  readonly dice: readonly DiceLine[];
  /** The calendar, for where routines stand people at the event's minute. */
  readonly calendar?: CalendarDef | null;
}

/** The viewers an event has sights for: the party, and each party character. */
export const viewersOf = (config: CampaignConfig): SightViewer[] => [
  PARTY_VIEWER,
  ...config.party,
];

export const viewSpecOf = (viewer: SightViewer): ViewSpec =>
  viewer === PARTY_VIEWER
    ? { kind: "party" }
    : { kind: "character", id: viewer };

/** The viewer key of a player lens: the party's, or its one character's. */
export const viewerOfLens = (lens: Lens): SightViewer =>
  lens.kind === "party" ? PARTY_VIEWER : (lens.viewers[0] ?? PARTY_VIEWER);

/**
 * A lens that names every entity by its name token, and writes every name the view has not
 * learned inside text as its token too (Lens.tokenize), redacting nothing else: what a sight is
 * written with, so it holds no hidden name, names are resolved as the view knows them when it is
 * read, and nothing a view learns later is frozen into a line.
 */
const tokenLens = (lens: Lens): Lens => ({
  ...lens,
  display: (id, header) => {
    const shown = lens.display(id, header);
    return shown.id === undefined
      ? { name: nameToken(id) }
      : { id: shown.id, name: nameToken(id) };
  },
  redact: (t) => lens.tokenize(t),
  redactValue: (v) => (typeof v === "string" ? lens.tokenize(v) : v),
});

const ids = (x: unknown): string[] =>
  typeof x === "string"
    ? [x]
    : Array.isArray(x)
      ? x.filter((v): v is string => typeof v === "string")
      : [];

/** The places a move or journey took those who went on it. */
const placesOf = (e: EventLine) => [
  ...ids(e.data.to),
  ...(Array.isArray(e.data.legs)
    ? e.data.legs.flatMap((l) =>
        typeof l === "object" && l !== null && "to" in l ? ids(l.to) : [],
      )
    : []),
];

/** How sights are worked out in one world: each viewer's lens and log, built once. */
export interface Perceiver {
  /** What `viewer` perceived of `e` (an event of the world's log); null: nothing. */
  readonly sight: (e: EventLine, viewer: SightViewer) => Sight | null;
}

/**
 * The only maker of sights. Each event recorded, as it was decided, who perceived what of it
 * (its witnesses, `seen`, who saw each side of a roll, who watched a move: world/perception.ts on
 * the world before and after it). This reads that record for each viewer, through the one rule
 * for each event kind (log/registry.ts), and keeps what the viewer perceived, in its terms.
 */
export function perceiver(world: PerceiveWorld): Perceiver {
  const viewing = new Map<SightViewer, Viewing | null>();
  const shared = eventContext(world.events, []);
  const view = (viewer: SightViewer) => {
    if (viewing.has(viewer)) return viewing.get(viewer) ?? null;
    const spec = viewSpecOf(viewer);
    const claims = viewClaims(spec, world.config, world.entities, (id) =>
      world.claimsOf(id),
    );
    const lens = lensFor(spec, {
      config: world.config,
      entities: world.entities,
      claims,
      retired: world.retired,
    });
    const v = isRefusal(lens)
      ? null
      : {
          lens: tokenLens(lens),
          real: lens,
          context: {
            ...shared,
            beliefs: beliefsOf(world.events, claims),
          },
        };
    viewing.set(viewer, v);
    return v;
  };
  const stood = new Map<number, ReadonlyMap<string, Entity>>();
  const standing = (minute: number) => {
    const known = stood.get(minute);
    if (known) return known;
    const at = standingAt(world.entities, world.calendar ?? null, minute);
    stood.set(minute, at);
    return at;
  };
  return perceiving(view, { ...world, standing });
}

/** A viewer's lens (`lens` writes the line; `real` decides what it hides) and its log. */
interface Viewing {
  readonly lens: Lens;
  readonly real: Lens;
  readonly context: EventContext;
}

/**
 * The sights of old events (written before Bardo stored sights), for the one player view `lens`
 * reads them in, with its own log (`context`): from what each recorded then, with the safest
 * reading. Where it recorded who saw it, that decides; where it did not (log/registry.ts
 * EventSpec.unrecorded), it shows in no player view; it names only what its line shows and the
 * view's own characters, since where anyone stood then is not at hand. The log is never
 * rewritten: these are worked out each time the event is read.
 */
export function legacyPerceiver(
  lens: Lens,
  context: () => EventContext,
  log: {
    readonly events: readonly EventLine[];
    readonly dice: readonly DiceLine[];
    readonly entities?: ReadonlyMap<string, Entity>;
  },
): Perceiver {
  const viewer = viewerOfLens(lens);
  const v: Viewing = {
    lens: tokenLens(lens),
    real: lens,
    get context() {
      return context();
    },
  };
  return perceiving((w) => (w === viewer ? v : null), {
    events: log.events,
    dice: log.dice,
    entities: log.entities ?? new Map(),
    config: { party: lens.party },
  });
}

function perceiving(
  view: (viewer: SightViewer) => Viewing | null,
  world: {
    readonly events: readonly EventLine[];
    readonly dice: readonly DiceLine[];
    readonly entities: ReadonlyMap<string, Entity>;
    readonly config: { readonly party: readonly string[] };
    /**
     * Where people stood at a minute, routines included, in the world the event was decided in;
     * absent for an old event read in the world as it stands now, which is not where anyone
     * stood then.
     */
    readonly standing?: (minute: number) => ReadonlyMap<string, Entity>;
  },
): Perceiver {
  const bySeq = new Map(world.events.map((e) => [e.seq, e]));
  const rollsBySeq = new Map<number, RollLine[]>();
  for (const d of world.dice)
    if (d.type === "roll")
      rollsBySeq.set(d.seq, [...(rollsBySeq.get(d.seq) ?? []), d]);
  const diceOf = (seq: number) => rollsBySeq.get(seq) ?? [];
  const made = new Map<string, Sight | null>();
  const sight = (
    e: EventLine,
    viewer: SightViewer,
    depth = 0,
  ): Sight | null => {
    const key = `${e.seq}\u0000${viewer}`;
    if (made.has(key)) return made.get(key) ?? null;
    const v = view(viewer);
    let out: Sight | null = null;
    if (v !== null && e.undoes !== null) {
      // an undo is seen as the event it undid was, and only by those who saw something of it; a
      // name the viewer learned in that event and unlearns with it is a token again
      const undone = bySeq.get(e.undoes);
      const was =
        undone === undefined || depth > 8
          ? null
          : (storedSight(undone, viewer, world.config.party) ??
            sight(undone, viewer, depth + 1));
      out =
        was === null
          ? null
          : {
              command: "undo",
              line:
                was.line === null
                  ? null
                  : `Undid event ${e.undoes}: ${v.real.tokenize(was.line)}`,
              names: [],
              rolls: [...e.rolls],
              undoes: e.undoes,
              bookkeeping: true,
            };
    } else if (v !== null) {
      const shown = shownEvent(v.lens, e, v.context);
      out = sightOf(e, shown, v, world, diceOf(e.seq));
    }
    made.set(key, out);
    return out;
  };
  return { sight: (e, viewer) => sight(e, viewer) };
}

function sightOf(
  e: EventLine,
  shown: ShownEvent | null,
  v: Viewing,
  world: {
    readonly entities: ReadonlyMap<string, Entity>;
    readonly config: { readonly party: readonly string[] };
    readonly standing?: (minute: number) => ReadonlyMap<string, Entity>;
  },
  dice: readonly RollLine[],
): Sight | null {
  const { lens, real, context } = v;
  const { entities } = world;
  const spec = eventSpecOf(e);
  // the GM's open dice count in every view, and an old event that cannot tell who saw it parts rolls in each
  const weighed = dice.filter(
    (d) => d.gm !== true && (shown !== null || d.who === null),
  );
  const unrecorded = shown === null && spec?.unrecorded?.(e.data) === true;
  // news of a condition reaches the view's beliefs even where it read no line of the event
  const conditions = conditionNews(e, real, context);
  // a fight event's line counts the fight as the view was shown it, as the log stood then
  const fight =
    e.command === "fight" &&
    shown !== null &&
    !shown.standIn &&
    e.data.action !== "settings"
      ? viewCount(context.fights, real.viewers, e.seq)
      : null;
  const facts = factNews(e, real, context);
  const taught = nameNews(e, real, context, entities);
  if (
    shown === null &&
    weighed.length === 0 &&
    !unrecorded &&
    conditions.length === 0 &&
    facts.length === 0 &&
    taught.learned.length === 0 &&
    taught.discovered.length === 0 &&
    taught.forgets.length === 0
  )
    return null;
  const kindOf = (id: string) => entities.get(id)?.header.kind ?? null;
  // what fired in front of the view: every one there then stood with one of its characters
  const fired =
    shown === null
      ? []
      : firedOf(e).filter(
          (f) =>
            !f.gm &&
            Array.isArray(f.witnesses) &&
            f.witnesses.some((w) => lens.viewers.includes(w)),
        );
  const there = new Set(
    fired.flatMap((f) => [
      ...(Array.isArray(f.witnesses)
        ? f.witnesses.filter((w): w is string => typeof w === "string")
        : []),
      ...(typeof f.place === "string" ? [f.place] : []),
    ]),
  );
  const names =
    shown === null
      ? []
      : [...new Set([...lineNames(e, shown, lens.viewers), ...there])]
          .filter(perceivedAt(e, shown, lens.viewers, world, there))
          .map((id) => ({ id, kind: kindOf(id) }));
  const visits =
    shown !== null &&
    !shown.standIn &&
    spec?.visits === true &&
    wentOn(e, lens.viewers)
      ? [...new Set(placesOf(e))].filter((id) => kindOf(id) === "place")
      : [];
  const ways = waysSeen(e, shown, v, world, taught.discovered);
  const keys = weighed.map((d) => {
    const key = keyOf(d, e, real);
    return {
      id: d.id,
      key: key.key,
      ...(key.blind ? { blind: true as const } : {}),
    };
  });
  const held = shown === null && !unrecorded ? [] : heldSeen(e, real, context);
  const touched = shown === null || shown.standIn ? null : touchOf(e);
  const own =
    shown === null || shown.standIn
      ? []
      : dice.filter(
          (d) =>
            d.gm !== true && d.who !== null && lens.viewers.includes(d.who),
        );
  const acted =
    shown === null || shown.standIn
      ? []
      : [...new Set(spec?.actors?.(e.data) ?? [])].filter((id) =>
          real.viewers.includes(id),
        );
  return {
    command: shown?.command ?? e.command,
    line: shown?.summary ?? null,
    names,
    ...(visits.length ? { visits } : {}),
    // a GM-only die of an event the view saw (an encounter check, a secret counter's effect) is no roll of its line
    rolls:
      shown === null || shown.standIn
        ? []
        : e.rolls.filter(
            (id) => !dice.some((d) => d.id === id && d.gm === true),
          ),
    ...(keys.length ? { keys } : {}),
    ...(held.length ? { held } : {}),
    ...(touched === null ? {} : { touches: touched }),
    ...(isStoryEvent(e) ? {} : { bookkeeping: true as const }),
    ...(spec?.handChange ? { handChange: true as const } : {}),
    ...(unrecorded ? { parts: true as const } : {}),
    ...(own.length ? { dice: own.map((d) => dieOf(d, e, real)) } : {}),
    ...(acted.length ? { actors: acted } : {}),
    ...(conditions.length ? { conditions } : {}),
    ...(facts.length ? { facts } : {}),
    ...(taught.learned.length ? { learned: taught.learned } : {}),
    ...(taught.discovered.length ? { discovered: taught.discovered } : {}),
    ...(ways.length ? { ways } : {}),
    ...(taught.forgets.length ? { forgets: taught.forgets } : {}),
    ...(fight === null ? {} : { fight }),
    ...(fired.length ? { fired: fired.map(firedKey) } : {}),
  };
}

/** An exit as a sight keeps it (SightExit). */
const sightExit = (x: Exit): SightExit => ({
  to: x.to,
  minutes: x.minutes,
  ...(x.kind ? { waykind: x.kind } : {}),
  ...(x.crossing ? { waycrossing: x.crossing } : {}),
});

/**
 * The ways the view saw in event `e` (Sight.ways): at every place its characters stood on a move
 * or journey they went on (where they set out, passed and arrived), all the exits they saw there;
 * an exit's change whose line it read (it stood where the exit leaves from); a hidden way its
 * characters were taught. Worked out only in the world the event was decided in (`standing`): an
 * old event read in today's world saw no ways (the safest reading).
 */
function waysSeen(
  e: EventLine,
  shown: ShownEvent | null,
  v: Viewing,
  world: {
    readonly entities: ReadonlyMap<string, Entity>;
    readonly standing?: (minute: number) => ReadonlyMap<string, Entity>;
  },
  discovered: readonly { kind: string; id: string }[],
): SightWays[] {
  if (world.standing === undefined) return [];
  const { entities } = world;
  const viewers = v.real.viewers;
  const k = wayKnowledge(v.context.beliefs.claims, viewers);
  const out: SightWays[] = [];
  const isPlace = (id: unknown): id is string =>
    typeof id === "string" && entities.get(id)?.header.kind === "place";
  if (shown !== null && !shown.standIn && wentOn(e, viewers)) {
    const from = e.data.from;
    const starts =
      typeof from === "string"
        ? [from]
        : typeof from === "object" && from !== null
          ? Object.entries(from).flatMap(([who, at]) =>
              viewers.includes(who) ? [at] : [],
            )
          : [];
    // a place passed in the middle of a journey is seen, not visited (docs/perception.md)
    const end = typeof e.data.to === "string" ? e.data.to : null;
    for (const at of new Set([...starts, ...placesOf(e)]))
      if (isPlace(at))
        out.push({
          at,
          exits: exitsSeen(entities, entities.get(at), k).map(sightExit),
          whole: true,
          ...(at !== end && !starts.includes(at)
            ? { through: true as const }
            : {}),
        });
  }
  if (
    e.command === "exit" &&
    shown !== null &&
    !shown.standIn &&
    Array.isArray(e.data.exits)
  )
    for (const x of e.data.exits) {
      if (typeof x !== "object" || x === null || !("from" in x)) continue;
      const w = x as Exit & { readonly from: unknown };
      if (!isPlace(w.from)) continue;
      out.push({
        at: w.from,
        exits: [
          e.data.action === "remove"
            ? { to: w.to, minutes: w.minutes, gone: true as const }
            : sightExit(w),
        ],
      });
    }
  for (const d of discovered) {
    if (d.kind !== "link") continue;
    const ends = wayEnds(d.id);
    const x = ends
      ? entities.get(ends.from)?.header.exits.find((y) => y.to === ends.to)
      : undefined;
    if (ends && x) out.push({ at: ends.from, exits: [sightExit(x)] });
  }
  return out;
}

/**
 * Whether the view's characters perceived `id` at event `e` (docs/perception.md, "Names"), for an
 * id the event names only as a witness or as where something came from (a giver, a teller): it is
 * one of them, its line shows it, it stood where a consequence fired in front of them, or, in the
 * world the event was decided in, they perceived it then (world/perception.ts: where one of them
 * stands, or a thing they carry or that lies there). An old event, read in the world as it stands
 * now, keeps only the first three: the safest reading. So a witness at the far end of a forced
 * give or fight start, or a far giver or teller, is known to no one. What the event is about (who
 * acts, on whom, what, where to) is its line's, and EventSpec.unnamed says what that leaves out.
 */
const perceivedAt = (
  e: EventLine,
  shown: ShownEvent,
  viewers: readonly string[],
  world: {
    readonly entities: ReadonlyMap<string, Entity>;
    readonly config: { readonly party: readonly string[] };
    readonly standing?: (minute: number) => ReadonlyMap<string, Entity>;
  },
  there: ReadonlySet<string>,
) => {
  const bystanders = bystandersIn(e);
  const shows = tokenIds(shown.summary);
  return (id: string): boolean => {
    if (!bystanders.has(id) || viewers.includes(id)) return true;
    if (there.has(id) || shows.has(id)) return true;
    const standing = world.standing?.(e.minute);
    const subject = standing?.get(id) ?? world.entities.get(id);
    return (
      standing !== undefined &&
      subject !== undefined &&
      perceivedBy(viewers, subject, standing, world.config.party)
    );
  };
};

/**
 * What event `e` told the view of open facts (Sight.facts; commands/set.ts beliefOf): each open
 * change it made that one of the view's characters witnessed, then each value learn --secret
 * told one of them in it, as the open history had that fact then.
 */
function factNews(
  e: EventLine,
  lens: Lens,
  context: EventContext,
): SightFact[] {
  const out: SightFact[] = [];
  const history = context.beliefs.facts;
  for (const [k, list] of history)
    for (const c of list)
      if (
        c.seq === e.seq &&
        c.witnesses.some((w) => lens.viewers.includes(w))
      ) {
        const [holder = "", key = ""] = splitFact(k);
        // a change to the value the view believed already, from a change it saw (no claim it
        // may forget), is no news: the view reads exactly as if the change never was (a set or
        // a bond that differs only from a truth it never saw)
        const all = beliefOf(
          holder,
          key,
          lens.viewers,
          context.beliefs,
          e.seq,
          c.before,
        );
        const seen = beliefOf(
          holder,
          key,
          lens.viewers,
          { facts: context.beliefs.facts, claims: [] },
          e.seq,
          c.before,
        );
        if (all.at === seen.at && all.value === c.after) continue;
        out.push({ holder, key, after: c.after });
      }
  for (const c of context.beliefs.claims) {
    if (
      c.at !== e.seq ||
      !lens.viewers.includes(c.holder) ||
      c.about.kind !== "fact" ||
      c.gmOnly ||
      c.valued === undefined
    )
      continue;
    const list = history.get(c.about.id) ?? [];
    const last = list.filter((x) => x.seq <= c.at).at(-1);
    const v = last ? last.after : (list[0]?.before ?? null);
    if (v === null || nameStamp(String(v)) !== c.valued) continue;
    const [holder = "", key = ""] = splitFact(c.about.id);
    out.push({ holder, key, after: v, claim: c.id });
  }
  return out;
}

const splitFact = (k: string) => {
  const at = k.indexOf("#");
  return [k.slice(0, at), k.slice(at + 1)];
};

/**
 * The names event `e` taught the view's characters (Sight.learned: each live name claim it
 * made), and the claims of theirs it forgot (learn --forget).
 */
function nameNews(
  e: EventLine,
  lens: Lens,
  context: EventContext,
  entities: ReadonlyMap<string, Entity>,
) {
  const learned = context.beliefs.claims.flatMap((c) => {
    if (
      c.at !== e.seq ||
      !lens.viewers.includes(c.holder) ||
      c.about.kind !== "name" ||
      !c.aware ||
      c.gmOnly
    )
      return [];
    const stamp = claimedStamp(c, entities.get(c.about.id)?.header.name);
    return stamp === undefined ? [] : [{ id: c.about.id, claim: c.id, stamp }];
  });
  // the hidden ways and secret places it taught them (world/ways.ts), as names are taught
  const discovered = context.beliefs.claims.flatMap((c) =>
    c.at !== e.seq ||
    !lens.viewers.includes(c.holder) ||
    (c.about.kind !== "link" && c.about.kind !== "place") ||
    !c.aware ||
    c.gmOnly
      ? []
      : [{ kind: c.about.kind, id: c.about.id, claim: c.id }],
  );
  const forgets =
    e.command === "learn" &&
    typeof e.data.forget === "string" &&
    typeof e.data.who === "string" &&
    lens.viewers.includes(e.data.who)
      ? [e.data.forget]
      : [];
  return { learned, discovered, forgets };
}

/**
 * What event `e` told the view of conditions (Sight.conditions): its entries in the log's
 * condition history (views/held.ts heldHistory: the changes in the party's world, then what the
 * event's meetings showed, then what learn --condition told), each that one of the view's
 * characters had, with those characters. That someone else is without a condition the view did
 * not believe they had is no news to it, whether a meeting shows it or a change it never knew of
 * ends: the history names every condition the log ever gave them, and the view knows nothing of
 * those it never saw.
 */
function conditionNews(
  e: EventLine,
  lens: Lens,
  context: EventContext,
): SightCondition[] {
  const out: SightCondition[] = [];
  for (const list of context.held.conditions.values()) {
    let held = false;
    let told: readonly string[] = [];
    for (const c of list) {
      if (c.seq > e.seq) break;
      const by = c.witnesses.filter((w) => lens.viewers.includes(w));
      if (!by.length) continue;
      const self = lens.viewers.includes(c.holder);
      const end = c.toldEnd === true && !told.some((w) => by.includes(w));
      const news = self || c.after || (held && !end);
      if (!end) {
        held = c.after;
        told = c.told === true ? by : [];
      }
      if (c.seq !== e.seq || !news) continue;
      out.push({
        holder: c.holder,
        key: c.key,
        before: c.before,
        after: c.after,
        by,
        ...(c.observed === true ? { observed: true as const } : {}),
        ...(c.told === true ? { told: true as const } : {}),
        ...(c.toldEnd === true ? { toldEnd: true as const } : {}),
      });
    }
  }
  return out;
}

const str = (x: unknown) => (typeof x === "string" ? x : null);

/** The quest actions that move a quest (commands/quest.ts lastTouches). */
const QUEST_MOVES = new Set(["add", "step", "done-step", "clue", "deadline"]);

/** The quest or thread an event moves, as a stall count reads it (commands/quest.ts lastTouches). */
function touchOf(e: EventLine): NonNullable<Sight["touches"]> | null {
  const { action, quest, thread } = e.data;
  if (
    e.command === "quest" &&
    typeof quest === "string" &&
    typeof action === "string" &&
    QUEST_MOVES.has(action)
  )
    return { kind: "quest", id: quest };
  if (
    (e.command === "thread" || e.command === "clue") &&
    typeof thread === "string"
  )
    return { kind: "thread", id: thread };
  return null;
}

/**
 * A roll's people as its line shows them to `lens` (history.ts rollShows), their names left to
 * be redacted when the key is read (namePart).
 */
function sidesShown(lens: Lens, e: EventLine) {
  const { who, vs, target, targetName } = e.data;
  const side = (id: unknown) =>
    typeof id !== "string"
      ? null
      : e.command !== "roll"
        ? id
        : rollPerceives(e.data, lens.viewers, id)
          ? namePart(id)
          : SOMEONE;
  const about =
    e.command === "roll" &&
    typeof target === "string" &&
    typeof targetName === "string" &&
    rollPerceives(e.data, lens.viewers, target)
      ? namePart(lens.tokenize(targetName))
      : null;
  return { who: side(who), vs: side(vs), target: about };
}

/**
 * What the view keys a roll on (log/events.ts shownKey), as a key template: its people as its
 * line shows them, the check or table, and either its reason and label as the view reads them,
 * or, for a forced roll or one about no party character, its dice, sides and label but never the
 * GM's reason.
 */
function keyOf(
  r: RollLine,
  e: EventLine,
  lens: Lens,
): { readonly key: string; readonly blind: boolean } {
  const sides = e.data;
  const shown = sidesShown(lens, e);
  const label =
    r.label === undefined ? "" : `|label:${reasonPart(lens.tokenize(r.label))}`;
  const about = [sides.who, sides.vs, sides.target];
  const blind =
    sides.forced === true ||
    (r.who !== null &&
      !about.some((id) => typeof id === "string" && lens.party.includes(id)));
  const who =
    r.who === null
      ? null
      : r.who === sides.who
        ? shown.who
        : r.who === sides.vs
          ? shown.vs
          : r.who;
  const table = r.table === undefined ? "" : `table:${r.table}|`;
  if (!blind)
    return {
      key: unmarked(
        `${who ?? ""}|${r.check ?? ""}|${table}${r.reason === null ? `expr:${r.expr}` : `why:${reasonPart(lens.tokenize(r.reason))}`}${label}`,
      ),
      blind: false,
    };
  return {
    key: unmarked(
      `${who ?? ""}|${r.check ?? ""}|${table}expr:${r.expr}|sides:${shown.who ?? ""},${shown.vs ?? ""},${shown.target ?? ""}${label}`,
    ),
    blind: true,
  };
}

/**
 * The counters and conditions an event changed, as the view read them, for what parts two rolls
 * (log/events.ts partingEvents): a counter from the value it believed (none of a secret one), a
 * condition in the party's world, and only those whose holder one of its viewers perceived.
 */
function heldSeen(
  e: EventLine,
  lens: Lens,
  context: EventContext,
): SightHeld[] {
  const sees = (c: HeldChange) =>
    e.command === "roll"
      ? rollPerceives(e.data, lens.viewers, c.holder)
      : c.kind === "condition"
        ? c.witnesses.some((w) => lens.viewers.includes(w))
        : c.kind === "counter"
          ? lens.viewers.includes(c.holder) ||
            (Array.isArray(e.data.witnesses) &&
              e.data.witnesses.some(
                (w) => typeof w === "string" && lens.viewers.includes(w),
              ))
          : true;
  const knew = knewBefore(context.held, lens.viewers, e.seq);
  return (eventSpecOf(e)?.held?.(e.data) ?? []).flatMap((c): SightHeld[] => {
    if (!sees(c)) return [];
    if (c.kind === "counter") {
      if (lens.hides(c.holder, c.key)) return [];
      const before = believedCounter(
        context.held,
        c.holder,
        c.key,
        c.before,
        e.seq,
      );
      return [
        { kind: c.kind, holder: c.holder, key: c.key, before, after: c.after },
      ];
    }
    if (c.kind === "condition") {
      if (c.gm) return [];
      const seen = c.seen ?? c;
      // a condition the view did not know of ends unseen: its line says nothing of it
      if (!seen.after && !knew(c.holder, c.key)) return [];
      return [
        {
          kind: c.kind,
          holder: c.holder,
          key: c.key,
          before: seen.before,
          after: seen.after,
        },
      ];
    }
    return [
      {
        kind: c.kind,
        holder: c.holder,
        key: c.key,
        before: c.before,
        after: c.after,
      },
    ];
  });
}

/** One of the viewer's own rolls, as history --rolls lists it. */
function dieOf(r: RollLine, e: EventLine, lens: Lens): SightDie {
  const hidden =
    r.secretStat === true ||
    r.terms.some(
      (t) => t.kind === "stat" && r.who !== null && lens.hides(r.who, t.name),
    );
  const target = e.data.roll === r.id ? sidesShown(lens, e).target : null;
  const forced = e.command === "roll" && e.data.forced === true;
  const text = (t: string) => lens.tokenize(t);
  return {
    id: r.id,
    who: r.who ?? "",
    expr: r.expr,
    total: hidden ? HIDDEN : r.total,
    band: r.band ?? null,
    reason: forced || r.reason === null ? null : text(r.reason),
    ...(forced ? { forced: true as const } : {}),
    ...(r.label === undefined ? {} : { label: text(r.label) }),
    check: r.check,
    ...(r.table === undefined ? {} : { table: r.table }),
    ...(r.entry === undefined ? {} : { entry: text(r.entry) }),
    ...(r.effect === undefined ? {} : { effect: text(r.effect) }),
    ...(r.mod === undefined || r.modReason === undefined
      ? {}
      : { mod: r.mod, modReason: text(r.modReason) }),
    ...(target === null ? {} : { target: text(str(e.data.targetName) ?? "") }),
  };
}

/**
 * The sights to store on event `e`, the last of `world.events`, as it is decided: one for each
 * viewer who perceived anything of it.
 */
export function perceive(e: EventLine, world: PerceiveWorld): StoredSights {
  const p = perceiver(world);
  const by: Record<SightViewer, Sight> = {};
  for (const viewer of viewersOf(world.config)) {
    const s = p.sight(e, viewer);
    if (s !== null) by[viewer] = s;
  }
  return { of: [...world.config.party], by };
}

/**
 * The sight `viewer` has of `e`: the stored one, or for an event that stored none, the one its
 * record gives with the safest reading (legacyPerceiver), worked out in the world as it stands.
 */
export const sightFor = (
  e: EventLine,
  viewer: SightViewer,
  party: readonly string[],
  legacy: Perceiver,
): Sight | null => {
  const stored = storedSight(e, viewer, party);
  return stored !== undefined ? stored : legacy.sight(e, viewer);
};

/**
 * A viewer's sight log: each event it perceived anything of, in the log's order, with its sight
 * (stored, or worked out for an old event by `legacy`). The only input of the player views
 * (playerView/), with the campaign's public settings.
 */
export const sightLog = (
  events: readonly EventLine[],
  viewer: SightViewer,
  party: readonly string[],
  legacy: Perceiver,
): SeenEvent[] =>
  events.flatMap((e) => {
    const sight = sightFor(e, viewer, party, legacy);
    return sight === null
      ? []
      : [{ seq: e.seq, id: e.id, ts: e.ts, minute: e.minute, sight }];
  });

/**
 * The sight log of the player view `lens` reads (its viewer's: the party's, or one character's):
 * the only input of a player view (playerView/). Old events get theirs from what they recorded
 * (legacyPerceiver), read in that view with `claims`, the knowledge of its viewers.
 */
export function sightLogOf(
  lens: Lens,
  log: {
    readonly events: readonly EventLine[];
    readonly dice: readonly DiceLine[];
    readonly claims?: readonly Claim[];
  },
): SeenEvent[] {
  let built: EventContext | undefined;
  const context = () => {
    built ??= eventContext(log.events, log.claims ?? []);
    return built;
  };
  const legacy = legacyPerceiver(lens, context, log);
  return sightLog(log.events, viewerOfLens(lens), lens.party, legacy);
}

/** Whether an event took `id` out of the running fight: a leave, or a defeat by a check or by hand. */
const tookOut = (e: EventLine, id: string) => {
  if (e.command === "fight")
    return e.data.action === "leave" && e.data.id === id;
  if (e.command === "counter")
    return e.data.defeated === true && e.data.id === id;
  const fx = e.data.effects;
  return (
    e.command === "roll" &&
    typeof fx === "object" &&
    fx !== null &&
    Array.isArray((fx as { defeated?: unknown }).defeated) &&
    (fx as { defeated: unknown[] }).defeated.includes(id)
  );
};

/**
 * Whether `viewer` saw `id` go out of the fight that began at event `started`: the last event
 * since then that took them out is one whose line it read naming them. A combatant it did not see
 * go reads, in its view of the fight, as it last saw them (docs/perception.md, "Fights").
 */
export const sawGoOut = (
  events: readonly EventLine[],
  started: number,
  viewer: SightViewer,
  party: readonly string[],
  legacy: Perceiver,
) => {
  const undone = undoneSeqs(events);
  return (id: string): boolean => {
    const last = events.findLast(
      (e) =>
        e.seq > started &&
        e.undoes === null &&
        !undone.has(e.seq) &&
        tookOut(e, id),
    );
    if (last === undefined) return true;
    const s = sightFor(last, viewer, party, legacy);
    return s !== null && s.line !== null && s.names.some((n) => n.id === id);
  };
};

/** What a player view's scene is perceived in: the campaign as it stands now, people where they stand. */
export interface PresentWorld {
  readonly config: CampaignConfig;
  /** Each where they stand now, routines included (world/routines.ts standingAt). */
  readonly entities: ReadonlyMap<string, Entity>;
  /** The view's characters' knowledge claims. */
  readonly claims: readonly Claim[];
  readonly facts: ReturnType<typeof factHistory>;
  readonly held: HeldHistory;
  readonly timing: SceneTiming;
  /** The supplies rule (rules/supplies.ts): its stock's counters, when they are the party's. */
  readonly supplies?: SuppliesRule | null;
}

/**
 * What the player view `lens` perceives of someone's conditions now, beside what its sights told
 * it (PresentHeld): for one of its own characters, the conditions they have in the party's world;
 * and the time left on each condition it has the latest news of.
 */
export function perceiveHeld(
  world: Pick<PresentWorld, "timing" | "held">,
  lens: Lens,
  e: Entity,
): PresentHeld {
  const b = believedHeld(e, lens.viewers, world.timing, world.held);
  const left = b.conditions.flatMap((c) => {
    const t = b.left.get(c);
    return t === undefined ? [] : [{ condition: c, left: t }];
  });
  return {
    ...(lens.viewers.includes(e.header.id)
      ? {
          own: shownConditions(
            e.header.id,
            e.header.conditions,
            world.timing.engine.masks,
          ),
        }
      : {}),
    ...(left.length ? { left } : {}),
  };
}

/**
 * What the player view `lens` perceives of the present (PresentSight), worked out when the view
 * is read: the places where its characters stand, with their exits, people and things; and for
 * one character's view, its sheet and what it knows. How long a condition has left is the
 * party's world's time where the view has the latest news of it, or the time learn --condition
 * told it (commands/scene.ts believedHeld).
 */
export function perceivePresent(world: PresentWorld, lens: Lens): PresentSight {
  const { config, entities } = world;
  const ref = (e: Entity, depth = 0): PresentRef => {
    const inside =
      e.header.kind === "thing" && depth < MAX_NESTING
        ? contentsOf(e.header.id, entities).filter((x) =>
            perceivedBy(lens.viewers, x, entities, config.party),
          )
        : [];
    return {
      id: e.header.id,
      kind: e.header.kind,
      ...(quantityOf(e.header) > 1 ? { stackSize: quantityOf(e.header) } : {}),
      ...(inside.length
        ? { contents: inside.map((x) => ref(x, depth + 1)) }
        : {}),
    };
  };
  // a thing the view's character carries, as its sheet shows it: worn, and its value
  const carried = (e: Entity, depth = 0): PresentRef => {
    const base = ref(e, depth);
    const value = thingValue(
      e,
      false,
      () => believedFacts(e, lens.viewers, world.facts, world.claims),
      (v) =>
        lens.viewers.some((w) =>
          knowsSecret(world.claims, w, e.header.id, VALUE_KEY, String(v)),
        ),
    );
    const inside =
      depth < MAX_NESTING
        ? contentsOf(e.header.id, entities)
            .filter((x) => perceivedBy(lens.viewers, x, entities, config.party))
            .map((x) => carried(x, depth + 1))
        : [];
    const { contents: _c, ...rest } = base;
    return {
      ...rest,
      ...(inside.length ? { contents: inside } : {}),
      ...(e.header.equipped !== undefined
        ? { equipped: e.header.equipped }
        : {}),
      ...(value === undefined ? {} : { value }),
    };
  };
  const text = (body: string) => lens.tokenize(stripGmOnly(body).trim());
  const held = (e: Entity) => perceiveHeld(world, lens, e);
  const ways = wayKnowledge(world.claims, lens.viewers);
  // a person's bonds as the view believes them, as every fact (believedFacts)
  const bondFacts = (e: Entity) =>
    Object.fromEntries(
      Object.entries(
        believedFacts(e, lens.viewers, world.facts, world.claims),
      ).flatMap(([k, v]) =>
        k.startsWith(BOND_PREFIX)
          ? [[k, typeof v === "string" ? lens.tokenize(v) : v]]
          : [],
      ),
    );
  // who speaks what, as the view believes it: the facts the languages module reads
  const tongueFacts = (e: Entity) =>
    Object.fromEntries(
      Object.entries(
        believedFacts(e, lens.viewers, world.facts, world.claims),
      ).filter(([k]) => decidesFollowing(k)),
    );
  const byId = (a: Entity, b: Entity) => (a.header.id < b.header.id ? -1 : 1);
  const [viewer] = lens.viewers;
  const me =
    lens.kind === "character" && viewer !== undefined
      ? entities.get(viewer)
      : undefined;
  const scene = (placeId: string | null): PresentScene => {
    const place = placeId === null ? undefined : entities.get(placeId);
    const here =
      placeId === null
        ? []
        : [...entities.values()]
            .sort(byId)
            .filter((e) => e.header.at === placeId);
    return {
      // a place's conditions (flooded, on fire), as a person's (#77)
      place: place
        ? { ...ref(place), text: text(place.body), ...held(place) }
        : null,
      // a hidden way only once one of the view's characters discovered it (world/ways.ts)
      exits: exitsSeen(entities, place, ways).map((x) => {
        const to = entities.get(x.to);
        return {
          ...(to ? ref(to) : { id: x.to, kind: "place" }),
          minutes: x.minutes,
          ...(x.kind ? { way: x.kind } : {}),
          ...(x.crossing ? { crossing: x.crossing } : {}),
        };
      }),
      present: here
        .filter(
          (e) =>
            (e.header.kind === "character" || e.header.kind === "npc") &&
            e.header.id !== me?.header.id,
        )
        .map((e) => {
          const bonds = bondFacts(e);
          const tongues = tongueFacts(e);
          return {
            ...ref(e),
            text: text(e.body),
            ...(Object.keys(bonds).length ? { bonds } : {}),
            ...(Object.keys(tongues).length ? { tongues } : {}),
            ...held(e),
          };
        }),
      things: here.filter((e) => e.header.kind === "thing").map((e) => ref(e)),
    };
  };
  const party = config.party.map((id) => {
    const e = entities.get(id);
    const at = e?.header.at ?? null;
    return {
      id,
      at: at !== null && lens.knows(at) ? at : null,
      ...(e === undefined
        ? {}
        : {
            counters: Object.fromEntries(
              Object.entries(believedCounters(e, world.held)).map(([k, c]) => [
                k,
                lens.hides(id, k) ? HIDDEN : c,
              ]),
            ),
            ...held(e),
          }),
    };
  });
  // the party's supplies as it believes them, where the stock is the party's (travel/supplies.ts)
  const rule = world.supplies ?? null;
  const stock = rule === null ? undefined : entities.get(rule.stock);
  const supplies =
    rule !== null && stock && partyHoldsStock(stock, entities, config.party)
      ? {
          supplies: {
            stock: stock.header.id,
            counters: Object.fromEntries(
              rule.spend.map((x) => [
                x.counter,
                lens.hides(stock.header.id, x.counter)
                  ? HIDDEN
                  : (believedCounters(stock, world.held)[x.counter] ?? 0),
              ]),
            ),
          },
        }
      : {};
  if (!me) {
    const places = [
      ...new Set(
        config.party.flatMap((id) => {
          const at = entities.get(id)?.header.at;
          return at ? [at] : [];
        }),
      ),
    ];
    return { party, scenes: places.map(scene), ...supplies };
  }
  const id = me.header.id;
  const sheetValues = playerSheetValues(me, entities, lens);
  return {
    party,
    scenes: [scene(me.header.at)],
    ...supplies,
    sheet: {
      id,
      facts: sheetValues(believedFacts(me, [id], world.facts, world.claims)),
      // a party character's counters as the party believes them: never a --gm change (views/held.ts)
      counters: sheetValues(
        config.party.includes(id)
          ? believedCounters(me, world.held)
          : me.header.counters,
      ),
      carrying: [...entities.values()]
        .filter((e) => e.header.kind === "thing" && e.header.at === id)
        .sort(byId)
        .map((e) => carried(e)),
      ...(config.party.includes(id) && me.header.profile
        ? {
            profile: Object.fromEntries(
              PROFILE_FIELDS.flatMap((k) => {
                const v = me.header.profile?.[k];
                return v === undefined ? [] : [[k, lens.tokenize(v)]];
              }),
            ),
          }
        : {}),
      ...held(me),
    },
    knowledge: visibleClaims(world.claims, { kind: "player", id })
      .map(({ claim }) => ({
        id: claim.id,
        text: claim.asserts ?? "",
        mode: claim.mode,
        distrusted: claim.state === "distrusted",
      }))
      .filter((k) => k.text !== ""),
  };
}

/**
 * The running fight as the player view `lens` perceives it now (PresentFight); null when no fight
 * runs, or none it perceives (world/perception.ts fightSeenBy): one it sees nothing of is no
 * fight to it.
 */
export function perceiveFight(
  world: {
    readonly config: CampaignConfig;
    /** Each where they stand now, routines included. */
    readonly entities: ReadonlyMap<string, Entity>;
    readonly engine: EngineState;
    readonly events: readonly EventLine[];
  },
  lens: Lens,
): PresentFight | null {
  const f = world.engine.fight;
  if (!f || !fightSeenBy(lens.viewers, f, world.entities, world.config.party))
    return null;
  const status = fightStatus(f);
  const count = seenViewCount(world.events, lens.viewers);
  const events = world.events;
  const sawOut = sawGoOut(
    events,
    f.started,
    viewerOfLens(lens),
    lens.party,
    legacyPerceiver(lens, () => eventContext(events, []), {
      events,
      dice: [],
    }),
  );
  const recorded = new Set(
    status.order.filter((c) => c.secretInit).map((c) => c.id),
  );
  const secretInit = (id: string) =>
    recorded.has(id) || secretStats(world.entities.get(id)).length > 0;
  return {
    round: count.round,
    turns: count.turns,
    current: status.current,
    order: status.order.map(({ secretInit: _s, ...seen }) => {
      // one the view did not see go reads as it last saw them: still in the fight
      const { reason: _gone, ...still } = seen;
      const c = !seen.in && !sawOut(seen.id) ? { ...still, in: true } : seen;
      // why someone outside the party left is the GM's note, unless Bardo's own defeat took them out
      const { reason: _why, ...open } = c;
      const note =
        "reason" in c && typeof c.reason === "string" && c.reason !== DEFEATED;
      return {
        ...(lens.party.includes(c.id) || !note ? c : open),
        init: c.init !== null && secretInit(c.id) ? HIDDEN : c.init,
      };
    }),
    ...(status.standing === undefined ? {} : { standing: status.standing }),
  };
}

/**
 * A player view's map as its characters' live claims see it now (review m14 round 2 P2-2): every
 * way and place `playerMap` folded from its sights, but a hidden way or a secret place only while
 * one of its characters holds a live claim to it, by the one rule scene, route and move read
 * (world/ways.ts seesExit, seesPlace), or stands in it now. A way the party saw that is public
 * today is untouched.
 */
export function mapSeen(
  map: PresentMap,
  world: {
    readonly entities: ReadonlyMap<string, Entity>;
    readonly claims: readonly Claim[];
  },
  lens: Lens,
): PresentMap {
  const k = wayKnowledge(world.claims, lens.viewers);
  const { entities } = world;
  // what the party stands in it sees, a claim or none (review m14 round 3 P2-1): the present's
  // exits from there are already the ones it sees (exitsSeen)
  const places = map.places.filter(
    (p) => p.here || seesPlace(entities, p.id, k),
  );
  const kept = new Set(places.map((p) => p.id));
  return {
    places,
    ways: map.ways.filter((w) => {
      if (!kept.has(w.from) || !kept.has(w.to)) return false;
      const today = entities
        .get(w.from)
        ?.header.exits.find((x) => x.to === w.to);
      return today === undefined || seesExit(entities, w.from, today, k);
    }),
  };
}

/**
 * The GM's map (bardo map --gm): every place and exit, the hidden ones marked, and where the party
 * stands. A player view's map is no reading of the world: playerView/map.ts playerMap folds it
 * from the view's sight log (review m14 P2-1).
 */
export function gmMap(world: {
  readonly config: CampaignConfig;
  /** Each where they stand now (standingAt). */
  readonly entities: ReadonlyMap<string, Entity>;
}): PresentMap {
  const { entities } = world;
  const isPlace = (id: string) => entities.get(id)?.header.kind === "place";
  const here = new Set(
    world.config.party.flatMap((id) => {
      const at = entities.get(id)?.header.at;
      return at && isPlace(at) ? [at] : [];
    }),
  );
  const places = [...entities.values()].filter(
    (e) => e.header.kind === "place",
  );
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return {
    places: places
      .map((e) => e.header.id)
      .sort(cmp)
      .map((id) => ({
        id,
        here: here.has(id),
        visited: here.has(id),
        ...(entities.get(id)?.header.hidden ? { hidden: true as const } : {}),
      })),
    ways: places
      .flatMap((e) =>
        e.header.exits
          .filter((x) => isPlace(x.to))
          .map((x) => ({
            from: e.header.id,
            to: x.to,
            minutes: x.minutes,
            ...(x.kind ? { way: x.kind } : {}),
            ...(x.crossing ? { crossing: x.crossing } : {}),
            ...(isHiddenWay(entities, x) ? { hidden: true as const } : {}),
          })),
      )
      .sort((a, b) => cmp(a.from, b.from) || cmp(a.to, b.to)),
  };
}
