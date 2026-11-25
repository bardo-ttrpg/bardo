import { type FileWrite, isRemoval } from "../commands/plan.ts";
import {
  type EntityHeader,
  parseEntityFile,
  serializeEntityFile,
} from "../entity/entityFile.ts";
import type { EngineState, Fight, Mask, Timer, Told } from "../state.ts";
import type { Lens } from "../views/lens.ts";
import { perceivers, presentAt } from "../world/perception.ts";
import { standingAt } from "../world/whereabouts.ts";
import type { Entity } from "../world.ts";
import type { CalendarDef } from "./calendar.ts";
import { formatDuration } from "./duration.ts";
import {
  type Ends,
  endOf,
  maskOf,
  sameLayer,
  shownConditions,
  truthLayer,
} from "./masks.ts";

export const timerOf = (
  timers: readonly Timer[] | undefined,
  holder: string,
  condition: string,
): Timer | null =>
  (timers ?? []).find(
    (t) => t.holder === holder && t.condition === condition,
  ) ?? null;

/** A condition that ended by itself: who held it, and which. */
export interface Ended {
  readonly holder: string;
  readonly condition: string;
  /** It ended in the truth only: a --gm change had left the party's world otherwise (time/masks.ts), so no player view sees it. */
  readonly gm?: true;
  /** It ended in the party's world only: its end there came, the truth's did not. */
  readonly shown?: true;
  /**
   * The time learn --condition told its learners ran out: it ends for them alone, whatever the
   * truth or the party's world holds (state.ts Told).
   */
  readonly told?: true;
  readonly learners?: readonly string[];
  /**
   * Why it ended, when not because its time ran out: its holder stopped taking part in the
   * fight (`out`, fight/roundsHolder.ts outOfFight), or the fight ended (`end`).
   */
  readonly cause?: EndCause;
}

/** Why a duration ended other than by running out: see Ended.cause. */
export type EndCause = "out" | "end";
/** Whether a timer, a mask or a told time is due, and, when not by running out, why. */
export type Due = (t: Ends & { readonly holder: string }) => boolean | EndCause;

/**
 * The files of `changes` with each entity's header edited by `edit`: an entity a change already
 * writes is edited from that text, any other from its file. An edit that returns null leaves it.
 */
export function withHeaderEdits(
  changes: readonly FileWrite[],
  entities: ReadonlyMap<string, Entity>,
  ids: readonly string[],
  edit: (h: EntityHeader) => EntityHeader | null,
): FileWrite[] {
  const out = [...changes];
  for (const id of ids) {
    const e = entities.get(id);
    if (!e) continue;
    const at = out.findIndex((c) => c.path === e.path);
    const prior = at >= 0 ? out[at] : undefined;
    if (prior && isRemoval(prior)) continue;
    const current = prior
      ? parseEntityFile(prior.content)
      : { header: e.header, body: e.body };
    if (!current.header) continue;
    const next = edit(current.header);
    if (next === null) continue;
    const write = {
      path: e.path,
      content: serializeEntityFile(next, current.body),
    };
    if (at >= 0) out[at] = write;
    else out.push(write);
  }
  return out;
}

/**
 * Ends the conditions whose timers say so, on top of `changes`: each holder loses the condition
 * (one it no longer holds is skipped). Returns the files and what ended, in timer order.
 */
function endConditions(
  ending: readonly Timer[],
  entities: ReadonlyMap<string, Entity>,
  changes: readonly FileWrite[],
): { changes: FileWrite[]; ended: Ended[] } {
  const ended: Ended[] = [];
  let out = [...changes];
  for (const t of ending) {
    let held = false;
    out = withHeaderEdits(out, entities, [t.holder], (h) => {
      if (!h.conditions.includes(t.condition)) return null;
      held = true;
      return {
        ...h,
        conditions: h.conditions.filter((c) => c !== t.condition),
      };
    });
    if (held) ended.push({ holder: t.holder, condition: t.condition });
  }
  return { changes: out, ended };
}

/**
 * Ends what is due by `due` in both worlds (time/masks.ts), on top of `changes`: the truth's
 * timers end their conditions in the files, the masks' end them in the party's world. An end in
 * the truth of a condition a --gm change masks is the GM's (`gm`); an end in the party's world
 * alone changes no file (`shown`). Masks that come to agree with the truth go. What ended is in
 * holder and condition order, the same whatever order the timers were set in.
 */
