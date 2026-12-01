import type { Exit, Scalar } from "../entity/entityFile.ts";
import { BROKEN, GEAR_KEYS } from "../entity/inventory.ts";
import { fightEndText } from "../fight/tally.ts";
import type { ViewCount } from "../fight/viewCount.ts";
import { isRecord } from "../guards.ts";
import { bondLine, bondReasonPublic, memberLine } from "../playerView/bonds.ts";
import { clockLine, clockValue } from "../story/clocks.ts";
import type { Lens } from "../views/lens.ts";
import { exitWords } from "../world/ways.ts";
import type { EventLine } from "./events.ts";
import {
  changeText,
  type FactChange,
  factChangesOf,
  openSummary,
} from "./factChanges.ts";
import {
  conditionEventChanges,
  counterEventChanges,
  endedChanges,
  type HeldChange,
  joinEventChanges,
  learnEventChanges,
  rollEventChanges,
  suppliesChanges,
} from "./heldChanges.ts";
import {
  conditionWords,
  counterChangeText,
  effectWords,
  endedWords,
} from "./heldText.ts";
import { rollPerceives, SOMEONE } from "./perceived.ts";

/**
 * How an event kind stands while session zero is not finished:
 * - `build`: it builds the world, its rules and its story, or keeps the files sound, and runs;
 * - `creation`: it plays, except as character creation (its `creation` test says when);
 * - `play`: it plays, and waits for session zero.
 */
export type GateClass = "play" | "build" | "creation";

type Data = Readonly<Record<string, unknown>>;

/** What a player view's summary of one event is decided from. */
export interface PlayerSummary<D> {
  readonly e: EventLine;
  readonly data: D;
  readonly lens: Lens;
  /** Whether the view is (or includes) this character. */
  readonly seen: (id: unknown) => boolean;
  /** Whether any of these characters is in the view. */
  readonly witnessed: (ids: unknown) => boolean;
  /** How the view shows another event (for undo, which shows the event it undid). */
  readonly shown: (seq: number | null) => string | null;
  /** The value the view believed a fact of `id` held before this event changed it (believedBefore). */
  readonly before: (id: string, c: FactChange) => Scalar | null;
  /**
   * Whether the view believed `holder` had `condition` just before this event (views/held.ts
   * knewBefore); of the end of a told time (`toldTo`, its learners), also that the time was its
   * latest news of it.
   */
  readonly knew: (
    holder: string,
    condition: string,
    toldTo?: readonly string[],
  ) => boolean;
  /**
   * Of a fight's event: the fight's rounds and turns as the view was shown them, up to this event
   * (fight/viewCount.ts); null when it was shown none of the fight.
   */
  readonly fightCount: () => ViewCount | null;
  /** What the player views believed a party character's counter held before this event; `truth` when they knew of no --gm change. */
  readonly counterBefore: (
    holder: string,
    counter: string,
    truth: number | null,
  ) => number | null;
}

/**
 * One kind of event: a command and, for a command with several, its action. It says what its
 * data holds, which module owns it, which files it may write, whether it waits for session
 * zero and what a player view's history shows of it. A module adds its events here and its
 * files to FILE_KINDS; nothing else switches on an event's command.
 */
export interface EventSpec<D = Data> {
  readonly command: string;
  /** The `action` its data names, or "*" for any action of the command not listed on its own. */
  readonly action: string;
  readonly module: string;
  readonly gate: GateClass;
  /** For `creation`: whether this event is character creation for this party. */
  readonly creation?: (data: D, party: readonly string[]) => boolean;
  /** The file kinds (FILE_KINDS ids) it may write, or "*" for any file Bardo manages. */
  readonly writes: readonly string[] | "*";
  /** Its data, typed; null when a line's data is not of this kind (a hand-edited or damaged line). */
  readonly parse: (data: Data) => D | null;
  /**
   * The summary a player view sees, before redaction; null when the view does not see it. A
   * StandIn when the view perceives something of the event but not its cause.
   */
  readonly player: (s: PlayerSummary<D>) => string | StandIn | null;
  /**
   * The ids its data names (named.ts namedIn) that the view's line does not: the view comes to
   * know none of them from it. Default none.
   */
  readonly unnamed?: (s: PlayerSummary<D>) => readonly string[];
  /**
   * False for bookkeeping that is not something happening in the story (a roll, an undo, an
   * upgrade): a roll repeated across it still counts as a re-roll. Default true.
   */
  readonly story?: false;
  /**
   * How it stands to AGENTS.md, which the store writes again after an event that writes
   * bardo.json (it is never one of an event's files):
   * - `write`: `bardo guide --write`, which writes it whatever modules it names (`data.forced`
   *   over hand edits);
   * - `switch`: it switches modules on or off, so it refuses while AGENTS.md has hand edits that
   *   would leave the guide out of step, unless `data.force` (then the guide is written over
   *   them, keeping a copy);
   * - absent: the guide follows bardo.json, and hand edits leave it as it is with a warning.
   */
  readonly guide?: "write" | "switch";
  /** False for an event a format-1 campaign is not upgraded before (undo, the upgrade itself). Default true. */
  readonly upgradesFirst?: false;
  /**
   * The open facts it changed on the entity `data.id`, which `data.witnesses` saw: what the
   * belief rule for changed facts reads (factHistory).
   */
  readonly facts?: (data: Data) => readonly FactChange[];
  /** It takes its witnesses to places (`data.to`, `data.from`, `data.legs`): what the party has visited. */
  readonly visits?: true;
  /**
   * The entity it made out of an existing one (a part split off a stack), which starts with
   * everything known of its source: the fact history the belief rule reads, and a protection
   * that lifts as the source's does (retiredOf). Null when this event made none.
   */
  readonly derives?: (data: Data) => DerivedEntity | null;
  /**
   * The counters and conditions it changed, and who saw the conditions change: what the belief
   * rule for counters and conditions reads (views/held.ts).
   */
  readonly held?: (data: Data) => readonly HeldChange[];
  /**
   * A change by hand to a counter or a condition. One that puts back what a check's effect did
   * does not part the check from the same check rolled again: that is still a re-roll.
   */
  readonly handChange?: true;
  /** What the party members who arrived somewhere in it saw there (`data.met`, metOnArrival). */
  readonly meets?: true;
  /**
   * Its data was written before Bardo recorded who saw such an event (a counter naming no one
   * present, a move or a journey no one watching): a player view cannot tell whether a party
   * member saw it, so it parts two rolls in every view, as it did then, and shows in none.
   */
  readonly unrecorded?: (data: Data) => boolean;
  /**
   * The characters it names as acting (a roll's roller and opponent, who moved, a giver, a
   * teller): what the spotlight counts, of those its viewer perceived.
   */
  readonly actors?: (data: Data) => readonly string[];
}

/**
 * The line a player view shows for an event whose cause it does not perceive (a far fight's round
 * or an NPC's journey that ran the clock, someone seen leaving, a defeat by hand): every field is
 * built from what the view perceives alone, so it never carries the event's own command, kind or
 * ids (review m10-fixes-8 P1-1). `names` are the entities the line names, all of which the view
 * perceives: what it may come to know of from the line.
 */
export interface StandIn {
  readonly command: string;
  readonly summary: string;
  readonly names: readonly string[];
}

/** An entity made out of another: `to` starts as a copy of `from`. */
export interface DerivedEntity {
  readonly from: string;
  readonly to: string;
}

