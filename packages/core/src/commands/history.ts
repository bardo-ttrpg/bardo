import type { Warning } from "../errors.ts";
import { type FightLog, fightLog, viewCount } from "../fight/viewCount.ts";
import type { Claim } from "../knowledge/knowledge.ts";
import {
  type DiceLine,
  type EventLine,
  type RollLine,
  rerollBetween,
  rerollsOf,
  type ShownSides,
  undoneSeqs,
  voidedRolls,
} from "../log/events.ts";
import { rollPerceives, SOMEONE } from "../log/perceived.ts";
import { eventSpecOf } from "../log/registry.ts";
import { clockLine, tickChange, tickedOf } from "../story/clocks.ts";
import {
  believedCounter,
  type HeldHistory,
  heldHistory,
  knewBefore,
} from "../views/held.ts";
import type { Lens } from "../views/lens.ts";
import { type Beliefs, beliefsOf, believedBefore } from "./set.ts";

/** The log a view reads one event against: every event by number, and the view's beliefs. */
export interface EventContext {
  readonly bySeq: ReadonlyMap<number, EventLine>;
  readonly beliefs: Beliefs;
  readonly held: HeldHistory;
  /** The log as a view's count of a fight reads it (fight/viewCount.ts). */
  readonly fights: FightLog;
}

/** The context of `events`, for a view whose viewers hold `claims`. */
export const eventContext = (
  events: readonly EventLine[],
  claims: readonly Claim[],
): EventContext => ({
  bySeq: new Map(events.map((e) => [e.seq, e])),
  beliefs: beliefsOf(events, claims),
  held: heldHistory(events),
  fights: fightLog(events),
});

/**
 * A roll's people as its line shows them to `lens`: who rolled and against whom (`someone` for
 * one none of its viewers perceived as it was made, null for the GM's own dice), and whom it is
 * about (null where it has none, or none of its viewers perceived them: rollPerceives), named as
 * the view knows them now. What the view knew before the roll or learns after it never changes
 * whom the line names.
 */
export function rollShows(lens: Lens, e: EventLine): ShownSides {
  const { who, vs, target, targetName } = e.data;
  // a table's roll is seen only where its roller is
  const side = (id: unknown) =>
    typeof id !== "string"
      ? null
      : e.command !== "roll"
        ? id
        : lens.kind === "gm" || rollPerceives(e.data, lens.viewers, id)
          ? lens.redact(id)
          : SOMEONE;
  const about =
    e.command === "roll" &&
    typeof target === "string" &&
    typeof targetName === "string" &&
    (lens.kind === "gm" || rollPerceives(e.data, lens.viewers, target))
      ? lens.redact(targetName)
      : null;
  return { who: side(who), vs: side(vs), target: about };
}

/**
 * An event as a view shows it: the command its line is labelled with and its summary. `standIn`:
 * the view perceives something of it but not its cause, so the line is built from what it
 * perceives alone (registry StandIn), and nothing else of the event (its command, data, ids or
 * rolls) may reach that view; `names` are what the line names.
 */
export interface ShownEvent {
  readonly command: string;
  readonly summary: string;
  readonly standIn: boolean;
  readonly names: readonly string[];
  /** What the event names that its line leaves out (EventSpec.unnamed): the view learns none of it. */
  readonly unnamed: readonly string[];
  /** What the line makes known, as its sight records it (named.ts lineNames reads it first). */
  readonly known?: readonly string[];
}

/** Whether `lens` may see event `e`, and the summary it sees. Null: hidden. */
export const eventFor = (
  lens: Lens,
  e: EventLine,
  context: EventContext,
  depth = 0,
): string | null => shownEvent(lens, e, context, depth)?.summary ?? null;