export function endTimed(
  engine: Pick<EngineState, "timers" | "masks" | "told">,
  due: Due,
  entities: ReadonlyMap<string, Entity>,
  changes: readonly FileWrite[],
): {
  changes: FileWrite[];
  ended: Ended[];
  timers: Timer[];
  masks: Mask[];
  told: Told[];
} {
  const timers = engine.timers ?? [];
  const truth = endConditions(timers.filter(due), entities, changes);
  const keep = timers.filter((t) => !due(t));
  const masks = engine.masks ?? [];
  const causeOf = (t: Ends & { readonly holder: string }) => {
    const d = due(t);
    return typeof d === "string" ? { cause: d } : {};
  };
  const timerCause = (e: Ended) => {
    const t = timers.find(
      (x) => x.holder === e.holder && x.condition === e.condition && due(x),
    );
    return t ? causeOf(t) : {};
  };
  const ended: Ended[] = truth.ended.map((e) => ({
    ...e,
    ...timerCause(e),
    ...(maskOf(masks, e.holder, e.condition) ? { gm: true as const } : {}),
  }));
  const ends = (m: Mask) => m.held && endOf(m) !== null && due(m) !== false;
  for (const m of masks)
    if (ends(m))
      ended.push({
        holder: m.holder,
        condition: m.condition,
        shown: true,
        ...causeOf(m),
      });
  const told = engine.told ?? [];
  for (const t of told)
    if (due(t))
      ended.push({
        holder: t.holder,
        condition: t.condition,
        told: true,
        learners: t.learners,
        ...causeOf(t),
      });
  // an end in the party's world writes its holder's file, as an end in the truth does: undo then
  // names the same files whatever the truth was
  const changed = withHeaderEdits(
    truth.changes,
    entities,
    ended.filter((e) => e.shown).map((e) => e.holder),
    (h) => h,
  );
  const after = entitiesAfter(entities, changed);
  const left = masks
    .map(
      (m): Mask =>
        ends(m) ? { holder: m.holder, condition: m.condition, held: false } : m,
    )
    .filter(
      (m) =>
        !sameLayer(
          { held: m.held, end: endOf(m) },
          truthLayer(
            after.get(m.holder)?.header.conditions ?? [],
            keep,
            m.holder,
            m.condition,
          ),
        ),
    );
  const order = (e: Ended) =>
    `${e.holder}\u0000${e.condition}\u0000${e.shown ? 1 : 0}${e.told ? 1 : 0}`;
  ended.sort((a, b) =>
    order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0,
  );
  return {
    changes: changed,
    ended,
    timers: keep,
    masks: left,
    told: told.filter((t) => !due(t)),
  };
}

/**
 * Due for the durations in rounds that `holders` hold: a duration in rounds belongs to the fight,
 * so it ends when its holder leaves it (fight leave, a defeat), as all of them end with the fight.
 */
export const roundsHeldBy =
  (holders: ReadonlySet<string>) => (t: Ends & { readonly holder: string }) =>
    t.round !== undefined && holders.has(t.holder);

/** Due when the clock reaches `to`, and (with a round) when that round of the fight begins; `round` null: the fight ends. */
export const endsBy = (to: number | null, round?: number | null) => (t: Ends) =>
  (to !== null && t.minute !== undefined && t.minute <= to) ||
  (round !== undefined &&
    t.round !== undefined &&
    (round === null || t.round <= round));

/** How much longer a timed condition lasts, as text: "2 rounds", "1h30m"; null for none. */
export function timeLeft(
  t: Timer | null,
  clock: number,
  fight: Fight | null,
  minutesPerDay: number,
): string | null {
  if (t === null) return null;
  if (t.round !== undefined) {
    const n = Math.max(1, t.round - (fight?.round ?? t.round - 1));
    return `${n} round${n === 1 ? "" : "s"}`;
  }
  return formatDuration(
    Math.max(0, (t.minute ?? clock) - clock),
    minutesPerDay,
  );
}

/** A condition that ended, and who saw it end. */
export interface EndedSeen extends Ended {
  readonly witnesses: readonly string[];
}

/** The entities as an event leaves them: those its files write, read from the new text. */
export function entitiesAfter(
  entities: ReadonlyMap<string, Entity>,
  changes: readonly FileWrite[],
): Map<string, Entity> {
  const out = new Map(entities);
  for (const [id, e] of entities) {
    const c = changes.find((x) => x.path === e.path);
    if (!c || isRemoval(c)) continue;
    const parsed = parseEntityFile(c.content);
    if (parsed.header) out.set(id, { ...e, header: parsed.header });
  }
  return out;
}

/**
 * Who saw each condition end: whoever is where its holder is once the event is done (its files
 * written, at `minute`), and the holder.
 */