const str = (x: unknown) => (typeof x === "string" ? x : null);
const any = (d: Data): Data => d;
/** Names as a sentence lists them: `Wren`, `Wren and Tamsin`, `Wren, Tamsin and Ide`. */
const andNames = (xs: readonly string[]) =>
  xs.length <= 1
    ? (xs[0] ?? "")
    : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`;
/** The ids among `x`: one id, or a list of them. */
const idList = (x: unknown): string[] =>
  (Array.isArray(x) ? x : [x]).filter(
    (v): v is string => typeof v === "string",
  );

const ENTITIES = [
  "characters",
  "npcs",
  "places",
  "things",
  "factions",
] as const;
/**
 * What the clock passing writes: arrivals, witnesses' knowledge, the session log, a fired
 * deadline's quest, and the world's chronicle (its ticks, module simulation).
 */
const PASSING = [
  ...ENTITIES,
  "knowledge",
  "session-log",
  "quests",
  "chronicle",
] as const;

const kind = <D = Data>(k: EventSpec<D>): EventSpec =>
  k as unknown as EventSpec;

/** One kind per action, plus "*" for an action this version does not know, all alike. */
const actions = <D = Data>(
  actionList: readonly string[],
  k: Omit<EventSpec<D>, "action">,
  per: Readonly<Record<string, Partial<EventSpec<D>>>> = {},
): EventSpec[] =>
  [...actionList, "*"].map((action) =>
    kind<D>({ ...k, action, ...(per[action] ?? {}) }),
  );

const hidden = () => null;
const notGm = ({ e, data }: PlayerSummary<Data>) =>
  data.gm === false ? e.summary : null;
const summary = ({ e }: PlayerSummary<unknown>) => e.summary;
const ifWitnessed = ({ e, data, witnessed }: PlayerSummary<Data>) =>
  witnessed(data.witnesses) ? e.summary : null;
const nameIn = (s: PlayerSummary<unknown>) => (id: string) =>
  s.lens.display(id).name;
/**
 * The summary with only the conditions that ended where the view saw them end, of those it knew
 * of: the GM's summary names them all, and `data.shown` is it without them.
 */
const withEnded = (s: PlayerSummary<Data>): string =>
  typeof s.data.shown === "string"
    ? `${s.data.shown}${endedWords(s.data.ended, (h, c, w, told) => s.knew(h, c, told) && s.witnessed(w), nameIn(s))}`
    : s.e.summary;
/** The conditions the view knew of and saw end in the event, as `; <holder> is no longer <c>`; "" for none. */
const endedSeen = (s: PlayerSummary<Data>) =>
  endedWords(
    s.data.ended,
    (h, c, w, told) => s.knew(h, c, told) && s.witnessed(w),
    nameIn(s),
  );
/**
 * A time advance as a player view sees it: the time passed and what the view saw end, never the
 * GM's `--reason`, which is the GM's note, so one with a reason reads as one without and as a
 * stand-in (timePassed) does (review m10-fixes-10 P3-3). The reason closes the line it shows in.
 */
const advanced = (s: PlayerSummary<Data>): string => {
  const { reason } = s.data;
  const why = typeof reason === "string" && reason !== "" ? ` (${reason})` : "";
  const cut = (line: string) =>
    why !== "" && line.endsWith(why) ? line.slice(0, -why.length) : line;
  return typeof s.data.shown === "string"
    ? `${cut(s.data.shown)}${endedSeen(s)}`
    : cut(s.e.summary);
};
/**
 * The clock an event the view saw nothing of ran on (an NPC's journey, a far fight's round): the
 * party lives through it as it lives through the GM passing time, so its views read it exactly
 * as `time advance` of the same span reads (`data.passed`, time.ts passedText): command `time`,
 * the span and the clock, what ended in front of them, and no reason (review m10-fixes-8 P1-1).
 * Null when it spent no time, and for an event written before Bardo recorded `passed`.
 */
const timePassed = (s: PlayerSummary<Data>): StandIn | null =>
  typeof s.data.passed === "string"
    ? { command: "time", summary: `${s.data.passed}${endedSeen(s)}`, names: [] }
    : null;
/**
 * A fight's turn: to those who see it, its round as they count it, from the rounds they were
 * shown (review m10-fixes-9 P2-1); to the rest, the time it ran (timePassed).
 */
const turnSeen = (s: PlayerSummary<Data>) => {
  if (!s.witnessed(s.data.witnesses)) return timePassed(s);
  const line = withEnded(s);
  const count = s.fightCount();
  if (typeof s.data.round !== "number" || count === null) return line;
  return line.replace(/^Round \d+:/, `Round ${count.round}:`);
};
/** Names as a sentence's subject: "A", "A and B", "A, B and C". */
const listed = (names: readonly string[]) =>
  names.length < 2
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
/** What one party member saw of a move: some of the movers leave where they stand, or arrive there. */
interface Sight {
  readonly by: readonly string[];
  readonly movers: readonly string[];
  readonly leaves: boolean;
}
const isSight = (x: unknown): x is Sight =>
  isRecord(x) &&
  isIds(x.by) &&
  isIds(x.movers) &&
  (x.movers as unknown[]).length > 0 &&
  typeof x.leaves === "boolean";
/**
 * A move or a journey: to those who went, the whole of it; to those who saw some of them set out
 * from where they stand or arrive there (`sights`), a witness line alone: "<names> leaves." or
 * "<names> arrives.", as the view knows them, and the conditions it saw end meanwhile. It names
 * no other place, no leg and no reason (review m10-fixes-6 P1-1), and reads `move` whether it
 * was a move or a journey, naming only the movers the view saw. When it ran the clock, the time
 * passed follows as `time advance` words it (`passedText`): every clock movement a player view
 * shows reads alike.
 */
function movedSeen(s: PlayerSummary<Data>): string | StandIn | null {
  if (s.witnessed(s.data.witnesses)) return withEnded(s);
  const seen = (Array.isArray(s.data.sights) ? s.data.sights : []).filter(
    (x): x is Sight => isSight(x) && s.witnessed(x.by),
  );
  // an event older than the record of who watched shows to none, as it did then
  if (seen.length === 0)
    return Array.isArray(s.data.sights) ? timePassed(s) : null;
  const name = nameIn(s);
  const names = [...new Set(seen.flatMap((x) => x.movers))];
  const lines = seen.map((x) => {
    const one = x.movers.length === 1;
    const verb = x.leaves
      ? one
        ? "leaves"
        : "leave"
      : one
        ? "arrives"
        : "arrive";
    return `${listed(x.movers.map(name))} ${verb}.`;
  });
  const ended = endedSeen(s);
  const seenLines = [...new Set(lines)].join(" ");
  // the clock it ran is announced as every clock movement is: as time advance words it
  return {
    command: "move",
    summary:
      typeof s.data.passed === "string"
        ? `${seenLines} ${s.data.passed}${ended}`
        : `${seenLines}${ended ? ` ${ended.slice(2)}.` : ""}`,
    names,
  };
}

/** Whether any of these people is one of the party's characters: an event about the party. */
const aboutParty = (s: PlayerSummary<unknown>, ...ids: unknown[]) =>
  ids.some((id) => typeof id === "string" && s.lens.party.includes(id));
/**
 * A line without the GM's `--reason`, when the event is about no party character: the reason is
 * the GM's note, never something those there perceive. The line names it as ` (<reason>)`, or
 * as `[forced: <reason>]` for story fiat, which reads `[forced]`, as a forced give does.
 */
/** An exit's change as a view reads it: `The way from The Inn now leads to The Mill (20 min, trail)`. */
const exitSeen = (s: PlayerSummary<Data>) => {
  const name = nameIn(s);
  const { data } = s;
  const first = Array.isArray(data.exits) ? data.exits[0] : undefined;
  const words =
    data.action !== "remove" && typeof first === "object" && first !== null
      ? exitWords(first as Exit)
      : "";
  const verb =
    data.action === "remove"
      ? "no longer leads"
      : data.action === "add"
        ? "now leads"
        : "changed: it leads";
  const reason =
    typeof data.reason === "string" && data.reason !== ""
      ? ` (${data.reason})`
      : "";
  return `The way from ${name(String(data.from))} ${verb} to ${name(String(data.to))}${data.both === true ? " and back" : ""}${words ? ` (${words})` : ""}${reason}`;
};

/** A discovery as a view reads it: `Wren found a hidden way from The Inn to the Cellar`. */
const discoverSeen = (s: PlayerSummary<Data>) => {
  const name = nameIn(s);
  const { data } = s;
  const who = typeof data.by === "string" ? name(data.by) : "The party";
  const reason =
    typeof data.reason === "string" && data.reason !== ""
      ? ` (${data.reason})`
      : "";
  return `${who} found ${data.way === true && typeof data.from === "string" ? `a hidden way from ${name(data.from)} to ${name(String(data.to))}` : `the secret place ${name(String(data.to))}`}${reason}`;
};

const gmReasonOut = (
  s: PlayerSummary<unknown>,
  line: string,
  ...about: unknown[]
): string => {
  if (aboutParty(s, ...about)) return line;
  const { reason, mod, modReason } = s.e.data as Data;
  let out =
    typeof reason === "string" && reason !== ""
      ? line
          .split(`[forced: ${reason}]`)
          .join("[forced]")
          .split(` (${reason})`)
          .join("")
      : line;
  // a situational modifier keeps its amount, which the totals show, but not the GM's reason for it
  if (typeof mod === "number" && typeof modReason === "string") {
    const amount = `${mod >= 0 ? "+" : ""}${mod}`;
    out = out.split(` (${amount} ${modReason})`).join(` (${amount})`);
  }
  return out;
};

/**
 * A forced roll's line: its reason is the GM's note whoever the roll is about, so the view reads
 * `[forced]` in its place (the reason closes the line, as the roll writes it).
 */
const forcedOut = (
  s: PlayerSummary<unknown>,
  line: string,
  ...about: unknown[]
): string => {
  const { reason } = s.e.data as Data;
  const why = typeof reason === "string" && reason !== "" ? ` (${reason})` : "";
  const bare =
    why !== "" && line.endsWith(why) ? line.slice(0, -why.length) : line;
  return `${gmReasonOut(s, bare, ...about)} [forced]`;
};

/** Dice and numbers only: what rolling a stat needs (no named stat, no success pool, no check). */
const RAW_DICE =
  /^\s*(?:\d{0,3}d\d{1,4}(?:k[hl]\d{1,3})?|\d{1,4})(?:\s*[+-]\s*(?:\d{0,3}d\d{1,4}(?:k[hl]\d{1,3})?|\d{1,4}))*\s*$/i;
const mine = (party: readonly string[]) => (id: unknown) =>
  typeof id === "string" && party.includes(id);

interface RollData {
  readonly who: unknown;
  readonly vs: unknown;
  readonly target: unknown;
  readonly check: unknown;
  readonly expr: unknown;
  readonly gm: unknown;
}
interface RecordData {
  readonly text: string | null;
  readonly witnesses: unknown;
  readonly language: string | null;
  readonly languageName: string | null;
  readonly understood: unknown;
  readonly recognised: unknown;
}

/**
 * Speech in a language the view's characters do not speak (languages module): they perceive that
 * someone spoke, and in which tongue if they know of it, never a word of what was said. The line
 * is built from that alone, so twins whose speech differs only in its words read it alike.
 */
const speechLost = (
  s: PlayerSummary<unknown>,
  data: { readonly languageName?: unknown; readonly recognised?: unknown },
  who: string,
  names: readonly string[],
): StandIn => ({
  command: "speech",
  summary: `${who} in ${
    s.witnessed(data.recognised) && typeof data.languageName === "string"
      ? data.languageName
      : "a tongue they did not know"
  }, in words they could not follow.`,
  names,
});
interface QuestData {
  readonly kind: unknown;
  readonly owner: unknown;
  readonly gm: unknown;
}

/** The conditions a check's effects added, as `<holder>#<condition>`: its line shows each. */
const gainedIn = (fx: Readonly<Record<string, unknown>>) =>
  new Set(
    (Array.isArray(fx.applied) ? fx.applied : []).flatMap((a) =>
      isRecord(a) &&
      a.kind === "condition" &&
      a.op === "add" &&
      typeof a.who === "string" &&
      typeof a.condition === "string"
        ? [`${a.who}#${a.condition}`]
        : [],
    ),
  );

