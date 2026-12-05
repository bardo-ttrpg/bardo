import { isRecord, isStringArray } from "../guards.ts";

/**
 * What one viewer perceived of one event, in that viewer's terms (docs/perception.md, ADR 0007).
 * Only sight/perceive.ts makes one. It holds ids, never a hidden name: every entity Bardo names
 * in its line is a name token (nameToken), which a view resolves as it knows that entity when it
 * is read. It never holds the GM's free text, a GM-only value, or a field of the event the viewer
 * did not perceive.
 */
export interface Sight {
  /** The label the viewer's line reads under: the event's command, or a stand-in's (`time`, `move`, `fight`). */
  readonly command: string;
  /**
   * The line, with name tokens. Null when the viewer saw no line of it, but something of it still
   * reaches its views: the GM's open dice (a roll by no one), or an old event that parts rolls.
   */
  readonly line: string | null;
  /** What the line makes known to the viewer, with the kind each was when it was written. */
  readonly names: readonly SightName[];
  /** The places a viewer went to in it (a move or journey they went on). */
  readonly visits?: readonly string[];
  /** The rolls its line shows, by id. */
  readonly rolls: readonly string[];
  /** Of an undo: the event it undid, which the viewer saw. */
  readonly undoes?: number;
  /**
   * Each roll of the event the viewer weighs for re-rolls, in the order they were rolled, and
   * what it keys it on (a key template: rollKey).
   */
  readonly keys?: readonly SightKey[];
  /** The counters and conditions it changed that the viewer perceived, as the viewer read them. */
  readonly held?: readonly SightHeld[];
  /** Bookkeeping, not something happening in the story (a roll, an undo): it parts no rolls. */
  readonly bookkeeping?: true;
  /** A change by hand: one that puts back what a check did parts no rolls. */
  readonly handChange?: true;
  /** An old event that shows nothing but parts rolls in every view, as it did then. */
  readonly parts?: true;
  /**
   * The quest or thread its line shows moving (a quest's add, steps, clues and deadline; a
   * thread's add, close and reopen, a found clue that moved it): where a stall count starts.
   */
  readonly touches?: { readonly kind: "quest" | "thread"; readonly id: string };
  /** The viewer's own rolls in it, as its views list them (history --rolls, the draft). */
  readonly dice?: readonly SightDie[];
  /**
   * What it told the viewer of conditions, in the party's world: each change its viewers
   * witnessed, what they met on arrival, and what learn --condition told them (views/held.ts
   * heldHistory, the same rule). A view's belief of conditions is the fold of these.
   */
  readonly conditions?: readonly SightCondition[];
  /**
   * What it told the viewer of open facts (commands/set.ts beliefOf, the same rule): each open
   * change of `bardo set` its viewers witnessed, and each value learn --secret told one of them
   * (`claim`: the claim it is held by).
   */
  readonly facts?: readonly SightFact[];
  /** The names it taught the viewer's characters: each claim, the entity and the stamp of the name. */
  readonly learned?: readonly {
    readonly id: string;
    readonly claim: string;
    readonly stamp: string;
  }[];
  /**
   * The hidden ways and secret places it taught the viewer's characters (discover, tell): each
   * claim, and what it is about (`link`: the exit `<from>.<to>`; `place`: the place's id).
   */
  readonly discovered?: readonly {
    readonly kind: "link" | "place";
    readonly id: string;
    readonly claim: string;
  }[];
  /**
   * The ways the viewer saw in it (playerView/map.ts folds them into its map): at each place one of
   * its characters stood on a move or journey they went on, every exit it saw there (`whole`); an
   * exit's change it saw where the exit leaves from; a hidden way it was taught (discover, tell).
   */
  readonly ways?: readonly SightWays[];
  /** The claims of the viewer's characters it forgot (learn --forget). */
  readonly forgets?: readonly string[];
  /** Of a fight's start, turn, join, leave or end: the view's count of that fight as its line was written. */
  readonly fight?: { readonly round: number; readonly turns: number };
  /** The scheduled consequences that fired in front of the viewer, as its line shows them, by id. */
  readonly fired?: readonly string[];
  /** The viewer's own characters its line shows acting (EventSpec.actors): what the spotlight counts. */
  readonly actors?: readonly string[];
}

