import type { CampaignConfig } from "../campaign/config.ts";
import { quantityOf, type Scalar } from "../entity/entityFile.ts";
import {
  contentsOf,
  MAX_NESTING,
  thingValue,
  VALUE_KEY,
} from "../entity/inventory.ts";
import { profileLine } from "../entity/profile.ts";
import type { Claim } from "../knowledge/knowledge.ts";
import {
  knowsSecret,
  perceivedClaimOrder,
  visibleClaims,
} from "../knowledge/knowledge.ts";
import {
  type Attitude,
  bondsIn,
  membershipsIn,
  PARTY_KEY,
  withoutBonds,
} from "../playerView/bonds.ts";
import { PRESENT_BONDS } from "../playerView/scene.ts";
import { gmOnlyProse, stripGmOnly } from "../secrets.ts";
import type { EngineState, Timer } from "../state.ts";
import { shownTimer } from "../time/masks.ts";
import { timeLeft, timerOf } from "../time/timers.ts";
import {
  believedConditions,
  believedCounters,
  type HeldHistory,
  NO_HELD,
} from "../views/held.ts";
import {
  HIDDEN,
  type Lens,
  redactKeys,
  redactStrings,
  secretFit,
  type ViewSpec,
} from "../views/lens.ts";
import { perceivedBy } from "../world/perception.ts";
import {
  exitsSeen,
  isHiddenWay,
  KNOWS_EVERY_WAY,
  wayKnowledge,
} from "../world/ways.ts";
import type { Entity } from "../world.ts";
import { hiddenFactions } from "./faction.ts";
import { believedFacts, type factHistory } from "./set.ts";
import {
  beliefsWithoutTruth,
  type Misconception,
  misconceptionsOf,
} from "./tell.ts";

/** What a scene needs to say how long a timed condition has left. */
export interface SceneTiming {
  readonly engine: EngineState;
  readonly minutesPerDay: number;
}

/** A person's conditions, and how long each timed one has left; nothing when they have none. */
export interface Held {
  readonly conditions?: readonly string[];
  readonly timeLeft?: readonly {
    readonly condition: string;
    readonly left: string;
  }[];
  /**
   * The GM view's alone: each condition a --gm change left otherwise in the party's world, as
   * the party's views have it: held or not, and the time it has left there (absent: until it is
   * removed). It shows the GM what `bardo condition` would have to say to show the party the truth.
   */
  readonly partySees?: readonly {
    readonly condition: string;
    readonly held: boolean;
    readonly left?: string;
  }[];
}

/**
 * The end learn --condition told `learners` of a condition (state.ts Told): the soonest of those
 * that are the view's latest news of it (ConditionBelief.told). Their belief ends then, so the
 * view shows the time it has left, as one they saw does.
 */
const toldTimer = (
  engine: EngineState,
  holder: string,
  condition: string,
  learners: readonly string[],
): Timer | null => {
  const told = (engine.told ?? []).filter(
    (t) =>
      t.holder === holder &&
      t.condition === condition &&
      t.learners.some((l) => learners.includes(l)),
  );
  const rounds = told.flatMap((t) => (t.round === undefined ? [] : [t.round]));
  if (rounds.length) return { holder, condition, round: Math.min(...rounds) };
  const minutes = told.flatMap((t) =>
    t.minute === undefined ? [] : [t.minute],
  );
  return minutes.length
    ? { holder, condition, minute: Math.min(...minutes) }
    : null;
};

/**
 * The conditions `viewers` believe `e` has (believedConditions), each with the time it has left in
 * their scene: the time learn --condition told one of them while that is their latest news of it,
 * else the party's world's (time/masks.ts) where they saw the latest change.
 */
export const believedHeld = (
  e: Entity,
  viewers: readonly string[],
  timing: SceneTiming | undefined,
  history: HeldHistory,
): {
  readonly conditions: readonly string[];
  readonly left: Map<string, string>;
} => {
  const belief = believedConditions(e, viewers, history, timing?.engine.masks);
  const left = new Map<string, string>();
  if (timing)
    for (const c of belief.conditions) {
      const learners = belief.told.get(c) ?? [];
      if (!learners.length && !belief.current.has(c)) continue;
      const t = timeLeft(
        learners.length
          ? toldTimer(timing.engine, e.header.id, c, learners)
          : shownTimer(timing.engine, e.header.conditions, e.header.id, c),
        timing.engine.clock,
        timing.engine.fight,
        timing.minutesPerDay,
      );
      if (t !== null) left.set(c, t);
    }
  return { conditions: belief.conditions, left };
};