/** Whether `lens` may see event `e`, and how it shows it (ShownEvent). Null: hidden. */
export function shownEvent(
  lens: Lens,
  e: EventLine,
  context: EventContext,
  depth = 0,
): ShownEvent | null {
  const { bySeq } = context;
  const fired = firedOf(e);
  if (lens.kind === "gm")
    return {
      command: e.command,
      summary: [
        e.summary,
        ...fired.map((f) => `${f.id}${f.gm ? " [GM]" : ""}: ${firedText(f)}`),
        ...tickedOf(e.data).map(
          (t) =>
            `${clockLine(t.name, t.before, t.after, t.segments) ?? t.name}${t.gm ? " [GM]" : ""}`,
        ),
      ].join(" | "),
      standIn: false,
      names: [],
      unnamed: [],
    };
  const seen = (id: unknown) =>
    typeof id === "string" && lens.viewers.includes(id);
  const witnessed = (w: unknown) => Array.isArray(w) && w.some(seen);
  const kind = eventSpecOf(e);
  const data = kind?.parse(e.data) ?? null;
  const s =
    kind === null || data === null
      ? null
      : {
          e,
          data,
          lens,
          seen,
          witnessed,
          shown: (seq: number | null) => {
            const target = seq === null ? undefined : bySeq.get(seq);
            return target && depth < 8
              ? eventFor(lens, target, context, depth + 1)
              : null;
          },
          before: (id: string, c: Parameters<typeof believedBefore>[3]) =>
            believedBefore(context.beliefs, lens.viewers, id, c, e.seq),
          knew: knewBefore(context.held, lens.viewers, e.seq),
          counterBefore: (
            holder: string,
            counter: string,
            truth: number | null,
          ) => believedCounter(context.held, holder, counter, truth, e.seq),
          fightCount: () => viewCount(context.fights, lens.viewers, e.seq),
        };
  const summary = kind === null || s === null ? null : kind.player(s);
  const shownFired = fired
    .filter((f) => !f.gm && witnessed(f.witnesses))
    .map((f) => `${f.id}: ${firedText(f)}`);
  // the progress clocks the clock passing ticked, as the view believed them before (a public
  // clock's; a GM clock's is no player view's)
  const shownTicks = tickedOf(e.data)
    .filter((t) => !t.gm && witnessed(t.witnesses))
    .flatMap(
      (t) =>
        clockLine(
          t.name,
          believedBefore(
            context.beliefs,
            lens.viewers,
            t.id,
            tickChange(t),
            e.seq,
          ) as number | null,
          t.after,
          t.segments,
        ) ?? [],
    );
  const line =
    typeof summary === "string" ? summary : (summary?.summary ?? null);
  const parts = [
    ...(line === null ? [] : [line]),
    ...shownFired,
    ...shownTicks,
  ];
  if (parts.length === 0) return null;
  // what fired alone, of an event the view saw nothing else of, is time passing to it
  const standIn =
    summary !== null && typeof summary !== "string"
      ? summary
      : line === null
        ? { command: "time", names: [] }
        : null;
  return {
    command: standIn?.command ?? e.command,
    summary: lens.redact(parts.join(" | ")),
    standIn: standIn !== null,
    names: standIn?.names ?? [],
    unnamed:
      line !== null && kind !== null && s !== null
        ? (kind.unnamed?.(s) ?? [])
        : [],
  };
}

/** Whom a roll is about, as its event's line names them to `lens` (rollShows): on the event's own roll. */
export const aboutOf = (
  lens: Lens,
  r: Pick<RollLine, "id" | "seq">,
  context: EventContext,
): { readonly target?: string } => {
  const e = context.bySeq.get(r.seq);
  const target =
    e === undefined || e.data.roll !== r.id ? null : rollShows(lens, e).target;
  return target === null ? {} : { target };
};

/** What fired, as a line says it: a sum of a recurring one's times says how many. */
const firedText = (f: {
  readonly text: string;
  readonly summedtimes?: unknown;
}) =>
  typeof f.summedtimes === "number"
    ? `${f.text} (${f.summedtimes} times)`
    : f.text;

export function firedOf(e: EventLine) {
  const f = e.data.fired;
  if (!Array.isArray(f)) return [];
  return f.filter(
    (
      x,
    ): x is {
      id: string;
      text: string;
      gm: boolean;
      witnesses: unknown;
      place?: unknown;
    } =>
      typeof x === "object" &&
      x !== null &&
      typeof x.id === "string" &&
      typeof x.text === "string" &&
      typeof x.gm === "boolean",
  );
}
