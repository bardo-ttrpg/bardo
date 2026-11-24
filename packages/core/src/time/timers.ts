import { type FileWrite, isRemoval } from "../commands/plan.ts";
import { presentAt } from "../commands/set.ts";
import {
  type EntityHeader,
  parseEntityFile,
  serializeEntityFile,
} from "../entity/entityFile.ts";
import type { EngineState, Fight, Timer } from "../state.ts";
import type { Lens } from "../views/lens.ts";
import type { Entity } from "../world.ts";
import type { CalendarDef } from "./calendar.ts";
import { formatDuration } from "./duration.ts";

const sameTimer = (a: Pick<Timer, "holder" | "condition">) => (b: Timer) =>
  a.holder === b.holder && a.condition === b.condition;

/** The timers with this condition's timer set (replacing any it had). */
export const setTimer = (timers: readonly Timer[], t: Timer): Timer[] => [
  ...timers.filter((x) => !sameTimer(t)(x)),
  t,
];

/** The timers without this condition's timer. */
export const dropTimer = (
  timers: readonly Timer[],
  holder: string,
  condition: string,
): Timer[] => timers.filter((x) => !sameTimer({ holder, condition })(x));

export const timerOf = (
  timers: readonly Timer[] | undefined,
  holder: string,
  condition: string,
): Timer | null =>
  (timers ?? []).find(sameTimer({ holder, condition })) ?? null;

/** A condition that ended by itself: who held it, and which. */
export interface Ended {
  readonly holder: string;
  readonly condition: string;
}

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
export function endConditions(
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

/** The clock timers that end by minute `to`, and the timers left. */
export const clockEnding = (
  timers: readonly Timer[] | undefined,
  to: number,
) => ({
  ending: (timers ?? []).filter(
    (t) => t.minute !== undefined && t.minute <= to,
  ),
  keep: (timers ?? []).filter(
    (t) => !(t.minute !== undefined && t.minute <= to),
  ),
});

/** The round timers that end when round `round` begins (or, with null, when the fight ends). */
export const roundEnding = (
  timers: readonly Timer[] | undefined,
  round: number | null,
) => {
  const ends = (t: Timer) =>
    t.round !== undefined && (round === null || t.round <= round);
  return {
    ending: (timers ?? []).filter(ends),
    keep: (timers ?? []).filter((t) => !ends(t)),
  };
};

/**
 * Lets the clock reach `to` for the conditions with clock timers: those due end in this event, on
 * top of `changes`. The engine's other fields are left to the caller.
 */
export function passTimers(
  engine: EngineState,
  to: number,
  entities: ReadonlyMap<string, Entity>,
  changes: readonly FileWrite[],
): { changes: FileWrite[]; ended: Ended[]; timers: Timer[] } {
  const { ending, keep } = clockEnding(engine.timers, to);
  const r = endConditions(ending, entities, changes);
  return { ...r, timers: keep };
}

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
): EndedSeen[] {
  if (ended.length === 0) return [];
  const after = entitiesAfter(entities, changes);
  return ended.map((x) => {
    const e = after.get(x.holder);
    return {
      ...x,
      witnesses: e ? presentAt(e, after, calendar, minute) : [],
    };
  });
}

/** What an event stores about the conditions that ended in it, and who saw each end. */
export const endedData = (ended: readonly EndedSeen[]) =>
  ended.map((e) => ({
    holder: e.holder,
    condition: e.condition,
    witnesses: e.witnesses,
  }));

/**
 * The conditions that ended, as a view names their holders: for a player view, only those it
 * knew of (`knew`, just before the event) and saw end, one of its viewers there.
 */
export const endedView = (
  ended: readonly (Ended & { readonly witnesses?: readonly string[] })[],
  lens: Lens,
  knew: (holder: string, condition: string) => boolean = () => true,
) =>
  ended
    .filter(
      (e) =>
        lens.kind === "gm" ||
        (knew(e.holder, e.condition) &&
          (e.witnesses ?? []).some((w) => lens.viewers.includes(w))),
    )
    .map((e) => ({ who: lens.display(e.holder), condition: e.condition }));
export type EndedView = ReturnType<typeof endedView>;

/** "; Gob is no longer bleeding" for an event's summary, or "" when nothing ended. */
export const endedSummary = (
  ended: readonly Ended[],
  nameOf: (id: string) => string,
) =>
  ended
    .map((e) => `; ${nameOf(e.holder)} is no longer ${e.condition}`)
    .join("");