/** One exit as a viewer saw it: where it leads, its time, its kind and crossing; `gone` once removed. */
export interface SightExit {
  readonly to: string;
  readonly minutes: number | null;
  readonly waykind?: string;
  readonly waycrossing?: string;
  readonly gone?: true;
}

/** The exits a viewer saw from one place: all it saw there (`whole`, it stood there), or some. */
export interface SightWays {
  readonly at: string;
  readonly exits: readonly SightExit[];
  readonly whole?: true;
  /** Passed in the middle of a journey: its exits seen, but no place they went to (not visited). */
  readonly through?: true;
}

/** One piece of news of an open fact: what a change it saw wrote, or the value it was told. */
export interface SightFact {
  readonly holder: string;
  readonly key: string;
  readonly after: string | number | boolean | null;
  /** Told by learn --secret: the claim that holds it, news only while it is not forgotten. */
  readonly claim?: string;
}

/** One piece of news of a condition: a change, or what was seen or told of it then. */
export interface SightCondition {
  readonly holder: string;
  readonly key: string;
  readonly before: boolean;
  readonly after: boolean;
  /** Of the viewer's characters, those who had this news. */
  readonly by: readonly string[];
  /** Seen or told, not changed (a meeting, learn --condition): whether the holder has it, not how long it lasts. */
  readonly observed?: true;
  /** Told by learn --condition (`by` are its learners). */
  readonly told?: true;
  /** The end of a time learn --condition told: news only while that told time is the latest. */
  readonly toldEnd?: true;
}

export interface SightKey {
  readonly id: string;
  readonly key: string;
  /** Keyed without the roll's reason, which the view does not read (a forced roll, one about no party character). */
  readonly blind?: true;
}

export interface SightHeld {
  readonly kind: "counter" | "condition" | "fight";
  readonly holder: string;
  readonly key: string;
  readonly before: number | boolean | null;
  readonly after: number | boolean | null;
}

/** One of the viewer's own rolls. Its texts are campaign text, redacted when read. */
export interface SightDie {
  readonly id: string;
  readonly who: string;
  readonly expr: string;
  readonly total: number | "[hidden]";
  readonly band: string | null;
  /** Null for none, and for a forced roll's, which is the GM's. */
  readonly reason: string | null;
  readonly forced?: true;
  readonly label?: string;
  readonly check: string | null;
  readonly table?: string;
  readonly entry?: string;
  readonly effect?: string;
  readonly mod?: number;
  readonly modReason?: string;
  /** Whom it is about, as its line names them, when the viewer perceived them. */
  readonly target?: string;
}

const KEY_OPEN = "\uE002";
const KEY_CLOSE = "\uE003";
/** A key part read as a reason is (reasonKey) once redacted for the view. */
export const reasonPart = (text: string) => `${KEY_OPEN}R${text}${KEY_CLOSE}`;
/** A key part read once redacted for the view. */
export const namePart = (text: string) => `${KEY_OPEN}N${text}${KEY_CLOSE}`;
const PART = /\uE002([RN])([^\uE002\uE003]*)\uE003/g;

/** A roll's key as the view reads it: each part redacted as it knows the names in it. */
export const readKey = (
  key: string,
  redact: (text: string) => string,
  reasonKey: (text: string) => string,
) =>
  key.replace(PART, (_, kind: string, text: string) =>
    kind === "R" ? reasonKey(redact(text)) : redact(text),
  );

export interface SightName {
  readonly id: string;
  /** The entity's kind as the event was written (`npc`, `place`…), or null for one that was gone. */
  readonly kind: string | null;
}

/** Who a sight is for: the party, or one party character by id. */
export type SightViewer = string;
/** The party's viewer key. No entity id can take it (ids are lowercase slugs). */
export const PARTY_VIEWER = ":party";

/**
 * An event's sights as stored on its line: the party as it was when the event was written (`of`),
 * and the sight of each viewer who perceived anything of it (`by`). A viewer missing from `by`
 * perceived nothing; a character not in `of`, or a party view of another party, reads the event
 * as an old one (sightLog.ts legacy).
 */
export interface StoredSights {
  readonly of: readonly string[];
  readonly by: Readonly<Record<SightViewer, Sight>>;
}

const OPEN = "";
const CLOSE = "";
const TOKEN = /\uE000([a-z0-9][a-z0-9-]{0,99})(?:~([0-9a-f]{16})(w)?)?\uE001/g;