/**
 * Someone's conditions as the view may see them: the GM's are the file's, with the time left on
 * the truth's clock, and beside them each condition a --gm change or a told time leaves otherwise
 * in the party's scene, as that scene has it (`partySees`, from believedHeld for the party, so the
 * same told-time rule as the party's scene: review m10-fixes-5 P3-1); a player view's are those it
 * believes they have (believedHeld).
 */
const heldOf = (
  e: Entity,
  lens: Lens,
  timing: SceneTiming | undefined,
  history: HeldHistory,
  party: readonly string[],
): Held => {
  if (lens.view !== "gm") {
    const b = believedHeld(e, lens.viewers, timing, history);
    if (!b.conditions.length) return {};
    const left = b.conditions.flatMap((c) => {
      const t = b.left.get(c);
      return t === undefined ? [] : [{ condition: c, left: t }];
    });
    return {
      conditions: b.conditions,
      ...(left.length ? { timeLeft: left } : {}),
    };
  }
  const conditions = e.header.conditions;
  const truthLeft = (c: string) =>
    timing
      ? timeLeft(
          timerOf(timing.engine.timers, e.header.id, c),
          timing.engine.clock,
          timing.engine.fight,
          timing.minutesPerDay,
        )
      : null;
  const partySees = timing
    ? (() => {
        const seen = believedHeld(e, party, timing, history);
        const marked = new Set([
          ...(timing.engine.masks ?? [])
            .filter((m) => m.holder === e.header.id)
            .map((m) => m.condition),
          ...(timing.engine.told ?? [])
            .filter(
              (t) =>
                t.holder === e.header.id &&
                t.learners.some((l) => party.includes(l)),
            )
            .map((t) => t.condition),
        ]);
        return [...marked].sort().flatMap((c) => {
          const held = seen.conditions.includes(c);
          const left = seen.left.get(c);
          return held === conditions.includes(c) &&
            (left ?? null) === (held ? truthLeft(c) : null)
            ? []
            : [{ condition: c, held, ...(left === undefined ? {} : { left }) }];
        });
      })()
    : [];
  const sees = partySees.length ? { partySees } : {};
  if (!conditions.length) return sees;
  const left = conditions.flatMap((c) => {
    const t = truthLeft(c);
    return t === null ? [] : [{ condition: c, left: t }];
  });
  return { conditions, ...(left.length ? { timeLeft: left } : {}), ...sees };
};

/** A faction someone is a member of, as a scene shows it. */
export interface SceneMembership {
  readonly faction: string;
  readonly factionName: string;
  readonly rank: string | null;
}

/** One bond as a scene shows it, its toward named as the view knows it. */
export interface SceneBond {
  readonly toward: string;
  readonly towardName: string;
  readonly attitude: Attitude | null;
  readonly note?: string;
}

export interface SceneRef {
  readonly id?: string;
  readonly name: string;
  readonly kind: string;
  /** A stack of things: how many (absent for one). */
  readonly stackSize?: number;
  /** Of a thing: what lies in it that the view perceives. */
  readonly contents?: readonly SceneRef[];
  /** Of a thing on a sheet: worn or held ready, in this slot (true: none). */
  readonly equipped?: string | true;
  /** Of a thing on a sheet: its value, in the base currency's smallest coin, as the view knows it. */
  readonly value?: number;
  /** Of a thing on a sheet: its conditions, as the view believes them. */
  readonly conditions?: readonly string[];
}

export interface PlaceScene {
  readonly place:
    | (SceneRef &
        Held & {
          readonly text: string;
          readonly gmText?: string;
          readonly secret?: Record<string, Scalar>;
        })
    | null;
  readonly exits: readonly (SceneRef & {
    readonly minutes: number | null;
    readonly waykind?: string;
    readonly waycrossing?: string;
    /** The GM view's: a hidden way (world/ways.ts). */
    readonly hidden?: true;
  })[];
  readonly present: readonly (SceneRef &
    Held & {
      readonly secret?: Record<string, Scalar>;
      readonly text?: string;
      readonly gmText?: string;
      /** The GM view's: their profile, as one capped line. */
      readonly profile?: string;
      /** Their bonds, toward the party first, capped (PRESENT_BONDS). */
      readonly bonds?: readonly SceneBond[];
    })[];
  readonly things: readonly (SceneRef & { readonly holder?: string })[];
}

