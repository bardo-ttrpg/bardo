import { readKey, type SeenEvent, type SightHeld } from "../sight/sight.ts";

/**
 * A roll a viewer reads as repeating an earlier one: which, and what came in between: nothing,
 * or only changes by hand putting back what a check did (`reverted`: what the first roll did, or
 * what another check did).
 */
export interface SeenReroll {
  readonly of: string;
  readonly reverted: "first" | "another" | false;
}

/** A reason as re-rolls compare it: case, surrounding space, runs of space and ending punctuation do not count. */
export const seenReasonKey = (s: string) =>
  s
    .toLowerCase()
    .replace(/[\p{P}\s]+$/u, "")
    .trim()
    .replace(/\s+/g, " ");

/** The events the viewer saw undone: each undo it saw names the event it undid. */
export const undoneIn = (log: readonly SeenEvent[]) =>
  new Set(
    log.flatMap((s) => (s.sight.undoes === undefined ? [] : [s.sight.undoes])),
  );

/**
 * What parts a roll from the same roll made again, as the viewer saw the log: every story event
 * it saw that no undo took back, but a change by hand that only puts back, at the values the
 * viewer read, what a check's effect changed since the last parting event.
 */
function parting(log: readonly SeenEvent[]) {
  const undone = undoneIn(log);
  const out: number[] = [];
  const putBack: { seq: number; of: Set<number> }[] = [];
  const before = new Map<string, Map<string, Set<number>>>();
  const keyOf = (c: SightHeld) => `${c.kind}:${c.holder}#${c.key}`;
  for (const { seq, sight } of log) {
    if (sight.undoes !== undefined || undone.has(seq)) continue;
    if (sight.line === null && sight.parts !== true) continue;
    const held = sight.held ?? [];
    if (sight.bookkeeping) {
      for (const c of held) {
        const k = keyOf(c);
        const was = before.get(k) ?? new Map<string, Set<number>>();
        const by = was.get(String(c.before)) ?? new Set<number>();
        by.add(seq);
        was.set(String(c.before), by);
        before.set(k, was);
      }
      continue;
    }
    const of = new Set<number>();
    if (sight.handChange)
      for (const c of held)
        if (c.before !== c.after)
          for (const s of before.get(keyOf(c))?.get(String(c.after)) ?? [])
            of.add(s);
    if (of.size) {
      putBack.push({ seq, of });
      continue;
    }
    out.push(seq);
    before.clear();
  }
  return { parting: out, putBack };
}

/**
 * Each roll the viewer weighs that repeats an earlier one, by id, as it reads its sight log
 * alone: rolls keyed as their lines show them (`read` reads their names as the view knows
 * them, and redacts their text), parted by what the viewer saw happen in between.
 */
export function seenRerolls(
  log: readonly SeenEvent[],
  read: (text: string) => string,
): Map<string, SeenReroll> {
  const sorted = [...log].sort((a, b) => a.seq - b.seq);
  const { parting: story, putBack } = parting(sorted);
  const out = new Map<string, SeenReroll>();
  const last = new Map<string, { id: string; seq: number }>();
  let s = 0;
  for (const { seq, sight } of sorted)
    for (const k of sight.keys ?? []) {
      for (let p = story[s]; p !== undefined && p < seq; p = story[s]) {
        last.clear();
        s++;
      }
      const key = readKey(k.key, read, seenReasonKey);
      const prev = last.get(key);
      // the rolls of one event never repeat each other
      if (prev?.seq === seq) continue;
      if (prev) {
        const between = putBack.filter((p) => p.seq > prev.seq && p.seq < seq);
        out.set(k.id, {
          of: prev.id,
          reverted: between.some((p) => p.of.has(prev.seq))
            ? "first"
            : between.length
              ? "another"
              : false,
        });
      }
      last.set(key, { id: k.id, seq });
    }
  return out;
}

/** How a REROLL message says what came between the two rolls. */
export const seenRerollBetween = (r: SeenReroll) =>
  r.reverted === "first"
    ? "after only putting back what the first roll did"
    : r.reverted === "another"
      ? "after only putting back what another check did"
      : "with nothing happening in between";

/**
 * What a command's reply warns of a roll it made (`id`), as the view reads its sight log with
 * that roll in it: the earlier roll it repeats and what came between, and whether the view keyed
 * them without a reason it does not read (`blind`), so the GM's --reason could not part them.
 * Null: no repeat, or a roll the view does not weigh (it saw no line of it).
 */
export function seenRerollOf(
  log: readonly SeenEvent[],
  id: string,
  read: (text: string) => string,
): (SeenReroll & { readonly blind: boolean }) | null {
  const found = seenRerolls(log, read).get(id);
  if (found === undefined) return null;
  const blind = log.some((s) =>
    (s.sight.keys ?? []).some((k) => k.id === id && k.blind === true),
  );
  return { ...found, blind };
}