/**
 * The token a sight's line names an entity by. One that stands for a name written in text
 * (Lens.tokenize) carries the stamp of that name (knowledge nameStamp), so it reads as that
 * entity did then, even when a later entity takes its id. `w` marks a name written as an
 * ordinary word, in lower case (issue #66).
 */
export const nameToken = (id: string, stamp?: string, asWord = false) =>
  `${OPEN}${id}${stamp === undefined ? "" : `~${stamp}${asWord ? "w" : ""}`}${CLOSE}`;

/** `line` with the word marks taken out: a name's case never tells two lines apart (re-roll keys). */
export const unmarked = (line: string) =>
  line.replace(/(~[0-9a-f]{16})w\uE001/g, "$1\uE001");

/** How a view reads name tokens: an entity by id, and a name written in text by its stamp. */
export interface TokenNamer {
  readonly display: (id: string) => { readonly name: string };
  readonly textName: (id: string, stamp: string, asWord?: boolean) => string;
}

/** A line with every name token read as `namer` names it now. */
export const resolveNames = (line: string, namer: TokenNamer) =>
  line.replace(
    TOKEN,
    (_, id: string, stamp: string | undefined, w: string | undefined) =>
      stamp === undefined
        ? namer.display(id).name
        : namer.textName(id, stamp, w !== undefined),
  );

/** The entities a line's name tokens stand for. */
export const tokenIds = (line: string): ReadonlySet<string> =>
  new Set([...line.matchAll(TOKEN)].map((m) => m[1] ?? ""));

/** `text` with `f` applied to each stretch of it outside its name tokens. */
export const outsideTokens = (text: string, f: (part: string) => string) =>
  text
    .split(/(\uE000[a-z0-9][a-z0-9-]{0,99}(?:~[0-9a-f]{16}w?)?\uE001)/)
    .map((part, i) => (i % 2 === 1 ? part : f(part)))
    .join("");

const isName = (x: unknown): x is SightName =>
  isRecord(x) &&
  typeof x.id === "string" &&
  (x.kind === null || typeof x.kind === "string");

const isStr = (x: unknown): x is string => typeof x === "string";
const isNum = (x: unknown): x is number =>
  typeof x === "number" && Number.isFinite(x);
const isCount = (x: unknown): x is number =>
  Number.isSafeInteger(x) && (x as number) >= 0;
const isStrOrNull = (x: unknown) => x === null || isStr(x);
/** An optional field: absent, or what `guard` takes. */
const opt = (x: unknown, guard: (v: unknown) => boolean) =>
  x === undefined || guard(x);
/** An optional mark: absent, or true. */
const mark = (x: unknown) => x === undefined || x === true;
const list = (x: unknown, guard: (v: unknown) => boolean) =>
  x === undefined || (Array.isArray(x) && x.every(guard));

const isKey = (x: unknown) =>
  isRecord(x) && isStr(x.id) && isStr(x.key) && mark(x.blind);

const HELD_KINDS = ["counter", "condition", "fight"];
const isHeldValue = (x: unknown) =>
  x === null || typeof x === "boolean" || isNum(x);
const isHeld = (x: unknown) =>
  isRecord(x) &&
  HELD_KINDS.includes(x.kind as string) &&
  isStr(x.holder) &&
  isStr(x.key) &&
  isHeldValue(x.before) &&
  isHeldValue(x.after);

const isDie = (x: unknown) =>
  isRecord(x) &&
  isStr(x.id) &&
  isStr(x.who) &&
  isStr(x.expr) &&
  (isNum(x.total) || x.total === "[hidden]") &&
  isStrOrNull(x.band) &&
  isStrOrNull(x.reason) &&
  mark(x.forced) &&
  opt(x.label, isStr) &&
  isStrOrNull(x.check) &&
  opt(x.table, isStr) &&
  opt(x.entry, isStr) &&
  opt(x.effect, isStr) &&
  opt(x.mod, isNum) &&
  opt(x.modReason, isStr) &&
  opt(x.target, isStr);

const isCondition = (x: unknown) =>
  isRecord(x) &&
  isStr(x.holder) &&
  isStr(x.key) &&
  typeof x.before === "boolean" &&
  typeof x.after === "boolean" &&
  isStringArray(x.by) &&
  mark(x.observed) &&
  mark(x.told) &&
  mark(x.toldEnd);