/**
 * Whom a roll's line names to the view: a person (its roller, opponent, target, an effect's
 * holder) only when one of its viewers perceived them as the roll was made (rollPerceives).
 */
const perceives = (s: PlayerSummary<unknown>) => (id: unknown) =>
  typeof id === "string" && rollPerceives(s.e.data, s.lens.viewers, id);

/**
 * A roll's line without the people the view did not perceive at it: whom it is about (` about
 * <name>` right after its dice, or after its sides) is left out, and a roller or an opponent
 * reads `someone`, as its winner does.
 */
const sidesOut = (s: PlayerSummary<RollData>, line: string): string => {
  const { targetName, winner } = s.e.data;
  const { who, vs, target } = s.data;
  const sees = perceives(s);
  let out =
    typeof targetName === "string" &&
    typeof target === "string" &&
    !sees(target)
      ? line.replace(` about ${targetName}`, () => "")
      : line;
  const hidden = (id: unknown): id is string =>
    typeof id === "string" && !sees(id);
  const roller = hidden(who) ? SOMEONE : who;
  if (hidden(who) && out.startsWith(`${who} `))
    out = `${SOMEONE}${out.slice(who.length)}`;
  if (hidden(vs))
    out = out.replace(
      `${String(roller)} vs ${vs}`,
      () => `${String(roller)} vs ${SOMEONE}`,
    );
  const won = winner === "attacker" ? who : winner === "defender" ? vs : null;
  if (typeof vs === "string" && hidden(won))
    out = out.replace(`, ${won} wins`, () => `, ${SOMEONE} wins`);
  return out;
};

