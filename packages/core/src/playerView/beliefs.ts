import type { SeenEvent, SightCondition, SightFact } from "../sight/sight.ts";
import { undoneIn } from "./rerolls.ts";

/**
 * The counters a view believes, from its sight log alone: for each holder and counter whose
 * change it saw (a party character's own, or a thing one of them carries), the value its latest
 * seen change left, no undo having taken it back. A change it did not see (a --gm one) leaves the
 * value it last saw. Keyed `<holder>#<counter>`; a counter it saw no change of is not in it, and
 * reads as the file has it (views/held.ts believedCounter, which the differential test proves
 * equal on every counter in it).
 */
export function seenCounters(
  log: readonly SeenEvent[],
): ReadonlyMap<string, number | null> {
  const undone = undoneIn(log);
  const out = new Map<string, number | null>();
  for (const s of [...log].sort((a, b) => a.seq - b.seq)) {
    if (s.sight.undoes !== undefined || undone.has(s.seq)) continue;
    for (const h of s.sight.held ?? [])
      if (h.kind === "counter" && typeof h.after !== "boolean")
        out.set(`${h.holder}#${h.key}`, h.after);
  }
  return out;
}

/** What a view believes of one holder's conditions: those it believes they have, by name, and the told times that are its latest news. */
export interface SeenConditions {
  readonly conditions: string[];
  /** Of each condition, the view's characters whose told time is its latest news of it. */
  readonly told: ReadonlyMap<string, readonly string[]>;
}

/**
 * The conditions a view believes each holder has, from its sight log alone (Sight.conditions;
 * views/held.ts conditionBelief, which the differential test proves equal): of each condition,
 * its latest news that no undo took back, but the end of a told time, which is news only while
 * that told time is the latest. Without news, one of the view's own characters (`members`) has
 * what its first change found, or what `own` says it has now in the party's world (the
 * character perceives themself); anyone else has nothing the view knows of.
 */
export function seenConditions(
  log: readonly SeenEvent[],
  members: readonly string[],
): (holder: string, own?: readonly string[]) => SeenConditions {
  const undone = undoneIn(log);
  const news = new Map<string, SightCondition[]>();
  for (const s of [...log].sort((a, b) => a.seq - b.seq)) {
    if (s.sight.undoes !== undefined || undone.has(s.seq)) continue;
    for (const c of s.sight.conditions ?? []) {
      const k = `${c.holder}#${c.key}`;
      news.set(k, [...(news.get(k) ?? []), c]);
    }
  }
  return (holder, own = []) => {
    const prefix = `${holder}#`;
    const keys = new Set([
      ...(members.includes(holder) ? own : []),
      ...[...news.keys()]
        .filter((k) => k.startsWith(prefix))
        .map((k) => k.slice(prefix.length)),
    ]);
    const conditions: string[] = [];
    const told = new Map<string, readonly string[]>();
    for (const key of [...keys].sort()) {
      const all = news.get(`${prefix}${key}`) ?? [];
      let best: SightCondition | undefined;
      for (const c of all) {
        if (
          c.toldEnd === true &&
          !(best?.told === true && best.by.some((w) => c.by.includes(w)))
        )
          continue;
        best = c;
      }
      const first = all.find((c) => c.observed !== true);
      const held =
        best !== undefined
          ? best.after
          : members.includes(holder)
            ? first !== undefined
              ? first.before
              : own.includes(key)
            : false;
      if (!held) continue;
      conditions.push(key);
      if (best?.told === true) told.set(key, best.by);
    }
    return { conditions, told };
  };
}

/** The sights of a log that still stand: no undo, and none an undo took back, in the log's order. */
const standing = (log: readonly SeenEvent[]) => {
  const undone = undoneIn(log);
  return [...log]
    .sort((a, b) => a.seq - b.seq)
    .filter((s) => s.sight.undoes === undefined && !undone.has(s.seq));
};

/** The claims of a log's standing sights that a later standing sight forgot. */
const forgotten = (log: readonly SeenEvent[]) =>
  new Set(standing(log).flatMap((s) => s.sight.forgets ?? []));

/**
 * The open facts a view believes, from its sight log alone (Sight.facts; commands/set.ts
 * beliefOf, which a property proves equal): of each fact, the value of the latest change it saw,
 * or of a later value learn --secret told it while that claim is not forgotten. Keyed
 * `<holder>#<key>`; a fact it has no news of is not in it, and reads as it was first made.
 */
export function seenFacts(
  log: readonly SeenEvent[],
): ReadonlyMap<string, string | number | boolean | null> {
  const forgot = forgotten(log);
  const best = new Map<string, { seq: number; value: SightFact["after"] }>();
  for (const s of standing(log))
    for (const f of s.sight.facts ?? []) {
      const k = `${f.holder}#${f.key}`;
      const was = best.get(k);
      if (
        f.claim !== undefined &&
        (forgot.has(f.claim) || (was?.seq ?? -1) >= s.seq)
      )
        continue;
      best.set(k, { seq: s.seq, value: f.after });
    }
  return new Map([...best].map(([k, b]) => [k, b.value]));
}

/**
 * The names a view has learned, from its sight log alone (Sight.learned; views/lens.ts, which
 * reads the knowledge store, and which a property proves equal): of each entity, the stamps of
 * the names a standing sight taught it by a claim not forgotten since.
 */
export function seenNames(
  log: readonly SeenEvent[],
): ReadonlyMap<string, ReadonlySet<string>> {
  const forgot = forgotten(log);
  const out = new Map<string, Set<string>>();
  for (const s of standing(log))
    for (const n of s.sight.learned ?? []) {
      if (forgot.has(n.claim)) continue;
      out.set(n.id, new Set([...(out.get(n.id) ?? []), n.stamp]));
    }
  return out;
}
