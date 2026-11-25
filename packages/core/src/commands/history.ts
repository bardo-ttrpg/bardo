import type { Warning } from "../errors.ts";
import { type FightLog, fightLog, viewCount } from "../fight/viewCount.ts";
import type { Claim } from "../knowledge/knowledge.ts";
import {
  type DiceLine,
  type EventLine,
  forcedRollSeqs,
  type RerollView,
  type RollLine,
  rerollBetween,
  rerollsOf,
  type ShownSides,
  undoneSeqs,
  voidedRolls,
} from "../log/events.ts";
import { rollPerceives, SOMEONE } from "../log/perceived.ts";
import { eventSpecOf } from "../log/registry.ts";
import { playerHistory } from "../playerView/history.ts";
import { legacyPerceiver, sightLog, viewerOfLens } from "../sight/perceive.ts";
import { resolveNames, type Sight, storedSight } from "../sight/sight.ts";
import {
  believedCounter,
  type HeldHistory,
  heldHistory,
  knewBefore,
} from "../views/held.ts";
import { HIDDEN, type Lens } from "../views/lens.ts";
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

/** A stored sight as `lens` reads it: its names resolved as the view knows them now. */
export const shownOfSight = (
  s: Sight,
  lens: Lens,
  line: string,
): ShownEvent => {
  const known = s.names.map((n) => n.id);
  return {
    command: s.command,
    summary: lens.redact(resolveNames(line, (id) => lens.display(id).name)),
    standIn: s.standIn === true,
    names: s.standIn === true ? known : [],
    unnamed: [],
    known,
  };
};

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
        ...fired.map((f) => `${f.id}${f.gm ? " [GM]" : ""}: ${f.text}`),
      ].join(" | "),
      standIn: false,
      names: [],
      unnamed: [],
    };
  const stored = storedSight(e, viewerOfLens(lens), lens.party);
  if (stored !== undefined)
    return stored === null || stored.line === null
      ? null
      : shownOfSight(stored, lens, stored.line);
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
    .map((f) => `${f.id}: ${f.text}`);
  const line =
    typeof summary === "string" ? summary : (summary?.summary ?? null);
  const parts = [...(line === null ? [] : [line]), ...shownFired];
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

/**
 * How `lens` reads the log wherever it judges whether something happened (re-rolls, stall
 * counts, undo): a player view by the events it shows (eventFor), never by a list of what hides one.
 */
export const rerollView = (lens: Lens, context: EventContext): RerollView =>
  lens.kind === "gm"
    ? { gm: true }
    : {
        gm: false,
        shows: (e) => eventFor(lens, e, context) !== null,
        party: lens.party,
        redact: (t) => lens.redact(t),
        sides: (seq) => {
          const e = context.bySeq.get(seq);
          return e === undefined ? null : rollShows(lens, e);
        },
        // a counter from the value the party believed, as its lines word it (a party character's
        // own, or a thing one of them carries); a secret one reads none
        counterBefore: (holder, key, truth, seq) =>
          lens.hides(holder, key)
            ? "hidden"
            : believedCounter(context.held, holder, key, truth, seq),
      };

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

function firedOf(e: EventLine) {
  const f = e.data.fired;
  if (!Array.isArray(f)) return [];
  return f.filter(
    (x): x is { id: string; text: string; gm: boolean; witnesses: unknown } =>
      typeof x === "object" &&
      x !== null &&
      typeof x.id === "string" &&
      typeof x.text === "string" &&
      typeof x.gm === "boolean",
  );
}

export function historyView(
  events: readonly EventLine[],
  dice: readonly DiceLine[],
  opts: {
    readonly limit: number;
    readonly rolls: boolean;
    readonly lens: Lens;
    /** The viewers' knowledge claims, for what they believed of a changed fact (none when absent). */
    readonly claims?: readonly Claim[];
  },
) {
  const { lens } = opts;
  if (lens.kind !== "gm") {
    let built: EventContext | undefined;
    const context = () => {
      built ??= eventContext(events, opts.claims ?? []);
      return built;
    };
    const legacy = legacyPerceiver(lens, context, { events, dice });
    return playerHistory(
      sightLog(events, viewerOfLens(lens), lens.party, legacy),
      lens,
      { limit: opts.limit, rolls: opts.rolls, view: lens.kind },
    );
  }
  return historyViewBefore(events, dice, opts);
}