const isFact = (x: unknown) =>
  isRecord(x) &&
  isStr(x.holder) &&
  isStr(x.key) &&
  (x.after === null ||
    isStr(x.after) ||
    isNum(x.after) ||
    typeof x.after === "boolean") &&
  opt(x.claim, isStr);

const isLearned = (x: unknown) =>
  isRecord(x) && isStr(x.id) && isStr(x.claim) && isStr(x.stamp);

const isDiscovered = (x: unknown) =>
  isRecord(x) &&
  (x.kind === "link" || x.kind === "place") &&
  isStr(x.id) &&
  isStr(x.claim);

const isSightExit = (x: unknown) =>
  isRecord(x) &&
  isStr(x.to) &&
  (x.minutes === null || isCount(x.minutes)) &&
  opt(x.waykind, isStr) &&
  opt(x.waycrossing, isStr) &&
  mark(x.gone);

const isWays = (x: unknown) =>
  isRecord(x) &&
  isStr(x.at) &&
  Array.isArray(x.exits) &&
  x.exits.every(isSightExit) &&
  mark(x.whole) &&
  mark(x.through);

const isTouch = (x: unknown) =>
  isRecord(x) && (x.kind === "quest" || x.kind === "thread") && isStr(x.id);

const isFightCount = (x: unknown) =>
  isRecord(x) && isCount(x.round) && isCount(x.turns);

/**
 * Whether `x` is a sound sight, every field of it: a damaged one makes its event line a damaged
 * line (log/events.ts parseEventLine), which check reports, rather than a view that breaks on it.
 */
export function isSight(x: unknown): x is Sight {
  return (
    isRecord(x) &&
    isStr(x.command) &&
    isStrOrNull(x.line) &&
    Array.isArray(x.names) &&
    x.names.every(isName) &&
    list(x.visits, isStr) &&
    isStringArray(x.rolls) &&
    opt(x.undoes, (u) => Number.isSafeInteger(u) && (u as number) > 0) &&
    list(x.keys, isKey) &&
    list(x.held, isHeld) &&
    mark(x.bookkeeping) &&
    mark(x.handChange) &&
    mark(x.parts) &&
    opt(x.touches, isTouch) &&
    list(x.dice, isDie) &&
    list(x.conditions, isCondition) &&
    list(x.facts, isFact) &&
    list(x.learned, isLearned) &&
    list(x.discovered, isDiscovered) &&
    list(x.ways, isWays) &&
    list(x.forgets, isStr) &&
    opt(x.fight, isFightCount) &&
    list(x.fired, isStr) &&
    list(x.actors, isStr)
  );
}

export function isStoredSights(x: unknown): x is StoredSights {
  return (
    isRecord(x) &&
    isStringArray(x.of) &&
    isRecord(x.by) &&
    Object.values(x.by).every(isSight)
  );
}

const sameParty = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id) => b.includes(id));

/**
 * The sight `viewer` has of `e` as stored with it; undefined when the event stored none for this
 * viewer in a campaign whose party is `party` (an event older than sights, a character who joined
 * the party later, a party view of another party): it is then read as an old event
 * (perceive.ts legacyPerceiver).
 */
export function storedSight(
  e: { readonly sights?: StoredSights },
  viewer: SightViewer,
  party: readonly string[],
): Sight | null | undefined {
  const stored = e.sights;
  if (stored === undefined) return undefined;
  const applies =
    viewer === PARTY_VIEWER
      ? sameParty(stored.of, party)
      : stored.of.includes(viewer);
  if (!applies) return undefined;
  return stored.by[viewer] ?? null;
}

/** One event of a viewer's sight log: its number, id and time, and what the viewer perceived of it. */
export interface SeenEvent {
  readonly seq: number;
  readonly id: string;
  readonly ts: string;
  /** The clock's minute it happened at: everyone lives through the one clock. */
  readonly minute: number;
  readonly sight: Sight;
}

/**
 * What one viewer perceives of the present (docs/perception.md, "Presence"): where its
 * characters stand, and at each such place the place, its exits, the people and the things there
 * (routines included), each as the viewer perceives them; for one character's view, its sheet
 * too. Only perceive.ts makes one, when a view is read: the present is no event, so it is never
 * stored. Entities are ids, and texts hold name tokens, resolved as the view names them.
 */
