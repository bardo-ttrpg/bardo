import type { EngineState, Mask, Timer } from "../state.ts";

/**
 * One condition of one holder as a world has it: whether they have it, and the clock minute or
 * fight round that ends it (null: until it is removed). There are two worlds. The truth is the
 * files and the timers. The party's world is the campaign as it would stand had no --gm change
 * happened: the truth, but where a --gm change left a condition otherwise (EngineState.masks).
 * Every change but a --gm one happens in both worlds alike; a --gm change only in the truth.
 * Player views and witnesses read the party's world, so no output they see depends on what a
 * --gm change did (review m9-fixes-2).
 */
export interface Layer {
  readonly held: boolean;
  readonly end: { readonly minute: number } | { readonly round: number } | null;
}

/** What ends something: a clock minute or a fight round, either or neither. */
export interface Ends {
  readonly minute?: number | undefined;
  readonly round?: number | undefined;
}

export const endOf = (t: Ends): Layer["end"] =>
  t.minute !== undefined
    ? { minute: t.minute }
    : t.round !== undefined
      ? { round: t.round }
      : null;

const sameEnd = (a: Layer["end"], b: Layer["end"]) =>
  JSON.stringify(a) === JSON.stringify(b);

export const sameLayer = (a: Layer, b: Layer) =>
  a.held === b.held && sameEnd(a.end, b.end);

export const maskOf = (
  masks: readonly Mask[] | undefined,
  holder: string,
  condition: string,
): Mask | null =>
  (masks ?? []).find((m) => m.holder === holder && m.condition === condition) ??
  null;

/** The truth of one condition: the holder's conditions (their file's), and the timers. */
export function truthLayer(
  conditions: readonly string[],
  timers: readonly Timer[] | undefined,
  holder: string,
  condition: string,
): Layer {
  const held = conditions.includes(condition);
  const t = (timers ?? []).find(
    (x) => x.holder === holder && x.condition === condition,
  );
  return { held, end: held && t ? endOf(t) : null };
}

/** One condition as the party's world has it: its mask, or else the truth. */
export function shownLayer(
  engine: Pick<EngineState, "timers" | "masks">,
  conditions: readonly string[],
  holder: string,
  condition: string,
): Layer {
  const m = maskOf(engine.masks, holder, condition);
  return m
    ? { held: m.held, end: endOf(m) }
    : truthLayer(conditions, engine.timers, holder, condition);
}

/** The masks with this condition's set from both worlds: none when they agree. */
export function withMask(
  masks: readonly Mask[] | undefined,
  holder: string,
  condition: string,
  shown: Layer,
  truth: Layer,
): Mask[] {
  const rest = (masks ?? []).filter(
    (m) => !(m.holder === holder && m.condition === condition),
  );
  if (sameLayer(shown, truth)) return rest;
  return [
    ...rest,
    { holder, condition, held: shown.held, ...(shown.end ?? {}) },
  ];
}

/**
 * The holder's conditions as the party's world has them: their file's, in its order, without the
 * ones a mask says they do not have, then those a mask says they have.
 */
export function shownConditions(
  holder: string,
  conditions: readonly string[],
  masks: readonly Mask[] | undefined,
): string[] {
  const mine = (masks ?? []).filter((m) => m.holder === holder);
  const off = new Set(mine.filter((m) => !m.held).map((m) => m.condition));
  return [
    ...conditions.filter((c) => !off.has(c)),
    ...mine
      .filter((m) => m.held && !conditions.includes(m.condition))
      .map((m) => m.condition),
  ];
}

/** The timer of one condition in the party's world, as a Timer; null when it has none. */
export function shownTimer(
  engine: Pick<EngineState, "timers" | "masks">,
  conditions: readonly string[],
  holder: string,
  condition: string,
): Timer | null {
  const end = shownLayer(engine, conditions, holder, condition).end;
  return end === null ? null : { holder, condition, ...end };
}

/**
 * What `bardo condition` does to one world: add makes the holder have it, for `end` when given;
 * without one, a condition they have already keeps its end (teaching it never makes it last for
 * ever), and a new one lasts until it is removed. Remove takes it and its end away.
 */
export const handStep = (
  l: Layer,
  op: "add" | "remove",
  end: Layer["end"],
): Layer =>
  op === "remove"
    ? { held: false, end: null }
    : { held: true, end: end ?? (l.held ? l.end : null) };

/**
 * What a check's condition effect does to one world: a remove takes it and its end away; an add
 * with a duration gives it that end, unless the holder has it already with none (it keeps none);
 * an add without one keeps the end a condition the holder has already, as `bardo condition`
 * does (handStep; review m9-fixes-3 P3-4), and a new one lasts until it is removed.
 */
export const effectStep = (
  l: Layer,
  op: "add" | "remove",
  end: Layer["end"],
): Layer =>
  op === "remove"
    ? { held: false, end: null }
    : end === null
      ? handStep(l, op, null)
      : { held: true, end: l.held && l.end === null ? null : end };

/** The timers with this condition's set from a layer: its end (where it was, or last), or none. */
export function withTimer(
  timers: readonly Timer[] | undefined,
  holder: string,
  condition: string,
  l: Layer,
): Timer[] {
  const list = [...(timers ?? [])];
  const i = list.findIndex(
    (t) => t.holder === holder && t.condition === condition,
  );
  if (!(l.held && l.end)) return i < 0 ? list : list.filter((_, j) => j !== i);
  const t: Timer = { holder, condition, ...l.end };
  if (i < 0) list.push(t);
  else list[i] = t;
  return list;
}

/**
 * What a defeat does to `defeated` (`condition`), the same step in both worlds: the holder has it
 * until it is removed, whatever end it had. A step that kept the truth's end alone would hide
 * that end from the party with no --gm change (review m9-fixes-3 P3-1).
 */
export function defeatIn(
  engine: Pick<EngineState, "timers" | "masks">,
  holder: string,
  condition: string,
): { timers: Timer[]; masks: Mask[] } {
  const held: Layer = { held: true, end: null };
  return {
    timers: withTimer(engine.timers, holder, condition, held),
    masks: withMask(engine.masks, holder, condition, held, held),
  };
}

/** One condition change in both worlds, and the hidden end a public change dropped (if any). */
export interface ConditionStep {
  readonly truth: Layer;
  readonly shown: Layer;
  readonly replaced: Layer["end"];
}

/**
 * One condition change, in the truth and in the party's world: the one rule `bardo condition`
 * and a check's effects both follow. A `--gm` change steps the truth alone. A public change makes
 * the truth what the party now sees, so no hidden end outlives the party's view or ends it out of
 * their sight (review m17); `replaced` is the end a `--gm` change had given the truth, which it
 * drops.
 */
export function conditionChange(
  truthBefore: Layer,
  shownBefore: Layer,
  step: (l: Layer) => Layer,
  gm: boolean,
): ConditionStep {
  if (gm)
    return { truth: step(truthBefore), shown: shownBefore, replaced: null };
  const shown = step(shownBefore);
  const diverged =
    truthBefore.held !== shownBefore.held ||
    !sameEnd(truthBefore.end, shownBefore.end);
  return {
    truth: shown,
    shown,
    replaced:
      diverged &&
      truthBefore.held &&
      truthBefore.end !== null &&
      !sameEnd(truthBefore.end, shown.end)
        ? truthBefore.end
        : null,
  };
}