export function endedWitnessed(
  ended: readonly Ended[],
  entities: ReadonlyMap<string, Entity>,
  changes: readonly FileWrite[],
  calendar: CalendarDef | null,
  minute: number,
  party: readonly string[],
): EndedSeen[] {
  if (ended.length === 0) return [];
  const after = entitiesAfter(entities, changes);
  const seen = ended.map((x) => {
    const e = after.get(x.holder);
    return {
      ...x,
      witnesses: x.told
        ? [...(x.learners ?? [])]
        : e && !x.gm
          ? presentAt(e, after, calendar, minute, party)
          : [],
    };
  });
  // a learner who sees the end itself needs no told end of it
  const sawEnd = (x: EndedSeen, w: string) =>
    seen.some(
      (y) =>
        !y.told &&
        y.holder === x.holder &&
        y.condition === x.condition &&
        y.witnesses.includes(w),
    );
  return seen
    .map((x) =>
      x.told
        ? { ...x, witnesses: x.witnesses.filter((w) => !sawEnd(x, w)) }
        : x,
    )
    .filter((x) => !x.told || x.witnesses.length > 0);
}

/** What arrivals let the party see: someone's conditions as they stood, and the party members who saw them. */
export interface Met {
  readonly holder: string;
  readonly conditions: readonly string[];
  readonly witnesses: readonly string[];
}

/**
 * Who met whom in an event: each party member who came to perceive someone (or something) they
 * did not perceive before it (world/perception.ts), whoever of them moved, sees that one's
 * conditions as the event leaves them, in the party's world (time/masks.ts): a --gm change shows
 * to nobody this way either. Those who travel together learn nothing of each other by it, and
 * nobody meets what is in an NPC's pack or inside something lying at a place.
 */
export function metOnArrival(
  entities: ReadonlyMap<string, Entity>,
  changes: readonly FileWrite[],
  calendar: CalendarDef | null,
  from: number,
  to: number,
  party: readonly string[],
  masks: readonly Mask[] | undefined,
): Met[] {
  const before = standingAt(entities, calendar, from);
  const after = standingAt(entitiesAfter(entities, changes), calendar, to);
  const out: Met[] = [];
  for (const [id, e] of [...after].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const now = perceivers(e, after, party);
    if (!party.some((p) => p !== id && now.includes(p))) continue;
    const was = before.get(id);
    const then = was === undefined ? [] : perceivers(was, before, party);
    const witnesses = party.filter(
      (p) => p !== id && now.includes(p) && !then.includes(p),
    );
    if (witnesses.length)
      out.push({
        holder: id,
        conditions: shownConditions(id, e.header.conditions, masks),
        witnesses,
      });
  }
  return out;
}

/** What an event stores about the conditions that ended in it, and who saw each end. */
export const endedData = (ended: readonly EndedSeen[]) =>
  ended.map((e) => ({
    holder: e.holder,
    condition: e.condition,
    witnesses: e.witnesses,
    ...(e.gm ? { gm: true } : {}),
    ...(e.shown ? { shown: true } : {}),
    ...(e.told ? { told: true } : {}),
  }));

/**
 * The conditions that ended, as a view names their holders: for a player view, only those it
 * knew of (`knew`, just before the event) and saw end, one of its viewers there; of a told
 * time's end, only one that was its latest news.
 */
export const endedView = (
  ended: readonly (Ended & { readonly witnesses?: readonly string[] })[],
  lens: Lens,
  knew: (
    holder: string,
    condition: string,
    toldTo?: readonly string[],
  ) => boolean = () => true,
) =>
  ended
    .filter((e) =>
      lens.kind === "gm"
        ? !e.shown && !e.told
        : !e.gm &&
          knew(
            e.holder,
            e.condition,
            e.told ? (e.witnesses ?? []) : undefined,
          ) &&
          (e.witnesses ?? []).some((w) => lens.viewers.includes(w)),
    )
    // a told end and the truth's own, each seen by one of the viewers, are one end to the view
    .filter(
      (e, i, all) =>
        all.findIndex(
          (x) => x.holder === e.holder && x.condition === e.condition,
        ) === i,
    )
    .map((e) => ({
      who: lens.display(e.holder),
      condition: e.condition,
      ...(e.cause ? { cause: e.cause } : {}),
    }));
export type EndedView = ReturnType<typeof endedView>;

/** "; Gob is no longer bleeding" for an event's summary, or "" when nothing ended. */
export const endedSummary = (
  ended: readonly Ended[],
  nameOf: (id: string) => string,
) =>
  ended
    .filter((e) => !e.told)
    .map(
      (e) =>
        `; ${e.shown ? "as the party's world has it, " : ""}${nameOf(e.holder)} is no longer ${e.condition}`,
    )
    .join("");