export interface PresentSight {
  readonly party: readonly (PresentHeld & {
    readonly id: string;
    /** Where they stand, when the view knows that place; else null. */
    readonly at: string | null;
    /** Their counters as the party believes them (never a --gm change), a secret one hidden. */
    readonly counters?: Readonly<Record<string, string | number | boolean>>;
  })[];
  readonly scenes: readonly PresentScene[];
  /** The party's supplies (rules/supplies.ts), as it believes its stock's counters, a secret one hidden. */
  readonly supplies?: {
    readonly stock: string;
    readonly counters: Readonly<Record<string, number | string>>;
  };
  readonly sheet?: PresentSheet;
  readonly knowledge?: readonly {
    readonly id: string;
    readonly text: string;
    readonly mode: string;
    readonly distrusted: boolean;
  }[];
}

export interface PresentRef {
  readonly id: string;
  readonly kind: string;
  /** A stack of things: how many (absent for one). */
  readonly stackSize?: number;
  /** Of a thing: what lies in it that the view perceives (a closed one's, only its carrier). */
  readonly contents?: readonly PresentRef[];
  /** Of a thing the view's character carries: worn or held ready, in this slot (true: none). */
  readonly equipped?: string | true;
  /** Of a thing the view's character carries: its value as the view believes it. */
  readonly value?: number;
}

/** What a viewer perceives of someone's conditions now, beside what its sights told it. */
export interface PresentHeld {
  /** One of the view's own characters: the conditions they have now in the party's world. */
  readonly own?: readonly string[];
  /** How long each condition the view has the latest news of has left. */
  readonly left?: readonly {
    readonly condition: string;
    readonly left: string;
  }[];
}

export interface PresentScene {
  readonly place: (PresentRef & PresentHeld & { readonly text: string }) | null;
  readonly exits: readonly (PresentRef & {
    readonly minutes: number | null;
    /** The kind of way (road, trail, river) and its crossing, when the exit names them. */
    readonly way?: string;
    readonly crossing?: string;
  })[];
  readonly present: readonly (PresentRef &
    PresentHeld & {
      readonly text: string;
      /** Their bond facts as the view believes them (relationship.*), a note tokenized. */
      readonly bonds?: Readonly<Record<string, string | number | boolean>>;
      /** Their languages and people as the view believes them (languages, languages.heard, people). */
      readonly tongues?: Readonly<Record<string, string | number | boolean>>;
    })[];
  readonly things: readonly PresentRef[];
}

/** One character's sheet, as that character reads it: its facts and counters as it believes them. */
export interface PresentSheet extends PresentHeld {
  readonly id: string;
  readonly facts: Readonly<Record<string, string | number | boolean>>;
  readonly counters: Readonly<Record<string, string | number | boolean>>;
  readonly carrying: readonly PresentRef[];
  /** A party character's own profile: how the player plays them, the party's to read (tokenized). */
  readonly profile?: Readonly<Record<string, string>>;
}

/**
 * The running fight as a player view perceives it now (perceive.ts perceiveFight): its round and
 * turns as the view was shown them, whose turn it is, and the order as the view last saw each
 * combatant: one it did not see go reads as still in, an initiative a secret stat made is
 * hidden, and why someone outside the party left is not said unless Bardo's own defeat took them.
 */
export interface PresentFight {
  readonly round: number;
  readonly turns: number;
  readonly current: string | null;
  readonly order: readonly {
    readonly id: string;
    readonly init: number | "[hidden]" | null;
    readonly in: boolean;
    readonly reason?: string | null;
    readonly side?: string;
  }[];
  /** The side still standing alone, when one is. */
  readonly standing?: string;
}

/** What a view's map holds (playerView/map.ts reads it): ids only, resolved as the view names them. */
export interface PresentMap {
  readonly places: readonly {
    readonly id: string;
    /** One of the view's characters stands there. */
    readonly here: boolean;
    /** One of them has been there (its sight log), or stands there. */
    readonly visited: boolean;
    /** The GM's map: a secret place. */
    readonly hidden?: true;
  }[];
  readonly ways: readonly {
    readonly from: string;
    readonly to: string;
    readonly minutes: number | null;
    readonly way?: string;
    readonly crossing?: string;
    /** The GM's map: a hidden way. */
    readonly hidden?: true;
  }[];
}