export interface SceneView {
  readonly view: ViewSpec["kind"];
  readonly viewer: string | null;
  readonly scenes: readonly PlaceScene[];
  readonly party: readonly {
    readonly id: string;
    readonly name: string;
    readonly at: string | null;
  }[];
  readonly sheet?: Held & {
    readonly id: string;
    readonly name: string;
    readonly facts: Record<string, Scalar>;
    readonly counters: Record<string, Scalar>;
    readonly carrying: readonly SceneRef[];
    readonly bonds?: readonly SceneBond[];
    readonly memberOf?: readonly SceneMembership[];
    /** Of a character's sheet: what the factions the view knows think of them and the party. */
    readonly reputation?: readonly {
      readonly faction: string;
      readonly factionName: string;
      readonly bonds: readonly SceneBond[];
    }[];
    /** The GM view's: their profile. */
    readonly profile?: Readonly<Record<string, string>>;
    /** A party character's own, in a player view: their profile's text, field by field. */
    readonly profileNotes?: readonly string[];
  };
  readonly knowledge?: readonly {
    readonly id: string;
    readonly text: string;
    readonly mode: string;
    readonly distrusted: boolean;
  }[];
  /** The GM view's alone: the claims they hold that the truth says otherwise. */
  readonly misconceptions?: readonly Misconception[];
  /** The GM view's alone: the beliefs about a fact the entity does not have. */
  readonly withoutTruth?: readonly {
    readonly claim: string;
    readonly text: string;
    readonly fact: string;
  }[];
}

/** How long the one line of a present person's profile is, in scene --gm and brief --gm. */
export const PRESENT_PROFILE = 160;
const strip = (text: string) => stripGmOnly(text).trim();
const gmPart = (body: string) => {
  const gm = gmOnlyProse(body);
  return gm ? { gmText: gm } : {};
};
const values = (lens: Lens, o: Readonly<Record<string, Scalar>>) =>
  redactKeys(
    lens,
    Object.fromEntries(
      Object.entries(o).map(([k, v]) => [k, lens.redactValue(v)]),
    ),
  );
/** The GM view's bonds of `e`: the truth, toward the party first, `max` of them. */
const gmBonds = (
  e: Entity,
  lens: Lens,
  party: readonly string[],
  hide: ReadonlySet<string>,
  max = Number.POSITIVE_INFINITY,
): { bonds?: SceneBond[]; memberOf?: SceneMembership[] } => {
  const memberOf = membershipsIn(e.header.facts, hide).map((m) => ({
    faction: m.faction,
    factionName: lens.display(m.faction).name,
    rank: m.rank,
  }));
  const bonds = bondsIn(e.header.facts, party, hide)
    .slice(0, max)
    .map((b) => ({
      toward: b.toward,
      towardName:
        b.toward === PARTY_KEY ? "the party" : lens.display(b.toward).name,
      attitude: b.attitude,
      ...(b.note === undefined ? {} : { note: b.note }),
    }));
  return {
    ...(bonds.length ? { bonds } : {}),
    ...(memberOf.length && max === Number.POSITIVE_INFINITY
      ? { memberOf }
      : {}),
  };
};
const byId = (a: Entity, b: Entity) => (a.header.id < b.header.id ? -1 : 1);

const refOf =
  (lens: Lens) =>
  (e: Entity): SceneRef => ({
    ...(lens.knows(e.header.id)
      ? { id: e.header.id, name: e.header.name, kind: e.header.kind }
      : {
          name: e.header.shownAs ?? e.header.name,
          kind: e.header.kind,
        }),
    ...(quantityOf(e.header) > 1 ? { stackSize: quantityOf(e.header) } : {}),
  });

/** What lies in a thing that the view perceives (all of it, for the GM's), each with what lies in it. */
const insideOf = (
  e: Entity,
  entities: ReadonlyMap<string, Entity>,
  lens: Lens,
  party: readonly string[],
): Entity[] =>
  e.header.kind !== "thing"
    ? []
    : contentsOf(e.header.id, entities).filter(
        (x) =>
          lens.view === "gm" || perceivedBy(lens.viewers, x, entities, party),
      );

const thingRefOf =
  (
    lens: Lens,
    entities: ReadonlyMap<string, Entity>,
    party: readonly string[],
  ) =>
  (e: Entity, depth = 0): SceneRef => {
    const inside =
      depth < MAX_NESTING ? insideOf(e, entities, lens, party) : [];
    return {
      ...refOf(lens)(e),
      ...(inside.length
        ? {
            contents: inside.map((x) =>
              thingRefOf(lens, entities, party)(x, depth + 1),
            ),
          }
        : {}),
    };
  };