/**
 * History as every view read it before sights (the GM's view still does): kept while the player
 * views move onto sights, so the differential test can compare the two.
 */
export function historyViewBefore(
  events: readonly EventLine[],
  dice: readonly DiceLine[],
  opts: {
    readonly limit: number;
    readonly rolls: boolean;
    readonly lens: Lens;
    /** The viewers' knowledge claims, for what they believed of a changed fact (none when absent). */
    readonly claims?: readonly Claim[];
  },
) {
  const { lens } = opts;
  const undone = undoneSeqs(events);
  const voided = voidedRolls(dice);
  const context = eventContext(events, opts.claims ?? []);
  const found = rerollsOf(dice, events, rerollView(lens, context));
  const rerolls = new Map([...found].map(([id, r]) => [id, r.of]));
  const warnings: Warning[] = [];
  const flag = (roll: string, of: string, seq: number) => {
    const r = found.get(roll);
    warnings.push({
      code: "REROLL",
      message: `Roll ${roll} (event ${seq}) repeats ${of} ${r ? rerollBetween(r) : "with nothing happening in between"}.`,
    });
  };
  if (opts.rolls) {
    const rolls = dice.filter(
      (d): d is RollLine =>
        d.type === "roll" &&
        (lens.kind === "gm" ||
          (d.gm !== true && d.who !== null && lens.viewers.includes(d.who))),
    );
    const forced = forcedRollSeqs(events);
    const shown = rolls.slice(-opts.limit).map((r) => ({
      ...aboutOf(lens, r, context),
      id: r.id,
      seq: r.seq,
      ts: r.ts,
      expr: r.expr,
      total:
        lens.kind !== "gm" &&
        (r.secretStat === true ||
          r.terms.some(
            (t) =>
              t.kind === "stat" && r.who !== null && lens.hides(r.who, t.name),
          ))
          ? HIDDEN
          : r.total,
      who: r.who,
      ...(lens.kind !== "gm" && forced.has(r.seq)
        ? { reason: null, forced: true }
        : { reason: r.reason === null ? null : lens.redact(r.reason) }),
      ...(r.label === undefined ? {} : { label: lens.redact(r.label) }),
      check: r.check,
      ...(r.gm ? { gm: true } : {}),
      ...(r.table === undefined ? {} : { tableId: r.table }),
      ...(r.entry === undefined ? {} : { pickText: lens.redact(r.entry) }),
      ...(r.effect === undefined ? {} : { effect: lens.redact(r.effect) }),
      ...(r.mod === undefined || r.modReason === undefined
        ? {}
        : { mod: r.mod, modReason: lens.redact(r.modReason) }),
      voided: voided.has(r.id),
      rerollOf: rerolls.get(r.id) ?? null,
    }));
    for (const r of shown) if (r.rerollOf) flag(r.id, r.rerollOf, r.seq);
    return {
      data: { view: lens.view, rolls: shown, total: rolls.length },
      warnings,
    };
  }
  const visible = events.flatMap((e) => {
    const line = shownEvent(lens, e, context);
    return line === null ? [] : [{ e, line }];
  });
  const shown = visible.slice(-opts.limit).map(({ e, line }) => {
    // a stand-in line carries none of its event's rolls
    const rolls = line.standIn ? [] : e.rolls;
    const repeated = rolls.find((r) => rerolls.has(r));
    const rerollOf = repeated ? (rerolls.get(repeated) ?? null) : null;
    if (repeated && rerollOf) flag(repeated, rerollOf, e.seq);
    return {
      seq: e.seq,
      id: e.id,
      ts: e.ts,
      command: line.command,
      summary: line.summary,
      undone: undone.has(e.seq),
      rolls,
      rerollOf,
    };
  });
  return {
    data: { view: lens.view, events: shown, total: visible.length },
    warnings,
  };
}