/** A check's effects without those on someone the view did not perceive at it: it reads none of them. */
const perceivedEffects = (
  s: PlayerSummary<RollData>,
  fx: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> => {
  const sees = perceives(s);
  return {
    ...fx,
    applied: (Array.isArray(fx.applied) ? fx.applied : []).filter(
      (a) => isRecord(a) && sees(a.who),
    ),
    defeated: (Array.isArray(fx.defeated) ? fx.defeated : []).filter(sees),
  };
};

/**
 * The people of a roll its line does not name: a roller or an opponent the view did not perceive
 * at it, and a target it did not perceive. A hidden target it perceived is named only as an
 * effect's holder: its shown-as as whom the roll is about names no one, since the view cannot
 * tell it from another's.
 */
const unnamedSides = (s: PlayerSummary<RollData>): readonly string[] => {
  const sees = perceives(s);
  const { who, vs, target: t } = s.data;
  const out = [who, vs].filter(
    (id): id is string => typeof id === "string" && !sees(id),
  );
  if (typeof t !== "string" || t === who || t === vs) return out;
  if (!sees(t)) return [...out, t];
  if (s.lens.display(t).id !== undefined) return out;
  const fx = s.e.data.effects;
  const held =
    isRecord(fx) && Array.isArray(fx.applied)
      ? fx.applied.some((a) => isRecord(a) && a.who === t)
      : false;
  return held ? out : [...out, t];
};

/**
 * A check as a player view sees it: its effects worded by the belief rule (heldText.ts), from
 * `effects.head`, the summary before them; one without effects as it is. Its people are named as
 * sidesOut says, and an effect on someone the view did not perceive shows no line.
 */
function checkSeen(s: PlayerSummary<RollData>): string {
  const fx = s.e.data.effects;
  const forced = s.e.data.forced === true;
  if (!isRecord(fx) || typeof fx.head !== "string")
    return (forced ? forcedOut : gmReasonOut)(
      s,
      sidesOut(s, s.e.summary),
      s.data.who,
      s.data.vs,
      s.data.target,
    );
  const shown = perceivedEffects(s, fx);
  const lines = effectWords(shown, {
    name: nameIn(s),
    counterBefore: s.counterBefore,
    knew: s.knew,
  });
  const reason = s.e.data.reason;
  const about = [s.data.who, s.data.vs, s.data.target];
  const why = forced
    ? " [forced]"
    : typeof reason === "string" && aboutParty(s, ...about)
      ? ` (${reason})`
      : "";
  // and what a defeat it made ended, as the view saw it end: what the view knew of before, or a
  // condition this same line shows it gain (review m10-fixes-9 P3-1)
  const gained = gainedIn(shown);
  return `${gmReasonOut(s, sidesOut(s, fx.head), ...about)}${lines.length ? `; ${lines.join("; ")}` : ""}${endedWords(s.e.data.ended, (h, c, w, told) => (s.knew(h, c, told) || gained.has(`${h}#${c}`)) && s.witnessed(w), nameIn(s))}${why}`;
}

/**
 * A counter change as a player view sees it: by those whose counter it is (a party character's
 * own, or a thing one of them carries), from the value the party believed (a --gm change is not
 * theirs). An NPC's or another thing's counters are the GM's: a change by hand shows no line, not
 * even to those there, but that it took its holder out of the fight in front of them (review
 * m10-fixes-6 P1-2).
 */
function counterSeen(s: PlayerSummary<Data>): string | StandIn | null {
  const line = counterLine(s);
  // the durations in rounds a defeat ended, as the view saw them end
  const ended = endedSeen(s);
  if (line === null || ended === "") return line;
  return typeof line === "string"
    ? `${line}${ended}`
    : { ...line, summary: `${line.summary}${ended}` };
}
function counterLine(s: PlayerSummary<Data>): string | StandIn | null {
  const { data } = s;
  const e = {
    ...s.e,
    summary: typeof data.shown === "string" ? data.shown : s.e.summary,
  };
  const id = str(data.id);
  const key = str(data.name);
  if (id === null || key === null) return ifWitnessed(s);
  const name = nameIn(s)(id);
  // a thing worn down to broken, or mended, is a condition those there see (the items module)
  const wore =
    data.broke === true
      ? `${name} is now ${BROKEN}`
      : data.mended === true
        ? `${name} is no longer ${BROKEN}`
        : null;
  // the fall is seen, the counter that caused it is not
  if (!s.witnessed(data.witnesses))
    return data.defeated === true && s.witnessed(data.present)
      ? {
          command: "fight",
          summary: `${name} is defeated and out of the fight`,
          names: [id],
        }
      : wore !== null && s.witnessed(data.present)
        ? { command: "condition", summary: wore, names: [id] }
        : null;
  const truth = typeof data.before === "number" ? data.before : null;
  const before = s.counterBefore(id, key, truth);
  if (data.secret === true || before === truth) return e.summary;
  const reason = typeof data.reason === "string" ? ` (${data.reason})` : "";
  return `${name}: ${key} ${before === null ? "set" : before} to ${String(data.after)}${reason}${data.defeated === true ? `; ${name} is defeated and out of the fight` : ""}${wore === null ? "" : `; ${wore}`}`;
}

/**
 * A condition change as a player view sees it: only by those who saw it, and worded from what
 * the view believed before it, so it never tells of a change the view did not see ("still").
 */
function conditionSeen(s: PlayerSummary<Data>): string | null {
  const { data } = s;
  if (!s.witnessed(data.witnesses)) return null;
  const id = str(data.id);
  const key = str(data.name);
  if (id === null || key === null) return s.e.summary;
  const add = data.op === "add";
  const lasts = typeof data.lasts === "string" && add ? data.lasts : null;
  return conditionWords(nameIn(s)(id), key, s.knew(id, key), add, lasts);
}

/** A fight's end as a player view sees it: the tally of what it saw (fightEndText), and the conditions it saw end. */
function fightEnd(s: PlayerSummary<Data>): string | null {
  if (!s.witnessed(s.data.witnesses)) return null;
  const d = s.data;
  if (!Array.isArray(d.checks)) return s.e.summary;
  // the rounds and turns the view was shown (review m10-fixes-9 P2-1)
  const counted = s.fightCount() ?? {
    round: typeof d.rounds === "number" ? d.rounds : 0,
    turns: typeof d.turns === "number" ? d.turns : 0,
  };
  const text = fightEndText(
    {
      rounds: counted.round,
      turns: counted.turns,
      note: str(d.note),
      checks: d.checks.filter(isWitnessed),
      hits: (Array.isArray(d.hits) ? d.hits : []).filter(isHit),
    },
    s.lens.viewers,
    nameIn(s),
  );
  return `${text}${endedWords(d.ended, (h, c, w, told) => s.knew(h, c, told) && s.witnessed(w), nameIn(s))}`;
}

const isIds = (x: unknown) =>
  Array.isArray(x) && x.every((v) => typeof v === "string");
const isWitnessed = (x: unknown): x is { gm: boolean; sides: string[] } =>
  isRecord(x) &&
  typeof x.gm === "boolean" &&
  isIds(x.sides) &&
  (x.seen === undefined || isIds(x.seen));
const isHit = (
  x: unknown,
): x is {
  gm: boolean;
  sides: string[];
  from: string;
  to: string;
  counter: string;
  amount: number;
  secret: boolean;
} =>
  isRecord(x) &&
  isWitnessed(x as unknown) &&
  typeof x.from === "string" &&
  typeof x.to === "string" &&
  typeof x.counter === "string" &&
  typeof x.amount === "number" &&
  typeof x.secret === "boolean";

/** The counters an advance changed: a party character's alone, which are the party's. */
const advanceCounters = (d: Data): HeldChange[] =>
  d.party === true && typeof d.id === "string" && Array.isArray(d.counters)
    ? d.counters.flatMap((c): HeldChange[] =>
        isRecord(c) && typeof c.name === "string" && typeof c.after === "number"
          ? [
              {
                kind: "counter",
                holder: d.id as string,
                key: c.name,
                before: typeof c.before === "number" ? c.before : null,
                after: c.after,
                gm: false,
              },
            ]
          : [],
      )
    : [];
const secretCounterOf = (d: Data, name: string) =>
  Array.isArray(d.counters) &&
  d.counters.some((c) => isRecord(c) && c.name === name && c.secret === true);

/** A puzzle's event as a player view reads it: the party's, but a GM-only puzzle's; never its solution. */
function puzzleSeen(s: PlayerSummary<Data>): string | null {
  const { data } = s;
  const id = str(data.puzzle);
  if (id === null || data.gm === true || !s.witnessed(data.witnesses))
    return null;
  const fact = (key: string) =>
    factChangesOf(data).find((c) => c.key === key)?.after ?? null;
  switch (data.action) {
    case "add":
    case "reveal":
      return `Puzzle ${id}: ${String(fact("text") ?? "")}`;
    case "hint": {
      const n = typeof data.n === "number" ? data.n : 0;
      return `Puzzle ${id}, hint ${n}: ${String(fact(`hint.${n}`) ?? "")}`;
    }
    case "attempt": {
      const by = str(data.by);
      return `${by === null ? "The party" : nameIn(s)(by)} tried “${str(data.answer) ?? ""}” on puzzle ${id}: ${data.solved === true ? "solved" : "not solved"}`;
    }
    case "solve":
      return `Puzzle ${id} solved`;
    default:
      return null;
  }
}

/**
 * What a downtime changed, as a check's effects are read (rollEventChanges): each result on the
 * one who did it, seen by those who stood with them; an NPC's (gm) by nobody.
 */
const downtimeChanges = (d: Data) => {
  const fx =
    isRecord(d.effects) && Array.isArray(d.effects.applied)
      ? d.effects.applied
      : [];
  return fx.flatMap((a) =>
    isRecord(a) && typeof a.who === "string"
      ? rollEventChanges({
          effects: { applied: [a] },
          gm: d.gm,
          seen: d.seen,
          who: a.who,
          reason: null,
        })
      : [],
  );
};

/**
 * A downtime as a player view sees it: a party character's, to those who see them, with each
 * period's roll and band, what its cost and results changed (counters from the value the view
 * believed, a secret one only that it changed; conditions from what it knew) and the reason, then
 * the time passed. Anyone else's, and to anyone else, is the time passing alone (timePassed).
 */
function downtimeSeen(s: PlayerSummary<Data>): string | StandIn | null {
  const { data } = s;
  const doers = idList(data.doers ?? data.who);
  if (
    doers.length === 0 ||
    data.party !== true ||
    !(s.witnessed(doers) || s.witnessed(data.seen))
  )
    return timePassed(s);
  const name = nameIn(s);
  const periods = Array.isArray(data.periods) ? data.periods : [];
  const rolled = periods
    .flatMap((p) =>
      isRecord(p) && typeof p.total === "number"
        ? [
            `${doers.length > 1 && typeof p.who === "string" ? `${name(p.who)} ` : ""}${p.total}${typeof p.band === "string" ? ` ${p.band}` : ""}`,
          ]
        : [],
    )
    .join(", ");
  const fx =
    isRecord(data.effects) && Array.isArray(data.effects.applied)
      ? data.effects.applied
      : [];
  const counters = new Map<
    string,
    { before: number | null; after: number; secret: boolean; holder: string }
  >();
  const conditions = new Map<
    string,
    { holder: string; condition: string; had: boolean; has: boolean }
  >();
  for (const a of fx) {
    if (!isRecord(a) || typeof a.who !== "string") continue;
    if (
      a.kind === "counter" &&
      typeof a.counter === "string" &&
      typeof a.after === "number"
    ) {
      const key = `${a.who}\u0000${a.counter}`;
      const was = counters.get(key);
      counters.set(key, {
        holder: a.who,
        before: was
          ? was.before
          : s.counterBefore(
              a.who,
              a.counter,
              typeof a.before === "number" ? a.before : null,
            ),
        after: a.after,
        secret: a.secret === true,
      });
    } else if (a.kind === "condition" && typeof a.condition === "string") {
      const key = `${a.who}\u0000${a.condition}`;
      const was = conditions.get(key);
      conditions.set(key, {
        holder: a.who,
        condition: a.condition,
        had: was ? was.had : s.knew(a.who, a.condition),
        has: a.op === "add",
      });
    }
  }
  const parts = [
    ...[...counters.entries()].map(([key, c]) => {
      const counter = key.split("\u0000")[1] ?? "";
      const whose = doers.length > 1 ? `${name(c.holder)} ` : "";
      return c.secret
        ? `${whose}${counter} changed`
        : `${whose}${counter} ${c.before === null ? "set" : c.before} to ${c.after}`;
    }),
    ...[...conditions.values()].map(
      (c) =>
        `${name(c.holder)} ${c.has ? (c.had ? "is still" : "is now") : c.had ? "is no longer" : "is not"} ${c.condition}`,
    ),
  ];
  const why =
    typeof data.reason === "string" && data.reason !== ""
      ? ` (${data.reason})`
      : "";
  const passed = typeof data.passed === "string" ? ` ${data.passed}` : "";
  return `${andNames(doers.map(name))} spent the time on ${str(data.activity) ?? "downtime"}${why}: ${str(data.check) ?? "a check"} ${rolled}${parts.length ? `; ${parts.join("; ")}` : ""}.${passed}${endedSeen(s)}`;
}

/**
 * An advance as a player view sees it: a party character's level and counters from what the view
 * believed, with the reason; an NPC's counters are the GM's, so only the facts those there saw.
 */
function advanceSeen(s: PlayerSummary<Data>): string | null {
  const { data } = s;
  const id = str(data.id);
  if (id === null || !s.witnessed(data.witnesses)) return null;
  const party = data.party === true;
  const parts: string[] = [];
  if (party)
    for (const c of advanceCounters(data)) {
      const before = s.counterBefore(id, c.key, c.before as number | null);
      parts.push(
        counterChangeText(
          c.key,
          before,
          typeof c.after === "number" ? c.after : 0,
          secretCounterOf(data, c.key),
        ),
      );
    }
  const facts = factChangesOf(data)
    .filter((c) => !c.secret)
    .map((c) => ({ ...c, before: s.before(id, c) }))
    .filter((c) => c.before !== c.after);
  for (const c of facts) parts.push(changeText(c.key, c.before, c.after));
  if (parts.length === 0) return null;
  const name = nameIn(s)(id);
  const reason =
    party && typeof data.reason === "string" ? ` (${data.reason})` : "";
  return party
    ? `${name} ${data.secretLevel === true ? "advanced" : `reached level ${String(data.level)}`}: ${parts.join("; ")}${reason}`
    : `${name}: ${parts.join("; ")}`;
}

/** The purse counters a payment or a trade changed: a party character's alone, which are the party's. */
const purseCounters = (d: Data): HeldChange[] =>
  Array.isArray(d.counters)
    ? d.counters.flatMap((c): HeldChange[] =>
        isRecord(c) &&
        typeof c.id === "string" &&
        idList(d.party).includes(c.id) &&
        typeof c.name === "string" &&
        typeof c.after === "number"
          ? [
              {
                kind: "counter",
                holder: c.id,
                key: c.name,
                before: typeof c.before === "number" ? c.before : null,
                after: c.after,
                gm: false,
              },
            ]
          : [],
      )
    : [];

/**
 * A payment as a player view sees it: those who perceive the payer or the payee see it, and each
 * of the two they did not perceive reads `someone` (as a far giver is never named). The GM's
 * reason shows only when a party character pays or is paid.
 */
function paySeen(s: PlayerSummary<Data>): string | null {
  const { data } = s;
  const from = str(data.from);
  const to = str(data.to);
  if (!s.witnessed(data.witnesses) || from === null || to === null) return null;
  if (typeof data.money !== "string")
    return gmReasonOut(s, s.e.summary, from, to);
  const who = (id: string, seen: unknown) =>
    s.witnessed(seen) ? nameIn(s)(id) : SOMEONE;
  const reason =
    typeof data.reason === "string" && aboutParty(s, from, to)
      ? ` (${data.reason})`
      : "";
  return `${who(from, data.payerSeen)} paid ${who(to, data.payeeSeen)} ${data.money}${data.forced === true ? " [forced]" : ""}${reason}`;
}

/**
 * A give as a player view sees it, built from its data and what the view perceived, never from
 * the GM's summary (review m13 P2-1): the thing as the view names it, where it went, a container
 * it came out of or went into only when a viewer perceived that container then, the force and
 * the reason (the GM's but where a party character gives or gets it), and the ends it saw. An
 * event written before Bardo recorded these reads as its summary did.
 */
function giveSeen(s: PlayerSummary<Data>): string | null {
  const { data } = s;
  if (!s.witnessed(data.witnesses)) return null;
  const id = str(data.id);
  const to = str(data.to);
  if (typeof data.whole !== "boolean" || id === null || to === null)
    return gmReasonOut(s, withEnded(s), data.from, data.to);
  const name = nameIn(s);
  const what =
    data.whole && data.single === true
      ? name(id)
      : `${String(data.count)} × ${name(id)}`;
  const into = str(data.into);
  const where =
    into === null
      ? `to ${name(to)}`
      : s.witnessed(data.intoSeen)
        ? `into ${name(into)}`
        : "away";
  const outOf = str(data.outOf);
  const from =
    outOf !== null && s.witnessed(data.outOfSeen)
      ? ` out of ${name(outOf)}`
      : "";
  const forced = data.forced === true ? " [forced]" : "";
  const why =
    typeof data.reason === "string" && data.reason !== ""
      ? ` (${data.reason})`
      : "";
  return gmReasonOut(
    s,
    `${what} went ${where}${from}${forced}${why}${endedSeen(s)}`,
    data.from,
    data.to,
  );
}

/** A trade as a player view sees it, built from its data (review m13 P2-1); its summary for an older line. */
function tradeSeen(s: PlayerSummary<Data>): string | null {
  const { data } = s;
  if (!s.witnessed(data.witnesses)) return null;
  const who = str(data.who);
  if (typeof data.money !== "string" || who === null) return s.e.summary;
  const name = nameIn(s);
  const at = str(data.at);
  // the stack as the view names the thing, never the good as typed (fixes 1 P3-6)
  const what =
    str(data.id) === null ? String(data.good) : name(String(data.id));
  return `${name(who)} ${s.e.command === "buy" ? "bought" : "sold"} ${String(data.qty)} × ${what} for ${data.money}${at === null ? "" : ` at ${name(at)}`}${typeof data.paidMoney === "string" ? `, ${s.e.command === "buy" ? "paid" : "paid in"} ${data.paidMoney}` : ""}`;
}

/** An item rolled as a player view sees it, built from its data (review m13 P2-1). */
function itemSeen(s: PlayerSummary<Data>): string | null {
  const { data } = s;
  if (data.gm === true || !s.witnessed(data.witnesses)) return null;
  const id = str(data.id);
  if (typeof data.bits !== "string" || id === null)
    return gmReasonOut(s, s.e.summary, data.who);
  const name = nameIn(s);
  const to = str(data.to);
  const at = str(data.at);
  const where =
    to !== null
      ? `it went to ${name(to)}`
      : at !== null
        ? `it lies at ${name(at)}`
        : "";
  const why =
    typeof data.reason === "string" && data.reason !== ""
      ? ` (${data.reason})`
      : "";
  return gmReasonOut(
    s,
    `${name(id)} was rolled on ${String(data.tableName)} (${String(data.dice)}): ${String(data.total)}: ${name(id)}${data.bits}; ${where}${why}`,
    data.who,
  );
}

/** Equipping as a player view sees it, built from its data (review m13 P2-1). */
function equipSeen(s: PlayerSummary<Data>): string | null {
  const { data } = s;
  if (!s.witnessed(data.witnesses)) return null;
  const who = str(data.who);
  const id = str(data.id);
  if (who === null || id === null) return s.e.summary;
  const name = nameIn(s);
  const slot = str(data.slot);
  return data.action === "unequip"
    ? `${name(who)} unequipped ${name(id)}`
    : `${name(who)} equipped ${name(id)}${slot === null ? "" : ` (${slot})`}`;
}

export const EVENT_SPECS: readonly EventSpec[] = [
  kind({
    command: "init",
    action: "*",
    module: "core",
    gate: "build",
    writes: ["config", "session-zero", "limits"],
    parse: any,
    player: summary,
    story: false,
  }),
  // A format-1 campaign's upgrade to format 2, before the first command that changes it.
  kind({
    command: "upgrade",
    action: "*",
    module: "core",
    gate: "build",
    writes: ["config"],
    parse: any,
    player: hidden,
    story: false,
    upgradesFirst: false,
  }),
  // bardo guide --write: AGENTS.md is written after it, outside the event's files, so undo has nothing of it to take back.
  ...actions(["write"], {
    command: "guide",
    module: "core",
    gate: "build",
    writes: [],
    parse: any,
    player: hidden,
    story: false,
    guide: "write",
  }),
  ...actions(["on", "off"], {
    command: "module",
    module: "core",
    gate: "build",
    // Switching the oracle on copies the starter inspiration tables its twist rolls on.
    writes: ["config", "table"],
    parse: any,
    player: summary,
    story: false,
    guide: "switch",
  }),
  ...actions(
    ["answer", "ask", "done"],
    {
      command: "setup",
      module: "core",
      gate: "build",
      // The modules answer switches the modules it names on in the same event, with their files;
      // the limits answer joins the limits list.
      writes: ["session-zero", "config", "table", "limits"],
      parse: any,
      player: summary,
    },
    { answer: { guide: "switch" } },
  ),
  // The players module: a player's name is table information, never the fiction's, so a view of
  // the story reads only that someone joined or left, playing which characters.
  ...actions<Data>(["add", "remove"], {
    command: "player",
    module: "players",
    gate: "build",
    writes: ["players"],
    parse: any,
    story: false,
    player: (s) => {
      const names = andNames(idList(s.data.plays).map(nameIn(s)));
      if (names === "") return null;
      return s.data.action === "remove"
        ? `A player left the table (played ${names}).`
        : `A player joined the table, playing ${names}.`;
    },
  }),
  // A handout: every view reads that the player's characters got one; only their own views (a
  // character's) read its text, which they now know.
  kind<Data>({
    command: "handout",
    action: "*",
    module: "players",
    gate: "play",
    writes: ["handouts", "knowledge"],
    parse: any,
    player: (s) => {
      const chars = idList(s.data.characters);
      const names = andNames(chars.map(nameIn(s)));
      if (names === "") return null;
      const own = s.lens.kind === "character" && chars.some((c) => s.seen(c));
      return own && typeof s.data.text === "string"
        ? `${names} got a handout: ${s.data.text}`
        : `${names} got a handout.`;
    },
  }),
  // The table's limits are public: every view reads each change. They change at any time.
  ...actions(["add", "remove"], {
    command: "limits",
    module: "core",
    gate: "build",
    writes: ["limits"],
    parse: any,
    player: summary,
    story: false,
  }),
  // A safety stop and its end: every view reads that the game paused, never the GM's reason.
  ...actions<Data>(["pause", "resume"], {
    command: "pause",
    module: "core",
    gate: "build",
    writes: [],
    parse: any,
    player: ({ data }) =>
      data.action === "resume"
        ? "The game resumes."
        : data.action === "pause"
          ? "The game is paused: a safety stop."
          : null,
    story: false,
  }),
  ...actions<QuestData>(
    ["add", "step", "done-step", "clue", "deadline", "close"],
    {
      command: "quest",
      module: "core",
      gate: "build",
      writes: ["quests"],
      parse: (d) => ({ kind: d.kind, owner: d.owner, gm: d.gm }),
      // a --gm clue is the GM's, whatever quest it is on (review m10-fixes-5 P1-1)
      player: ({ e, data, seen }) =>
        data.gm !== true &&
        (data.kind === "main" ||
          data.kind === "side" ||
          (data.kind === "personal" && seen(data.owner)))
          ? e.summary
          : null,
    },
    // A deadline schedules what the world will do, like time schedule, so it waits.
    { deadline: { gate: "play" } },
  ),
  // Threads: a GM-only one (--gm) shows to no player view, its close and reopen neither.
  ...actions<Data>(
    ["add", "close", "reopen"],
    {
      command: "thread",
      module: "core",
      gate: "build",
      writes: ["threads"],
      parse: any,
      player: ({ e, data }) => (data.gm !== true ? e.summary : null),
    },
    { close: { gate: "play" }, reopen: { gate: "play" } },
  ),
  // Clues: no player view sees one before a character in it finds it.
  ...actions<Data>(
    ["add", "found"],
    {
      command: "clue",
      module: "core",
      gate: "build",
      writes: ["clues"],
      parse: any,
      player: hidden,
    },
    {
      found: {
        gate: "play",
        // the finder's knowledge, and the thread a clue the party may link points to
        writes: ["clues", "knowledge", "threads"],
        player: ({ e, data, seen }) => (seen(data.by) ? e.summary : null),
      },
    },
  ),
  // M14: a way between places. A public one's change is seen by those at either end; a hidden
  // one's by nobody (world/ways.ts).
  kind<Data>({
    command: "exit",
    action: "*",
    module: "core",
    gate: "build",
    writes: ["places"],
    parse: any,
    player: (s) =>
      s.data.gm !== true && s.witnessed(s.data.witnesses)
        ? gmReasonOut(s, exitSeen(s))
        : null,
  }),
  // M14: a place made secret: nobody sees it.
  kind({
    command: "hide",
    action: "*",
    module: "exploration",
    gate: "build",
    writes: ["places"],
    parse: any,
    player: hidden,
  }),
  // M14: a hidden way or a secret place found. Those there see it, and learn it (Sight.discovered).
  kind<Data>({
    command: "discover",
    action: "*",
    actors: (d) => idList(d.by),
    module: "exploration",
    gate: "play",
    writes: ["knowledge"],
    parse: any,
    player: (s) =>
      s.witnessed(s.data.witnesses)
        ? gmReasonOut(s, discoverSeen(s), s.data.by ?? s.lens.party[0])
        : null,
  }),
  // M14: the weather turns. Those under that sky see it (travel/sky.ts holds it over the world's).
  kind<Data>({
    command: "weather",
    action: "*",
    module: "exploration",
    gate: "play",
    writes: [],
    parse: any,
    player: (s) =>
      s.witnessed(s.data.witnesses) &&
      typeof s.data.text === "string" &&
      typeof s.data.travelPercent === "number"
        ? `The weather turns: ${s.data.text} (travel ${s.data.travelPercent}%)`
        : null,
  }),
  kind({
    command: "add",
    action: "*",
    module: "core",
    gate: "build",
    writes: [...ENTITIES, "config", "knowledge"],
    parse: any,
    player: hidden,
  }),
  ...actions(
    ["add", "approve"],
    {
      command: "rules",
      module: "core",
      gate: "build",
      writes: ["rule"],
      parse: any,
      player: hidden,
    },
    { approve: { player: summary } },
  ),
  ...actions(["seed", "pack", "routine", "resume"], {
    command: "world",
    module: "world",
    gate: "build",
    writes: [
      ...ENTITIES,
      "config",
      "calendar",
      "pack",
      "geography",
      "history",
      "markets",
      "atlas",
    ],
    parse: any,
    player: hidden,
  }),
  ...["move", "travel"].map((command) =>
    kind({
      command,
      action: "*",
      module: "core",
      gate: "play",
      writes: PASSING,
      parse: any,
      player: movedSeen,
      actors: (d) => idList(d.movers),
      visits: true,
      held: (d) => [...endedChanges(d), ...suppliesChanges(d)],
      meets: true,
      unrecorded: (d) => !Array.isArray(d.sights),
    }),
  ),
  ...actions(
    ["advance", "schedule", "cancel"],
    {
      command: "time",
      module: "core",
      gate: "play",
      writes: PASSING,
      parse: any,
      player: hidden,
    },
    {
      advance: { player: advanced, held: endedChanges, meets: true },
      // a public consequence is the party's, as its list (time schedule --list) is; a GM-only one is not
      schedule: { player: notGm },
      cancel: { player: notGm },
    },
  ),
  ...actions(
    ["start", "turn", "join", "leave", "end", "settings"],
    {
      command: "fight",
      module: "combat",
      gate: "play",
      writes: [],
      parse: any,
      player: ifWitnessed,
    },
    {
      // A new round may run the clock (combat.round): what passing time writes, and conditions ending.
      // Bringing back a combatant a check took out, then the same check again, is a re-roll.
      join: {
        held: joinEventChanges,
        handChange: true,
        player: (s) =>
          s.witnessed(s.data.witnesses)
            ? gmReasonOut(s, s.e.summary, s.data.id)
            : null,
      },
      start: {
        player: (s) =>
          s.witnessed(s.data.witnesses)
            ? gmReasonOut(
                s,
                s.e.summary,
                ...(Array.isArray(s.data.combatants) ? s.data.combatants : []),
              )
            : null,
      },
      // the durations in rounds the leaver held end with it, in the files it writes
      leave: {
        writes: ENTITIES,
        player: (s) =>
          s.witnessed(s.data.witnesses)
            ? gmReasonOut(s, withEnded(s), s.data.id)
            : null,
        held: endedChanges,
      },
      turn: {
        writes: PASSING,
        player: turnSeen,
        held: endedChanges,
        meets: true,
      },
      // The conditions that last rounds of the fight end with it. Its tally counts what each view saw.
      end: { writes: ENTITIES, player: fightEnd, held: endedChanges },
      // How fights go (bardo.json combat): setting the game up, not playing it, and nothing
      // happening in the story, so a roll repeated across it is a re-roll.
      settings: {
        writes: ["config"],
        gate: "build",
        player: summary,
        story: false,
      },
    },
  ),
  kind<Data>({
    command: "counter",
    action: "*",
    module: "core",
    gate: "creation",
    creation: (d, party) => d.set === true && mine(party)(d.id),
    writes: ENTITIES,
    parse: any,
    player: counterSeen,
    held: (d) => [...counterEventChanges(d), ...endedChanges(d)],
    handChange: true,
    unrecorded: (d) => !Array.isArray(d.present),
  }),
  kind<Data>({
    command: "condition",
    action: "*",
    module: "core",
    gate: "creation",
    // Closing or opening a container builds the scene, as adding it does (review m13 P2-4).
    creation: (d, party) => mine(party)(d.id) || d.container === true,
    // a reveal teaches its witnesses, in their knowledge files
    writes: [...ENTITIES, "knowledge"],
    parse: any,
    player: conditionSeen,
    held: conditionEventChanges,
    handChange: true,
  }),
  // Character creation by the campaign's rule: a party character's making is the party's. The
  // placing of its rolled values is a change of its facts, seen as a set's.
  ...actions<Data>(
    ["make", "assign"],
    {
      command: "create",
      module: "core",
      gate: "build",
      writes: [...ENTITIES, "config", "knowledge"],
      parse: any,
      player: summary,
    },
    {
      assign: {
        facts: factChangesOf,
        player: ({ data, witnessed, before }) =>
          witnessed(data.witnesses) &&
          typeof data.name === "string" &&
          typeof data.id === "string"
            ? openSummary(
                data.name,
                factChangesOf(data)
                  .map((c) => ({ ...c, before: before(data.id as string, c) }))
                  .filter((c) => c.before !== c.after),
              )
            : null,
      },
    },
  ),
  // M14: puzzles. What the party knows of one is facts of it (`puzzle:<id>#...`, witnessed by the
  // party characters there); a GM-only puzzle's events are in no player view. Writing a puzzle
  // prepares the story and builds; bringing it before the party, a hint, an answer and a solve play.
  ...actions<Data>(
    ["add", "reveal", "hint", "attempt", "solve"],
    {
      command: "puzzle",
      module: "puzzles",
      gate: "play",
      writes: [],
      parse: any,
      facts: factChangesOf,
      player: puzzleSeen,
    },
    {
      add: { gate: "build", story: false },
      reveal: { story: false },
      attempt: { writes: ["quests"], actors: (d) => idList(d.by) },
      solve: { writes: ["quests"] },
      "*": { writes: ["quests"] },
    },
  ),
  // M16: the agent overrules one thing the world did (sim/overrule.ts): the GM's alone, seen by nobody
  kind({
    command: "overrule",
    action: "*",
    module: "simulation",
    gate: "play",
    writes: [...ENTITIES, "chronicle"],
    parse: any,
    player: hidden,
  }),
  // M14: downtime, one event: the clock runs its span and each period's check is rolled, its cost
  // and results applied. A party character's is theirs and the party's; an NPC's is the GM's.
  kind<Data>({
    command: "downtime",
    action: "*",
    module: "downtime",
    gate: "play",
    writes: PASSING,
    parse: any,
    player: downtimeSeen,
    actors: (d) => (d.party === true ? idList(d.doers ?? d.who) : []),
    held: (d) => [...downtimeChanges(d), ...endedChanges(d)],
    meets: true,
  }),
  // An advance by the campaign's rule: a party character's level and counters are the party's,
  // an NPC's the GM's; its facts (stats, abilities) show to those there, as a set's.
  kind<Data>({
    command: "advance",
    action: "*",
    module: "core",
    gate: "play",
    writes: ENTITIES,
    parse: any,
    facts: factChangesOf,
    held: advanceCounters,
    player: advanceSeen,
  }),
  kind<Data>({
    command: "set",
    action: "*",
    module: "core",
    gate: "creation",
    // Character creation: facts of a party character, and the value and rarity of the starting
    // gear one of them carries (review m13 P2-4).
    creation: (d, party) =>
      mine(party)(d.id) ||
      (mine(party)(d.carrier) &&
        (Array.isArray(d.keys)
          ? d.keys
          : factChangesOf(d).map((c) => c.key)
        ).every((k) => typeof k === "string" && GEAR_KEYS.includes(k))),
    // a reveal teaches its witnesses, in their knowledge files
    writes: [...ENTITIES, "knowledge"],
    parse: any,
    facts: factChangesOf,
    // The open changes only, and only to those who saw them; a secret change shows to nobody.
    // Each from the value the view believed, never one it did not see (a --gm or unseen change);
    // a change to what the view believed already is none to it (review m7-fixes P3-A).
    player: ({ data, witnessed, before }) =>
      witnessed(data.witnesses) &&
      typeof data.name === "string" &&
      typeof data.id === "string"
        ? openSummary(
            data.name,
            factChangesOf(data)
              .map((c) => ({ ...c, before: before(data.id as string, c) }))
              .filter((c) => c.secret || c.before !== c.after),
          )
        : null,
  }),
  // A bond is a fact of its holder: only its open changes, to those who saw them, each from what
  // the view believed (as a set's); its reason when it is held by or toward the party's.
  kind<Data>({
    command: "bond",
    action: "*",
    module: "core",
    gate: "build",
    writes: [...ENTITIES],
    parse: any,
    facts: factChangesOf,
    player: ({ data, witnessed, before, lens }) => {
      if (!witnessed(data.witnesses) || typeof data.id !== "string")
        return null;
      const id = data.id;
      const toward = typeof data.toward === "string" ? data.toward : null;
      return bondLine(
        lens.display(id).name,
        toward === null ? "the party" : lens.display(toward).name,
        factChangesOf(data).map((c) => ({ ...c, before: before(id, c) })),
        typeof data.reason === "string" &&
          bondReasonPublic(id, toward, lens.party)
          ? data.reason
          : null,
      );
    },
  }),
  // Factions (the factions module). A faction added without --gm is one the party has heard of;
  // a membership is a fact of its member, shown as a set's is, from what the view believed.
  ...actions<Data>(
    ["add", "join", "leave"],
    {
      command: "faction",
      module: "factions",
      gate: "build",
      writes: [...ENTITIES],
      parse: any,
      player: hidden,
    },
    {
      add: {
        writes: ["factions"],
        player: ({ data, lens }) =>
          data.gm !== true && typeof data.id === "string"
            ? `${lens.display(data.id).name} is a faction the party has heard of`
            : null,
      },
      ...Object.fromEntries(
        (["join", "leave"] as const).map((action) => [
          action,
          {
            facts: factChangesOf,
            player: ({
              data,
              witnessed,
              before,
              lens,
            }: PlayerSummary<Data>) => {
              if (
                !witnessed(data.witnesses) ||
                typeof data.id !== "string" ||
                typeof data.faction !== "string"
              )
                return null;
              const id = data.id;
              const c = factChangesOf(data)[0];
              return c === undefined
                ? null
                : memberLine(
                    lens.display(id).name,
                    lens.display(data.faction).name,
                    before(id, c),
                    c.after,
                  );
            },
          },
        ]),
      ),
    },
  ),
  // Progress clocks, kept in the engine state. A clock's value is a fact of the clock: a public
  // clock's changes but a --gm one show to the party, from the value it believed; a GM clock is no
  // player view's at all.
  ...actions<Data>(
    ["add", "tick", "remove"],
    {
      command: "clock",
      module: "core",
      gate: "build",
      writes: [],
      parse: any,
      player: hidden,
    },
    {
      add: {
        story: false,
        facts: factChangesOf,
        player: ({ data }) =>
          data.gm === false &&
          typeof data.name === "string" &&
          typeof data.segments === "number"
            ? `Clock ${data.name}: ${clockValue(0, data.segments)}`
            : null,
      },
      tick: {
        gate: "play",
        facts: factChangesOf,
        player: ({ data, witnessed, before }) => {
          const c = factChangesOf(data)[0];
          if (
            c === undefined ||
            !witnessed(data.witnesses) ||
            typeof data.id !== "string" ||
            typeof data.name !== "string" ||
            typeof data.segments !== "number" ||
            typeof c.after !== "number"
          )
            return null;
          const was = before(data.id, c);
          return clockLine(
            data.name,
            typeof was === "number" ? was : null,
            c.after,
            data.segments,
          );
        },
      },
      remove: {
        story: false,
        player: ({ data }) =>
          data.gm === false && typeof data.name === "string"
            ? `Clock removed: ${data.name}`
            : null,
      },
    },
  ),
  // A profile is the GM's: a party character's is the party's to read, every other no player
  // view's. It is not something happening in the story.
  kind<Data>({
    command: "profile",
    action: "*",
    module: "core",
    gate: "build",
    writes: [...ENTITIES],
    parse: any,
    story: false,
    // its fields' names are no word a player view prints (a secret may be "goal")
    player: ({ data, lens }) =>
      data.party === true && typeof data.id === "string"
        ? `${lens.display(data.id).name}'s profile changed`
        : null,
  }),
  kind<Data>({
    command: "give",
    action: "*",
    actors: (d) => idList(d.from),
    module: "core",
    gate: "creation",
    // Character creation: a starting thing given to a party character, not by force. A starting
    // thing lies at a place or is a party character's already; never an NPC's. One lying nowhere
    // needs --force, which is not creation: it is added --at the character instead.
    // Into or out of a container, the one who holds it, or where it lies, stands for it.
    creation: (d, party) =>
      mine(party)(d.toHolder ?? d.to) &&
      d.forced !== true &&
      (d.fromKind === "place" || mine(party)(d.fromHolder ?? d.from)),
    // a part split off keeps what its holders knew of the stack
    writes: ["things", "knowledge"],
    parse: any,
    // and the durations in rounds a thing given away from the fight held, ended in it
    player: giveSeen,
    // a container the view did not perceive is named in no line of it
    unnamed: (s) => [
      ...(str(s.data.into) !== null && !s.witnessed(s.data.intoSeen)
        ? idList(s.data.to)
        : []),
    ],
    held: endedChanges,
    // a part split off a stack, unless it joined a stack already there
    derives: (d) => {
      const from = str(d.thing);
      const to = str(d.id);
      return from !== null && to !== null && from !== to && d.merged !== true
        ? { from, to }
        : null;
    },
  }),
  // A thing worn or held ready, or put away: those who perceive its wearer see it.
  ...actions<Data>(["equip", "unequip"], {
    command: "equip",
    module: "core",
    gate: "play",
    writes: ["things"],
    parse: any,
    player: equipSeen,
    actors: (d) => idList(d.who),
  }),
  // An item rolled on a table and made (the items module): a --gm one shows to no player view;
  // another to those who perceive the new thing, who learn its rarity and value.
  ...actions<Data>(["roll"], {
    command: "item",
    module: "items",
    gate: "play",
    writes: ["things"],
    parse: any,
    facts: factChangesOf,
    player: itemSeen,
    actors: (d) => idList(d.who),
  }),
  // Money and trade (the economy module): those who perceive the payer, the payee or the trader
  // see it; a party character's purse is the party's, an NPC's the GM's.
  kind<Data>({
    command: "pay",
    action: "*",
    actors: (d) => idList(d.from),
    module: "economy",
    gate: "play",
    writes: ["characters", "npcs"],
    parse: any,
    player: paySeen,
    unnamed: (s) => [
      ...(s.witnessed(s.data.payerSeen) ? [] : idList(s.data.from)),
      ...(s.witnessed(s.data.payeeSeen) ? [] : idList(s.data.to)),
    ],
    held: purseCounters,
  }),
  ...["buy", "sell"].map((command) =>
    kind<Data>({
      command,
      action: "*",
      actors: (d) => idList(d.who),
      module: "economy",
      gate: "play",
      writes: ENTITIES,
      parse: any,
      player: tradeSeen,
      held: purseCounters,
    }),
  ),
  kind<RecordData>({
    command: "record",
    action: "*",
    module: "core",
    gate: "play",
    writes: ["knowledge", "session-log"],
    parse: (d) => ({
      text: str(d.text),
      witnesses: d.witnesses,
      language: str(d.language),
      languageName: str(d.languageName),
      understood: d.understood,
      recognised: d.recognised,
    }),
    player: (s) =>
      !s.witnessed(s.data.witnesses)
        ? null
        : s.data.language === null
          ? s.data.text
          : s.witnessed(s.data.understood)
            ? `${s.data.text ?? ""} (in ${s.data.languageName ?? s.data.language})`
            : speechLost(s, s.data, "Someone spoke", []),
  }),
  kind({
    command: "learn",
    action: "*",
    module: "core",
    gate: "play",
    writes: ["knowledge"],
    parse: any,
    // The learner's own view reads what they learned. A view of several characters that holds
    // the learner (the party's) sees only that they learned or forgot something: it is private
    // learning, and still something happening to the party (review m10-fixes-5 P2-1).
    player: (s) =>
      !s.seen(s.data.who)
        ? null
        : s.lens.kind === "character"
          ? s.e.summary
          : `${nameIn(s)(String(s.data.who))} ${typeof s.data.forget === "string" ? "forgot" : "learned"} something.`,
    // --condition: the learner is told whether its holder has it
    held: learnEventChanges,
  }),
  // Play sessions: every player view sees one start and end, and the recap, which is theirs.
  ...actions<Data>(["start", "end"], {
    command: "session",
    module: "core",
    gate: "play",
    writes: ["play-sessions"],
    parse: any,
    player: summary,
    story: false,
  }),
  // A teller passes on what they believe: the listener and everyone there who can hear learn it.
  kind<Data>({
    command: "tell",
    action: "*",
    actors: (d) => idList(d.teller),
    module: "core",
    gate: "play",
    writes: ["knowledge"],
    parse: any,
    // the teller hears their own telling; in a language, only those who speak it follow it
    player: (s) =>
      !(s.seen(s.data.teller) || s.witnessed(s.data.witnesses))
        ? null
        : typeof s.data.language !== "string" ||
            s.seen(s.data.teller) ||
            s.witnessed(s.data.understood)
          ? gmReasonOut(s, s.e.summary, s.data.teller, s.data.listener)
          : speechLost(
              s,
              s.data,
              `${nameIn(s)(String(s.data.teller))} spoke to ${nameIn(s)(String(s.data.listener))}`,
              idList([s.data.teller, s.data.listener]),
            ),
  }),
  // The holder doubts a claim, or all a teller told them: their own views show it.
  kind<Data>({
    command: "distrust",
    action: "*",
    module: "core",
    gate: "play",
    writes: ["knowledge"],
    parse: any,
    player: ({ e, data, seen }) => (seen(data.holder) ? e.summary : null),
  }),
  kind<RollData>({
    command: "roll",
    action: "*",
    actors: (d) => idList([d.who, d.vs]),
    module: "core",
    gate: "creation",
    // A plain roll of raw dice, by nobody or a party character, with no check and nobody opposed.
    creation: (d, party) =>
      (d.check === undefined || d.check === null) &&
      (d.vs === undefined || d.vs === null) &&
      typeof d.expr === "string" &&
      RAW_DICE.test(d.expr) &&
      (d.who === undefined || d.who === null || mine(party)(d.who)),
    // A check's effects change the counters and conditions of its sides.
    writes: ["session-log", ...ENTITIES],
    parse: (d) => ({
      who: d.who,
      vs: d.vs,
      target: d.target,
      check: d.check,
      expr: d.expr,
      gm: d.gm,
    }),
    // A GM-only roll (--gm) shows to no player view, whoever rolled it or was its target. A
    // check shows to its sides and to those who stood where they were (`seen`). A plain roll
    // forced out of its target's reach (`far`) is the GM's to the target's views.
    player: (s) =>
      s.data.gm !== true &&
      (s.seen(s.data.who) ||
        s.seen(s.data.vs) ||
        (s.e.data.far !== true && s.seen(s.data.target)) ||
        s.witnessed(s.e.data.seen))
        ? checkSeen(s)
        : null,
    unnamed: unnamedSides,
    story: false,
    held: (d) => [...rollEventChanges(d), ...endedChanges(d)],
  }),
  ...actions<Data>(
    ["add", "roll"],
    {
      command: "table",
      module: "core",
      gate: "build",
      writes: ["table"],
      parse: any,
      player: hidden,
    },
    {
      // Rolling on a table plays, except as character creation: for a party character, not GM-only.
      roll: {
        gate: "creation",
        creation: (d, party) => d.gm !== true && mine(party)(d.who),
        writes: [],
        // Like a roll: a GM-only one shows to no player view; another to those who saw it (`seen`:
        // its roller and who perceived them), without the GM's reason when it is about no party character.
        player: (s) =>
          s.data.gm !== true && (s.seen(s.data.who) || s.witnessed(s.data.seen))
            ? gmReasonOut(s, s.e.summary, s.data.who)
            : null,
        actors: (d) => idList(d.who),
        story: false,
      },
    },
  ),
  kind<Data>({
    command: "oracle",
    action: "*",
    module: "oracle",
    gate: "play",
    writes: [],
    parse: any,
    // An answer is the table's: every player view sees it, unless it was asked with --gm.
    player: ({ e, data }) => (data.gm !== true ? e.summary : null),
    story: false,
  }),
  kind({
    command: "undo",
    action: "*",
    module: "core",
    gate: "build",
    writes: "*",
    parse: any,
    player: ({ e, shown }) => {
      const s = shown(e.undoes);
      return s === null ? null : `Undid event ${e.undoes}: ${s}`;
    },
    story: false,
    // undo may take the upgrade itself back
    upgradesFirst: false,
  }),
  ...["accept", "repair"].map((command) =>
    kind({
      command,
      action: "*",
      module: "core",
      gate: "build",
      writes: "*",
      parse: any,
      player: hidden,
      story: false,
    }),
  ),
];

const BY_KEY = new Map(EVENT_SPECS.map((k) => [`${k.command}/${k.action}`, k]));

/** The kind of an event: its command and action, else its command's "*"; null for a command Bardo does not know. */
export function eventSpecOf(e: {
  readonly command: string;
  readonly data: Data;
}): EventSpec | null {
  const action = isRecord(e.data) ? e.data.action : undefined;
  return (
    (typeof action === "string"
      ? BY_KEY.get(`${e.command}/${action}`)
      : undefined) ??
    BY_KEY.get(`${e.command}/*`) ??
    null
  );
}

/** Whether an event of this kind may write a file of this file kind. */
export const specWrites = (k: EventSpec, fileKind: string | null) =>
  k.writes === "*" || (fileKind !== null && k.writes.includes(fileKind));

/** Whether an event is something happening in the story, between which a repeated roll is new. */
export const isStoryEvent = (e: {
  readonly command: string;
  readonly data: Data;
}) => eventSpecOf(e)?.story !== false;