function placeScene(
  placeId: string | null,
  entities: ReadonlyMap<string, Entity>,
  lens: Lens,
  viewer: string | null,
  history: HeldHistory,
  party: readonly string[],
  timing?: SceneTiming,
  hide: ReadonlySet<string> = new Set(),
  claims: readonly Claim[] = [],
): PlaceScene {
  const ref = refOf(lens);
  const gm = lens.kind === "gm";
  const secretOf = (e: Entity) =>
    gm && Object.keys(e.header.secret).length
      ? { secret: e.header.secret }
      : {};
  const place = placeId === null ? undefined : entities.get(placeId);
  const here =
    placeId === null
      ? []
      : [...entities.values()]
          .sort(byId)
          .filter((e) => e.header.at === placeId);
  return {
    place: place
      ? {
          ...ref(place),
          text: strip(place.body),
          ...(gm ? gmPart(place.body) : {}),
          ...secretOf(place),
          // a place's conditions (flooded, on fire), as a person's: the guide says the scene shows
          // each with its time left (#77)
          ...heldOf(place, lens, timing, history, party),
        }
      : null,
    // the GM's: every exit, a hidden way marked (world/ways.ts)
    exits: exitsSeen(
      entities,
      place,
      gm ? KNOWS_EVERY_WAY : wayKnowledge(claims, lens.viewers),
    ).map((x) => {
      const to = entities.get(x.to);
      return {
        ...(to ? ref(to) : { ...lens.display(x.to), kind: "place" }),
        minutes: x.minutes,
        ...(x.kind ? { waykind: x.kind } : {}),
        ...(x.crossing ? { waycrossing: x.crossing } : {}),
        ...(gm && isHiddenWay(entities, x) ? { hidden: true as const } : {}),
      };
    }),
    present: here
      .filter(
        (e) =>
          (e.header.kind === "character" || e.header.kind === "npc") &&
          e.header.id !== viewer,
      )
      .map((e) => ({
        ...ref(e),
        text: strip(e.body),
        ...(gm ? gmPart(e.body) : {}),
        ...secretOf(e),
        ...(gm ? gmBonds(e, lens, party, hide, PRESENT_BONDS) : {}),
        ...(gm && e.header.profile && profileLine(e.header.profile)
          ? { profile: profileLine(e.header.profile, PRESENT_PROFILE) }
          : {}),
        ...heldOf(e, lens, timing, history, party),
      })),
    things: here
      .filter((e) => e.header.kind === "thing")
      .map((e) => thingRefOf(lens, entities, party)(e)),
  };
}

/**
 * A sheet's facts or counters as a player view reads them: none of the character's own secret
 * keys, a value too short to hide anywhere it stands hidden, the rest redacted.
 */
export const playerSheetValues = (
  me: Entity,
  entities: ReadonlyMap<string, Entity>,
  lens: Lens,
) => {
  const norm = (v: Scalar) => String(v).trim().normalize("NFC").toLowerCase();
  const short = new Set(
    [...entities.values()]
      .flatMap((e) => Object.values(e.header.secret))
      .filter((v) => secretFit(v) === "short")
      .map(norm),
  );
  return (o: Readonly<Record<string, Scalar>>) =>
    redactKeys(
      lens,
      Object.fromEntries(
        Object.entries(o)
          .filter(([k]) => !Object.hasOwn(me.header.secret, k))
          .map(([k, v]) => [
            k,
            typeof v !== "boolean" && short.has(norm(v))
              ? HIDDEN
              : lens.redactValue(v),
          ]),
      ),
    );
};

/**
 * Claims in the order a view lists them: a player view's by when, then by their words, then by
 * what they are about. Never by the claim's id or file order: an id is hashed from its event's
 * number, which a hidden event shifts, so ties broken by it would tell that event.
 */
export const playerClaimOrder = <C extends { readonly claim: Claim }>(
  list: readonly C[],
  player: boolean,
): readonly C[] =>
  player
    ? [...list].sort((a, b) => perceivedClaimOrder(a.claim, b.claim))
    : list;

/** The scene through `lens` (views/viewLens.ts builds it, and refuses a view first). */
export function sceneView(
  world: {
    readonly config: CampaignConfig;
    readonly entities: ReadonlyMap<string, Entity>;
    readonly claims: readonly Claim[];
    /** The facts `bardo set` changed, for the belief rule (factHistory); none when absent. */
    readonly facts?: ReturnType<typeof factHistory>;
    /** The clock and the fight, for the time left on timed conditions; none shown when absent. */
    readonly timing?: SceneTiming;
    /** The counters and conditions the log changed, for the belief rule (heldHistory); none when absent. */
    readonly held?: HeldHistory;
  },
  lens: Lens,
): SceneView {
  const { config, entities, claims } = world;
  const history = world.held ?? NO_HELD;
  const [viewer] = lens.viewers;
  const me =
    lens.kind === "character" && viewer !== undefined
      ? entities.get(viewer)
      : undefined;
  const ref = refOf(lens);
  const party = config.party.map((id) => {
    const e = entities.get(id);
    const at = e?.header.at ?? null;
    return {
      id,
      name: e ? ref(e).name : id,
      at: at !== null && lens.knows(at) ? at : null,
    };
  });
  if (!me) {
    const places = [
      ...new Set(
        config.party.flatMap((id) => {
          const at = entities.get(id)?.header.at;
          return at ? [at] : [];
        }),
      ),
    ];
    return redactStrings(lens, {
      view: lens.view,
      viewer: null,
      party,
      scenes: places.map((p) =>
        placeScene(
          p,
          entities,
          lens,
          null,
          history,
          config.party,
          world.timing,
          hiddenFactions(config, entities),
          claims,
        ),
      ),
    });
  }
  const id = me.header.id;
  const sheetValues = (o: Readonly<Record<string, Scalar>>) =>
    lens.view === "gm"
      ? values(lens, o)
      : playerSheetValues(me, entities, lens)(o);
  // what the character carries: worn, its value and its conditions as the view knows them
  const carried = (e: Entity, depth = 0): SceneRef => {
    const inside =
      depth < MAX_NESTING ? insideOf(e, entities, lens, config.party) : [];
    const value = thingValue(
      e,
      lens.view === "gm",
      () => believedFacts(e, lens.viewers, world.facts ?? new Map(), claims),
      (v) =>
        lens.viewers.some((w) =>
          knowsSecret(claims, w, e.header.id, VALUE_KEY, String(v)),
        ),
    );
    const { conditions } = heldOf(e, lens, world.timing, history, config.party);
    return {
      ...ref(e),
      ...(inside.length
        ? { contents: inside.map((x) => carried(x, depth + 1)) }
        : {}),
      ...(e.header.equipped !== undefined
        ? { equipped: e.header.equipped }
        : {}),
      ...(value === undefined ? {} : { value }),
      ...(conditions?.length ? { conditions } : {}),
    };
  };
  const carrying = [...entities.values()]
    .filter((e) => e.header.kind === "thing" && e.header.at === id)
    .sort(byId)
    .map((e) => carried(e));
  const believed = believedFacts(me, [id], world.facts ?? new Map(), claims);
  // The GM view's sheet is the truth; where the character believes otherwise, it says so
  // (review m7 P3-2). null: they do not know the fact at all.
  const belief =
    lens.view === "gm"
      ? Object.fromEntries(
          [
            ...new Set([
              ...Object.keys(me.header.facts),
              ...Object.keys(believed),
            ]),
          ]
            .filter((k) => believed[k] !== me.header.facts[k])
            .sort()
            .map((k) => [k, believed[k] ?? null]),
        )
      : {};
  return redactStrings(lens, {
    view: lens.view,
    viewer: id,
    party,
    scenes: [
      placeScene(
        me.header.at,
        entities,
        lens,
        id,
        history,
        config.party,
        world.timing,
        hiddenFactions(config, entities),
        claims,
      ),
    ],
    sheet: {
      id,
      name: me.header.name,
      facts: withoutBonds(
        sheetValues(lens.view === "gm" ? me.header.facts : believed),
      ),
      ...(lens.view === "gm"
        ? gmBonds(me, lens, config.party, hiddenFactions(config, entities))
        : {}),
      // A party character's counters as the party believes them: never a --gm change (views/held.ts).
      counters: sheetValues(
        lens.view !== "gm" && config.party.includes(id)
          ? believedCounters(me, history)
          : me.header.counters,
      ),
      carrying,
      ...(me.header.profile && lens.view === "gm"
        ? { profile: { ...me.header.profile } }
        : {}),
      ...(Object.keys(belief).length ? { sheetBelief: belief } : {}),
      ...heldOf(me, lens, world.timing, history, config.party),
    },
    // a player view lists what one event taught by its words, never by claim id: an id is a
    // hash that GM-only ids feed (a fired consequence's), so its order would tell them apart
    knowledge: playerClaimOrder(
      visibleClaims(claims, { kind: "player", id }),
      lens.view !== "gm",
    )
      .map(({ claim }) => ({
        id: claim.id,
        text: claim.asserts ?? "",
        mode: claim.mode,
        distrusted: claim.state === "distrusted",
      }))
      .filter((k) => k.text !== ""),
    ...(lens.view === "gm"
      ? {
          misconceptions: misconceptionsOf(
            id,
            claims,
            entities,
            world.facts ?? new Map(),
          ),
          withoutTruth: beliefsWithoutTruth(id, claims, entities),
        }
      : {}),
  });
}
