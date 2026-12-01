import { BROKEN } from "../entity/inventory.ts";
import { DEFEATED } from "../fight/tracker.ts";
import { isRecord } from "../guards.ts";
import { rollPerceives } from "./perceived.ts";

/**
 * One change an event made to what someone holds: a counter's value, or whether they have a
 * condition. What the belief rule for counters and conditions reads (views/held.ts).
 */
export type HeldChange =
  | {
      readonly kind: "counter";
      readonly holder: string;
      readonly key: string;
      readonly before: number | null;
      readonly after: number | null;
      /** A --gm change: no player view learns it. */
      readonly gm: boolean;
    }
  | {
      readonly kind: "condition";
      readonly holder: string;
      readonly key: string;
      /** In the truth. */
      readonly before: boolean;
      readonly after: boolean;
      /** Who learned it: whoever was where the holder was; none for a --gm change. */
      readonly witnesses: readonly string[];
      /** A --gm change, or an end of what one left (time/masks.ts): only the truth has it, and no player view reads it. */
      readonly gm?: true;
      /** In the party's world, where a --gm change left it otherwise than the truth: what player views read. */
      readonly seen?: { readonly before: boolean; readonly after: boolean };
      /**
       * Seen or told, not changed (an arrival, learn --condition): the witnesses learn whether
       * the holder has it, not how long it lasts.
       */
      readonly observed?: true;
      /** Told by learn --condition: the witness keeps it across meetings until the party's world changes it. */
      readonly told?: true;
      /**
       * The end of a time learn --condition told (its witnesses are its learners): news to a view
       * only while that told time is the view's latest news of it (views/held.ts conditionBelief).
       */
      readonly toldEnd?: true;
    }
  | {
      /** Whether the holder is in the running fight: a check's defeat takes them out, fight join brings them in. */
      readonly kind: "fight";
      readonly holder: string;
      readonly key: "in";
      readonly before: boolean;
      readonly after: boolean;
    };

type Data = Readonly<Record<string, unknown>>;

const str = (x: unknown) => (typeof x === "string" ? x : null);
const num = (x: unknown) =>
  typeof x === "number" && Number.isSafeInteger(x) ? x : null;
const ids = (x: unknown): string[] =>
  Array.isArray(x) ? x.filter((w): w is string => typeof w === "string") : [];

/** `bardo counter`: the counter, and the defeat it caused, which those there saw. */
export function counterEventChanges(d: Data): HeldChange[] {
  const holder = str(d.id);
  const key = str(d.name);
  if (holder === null || key === null) return [];
  return [
    {
      kind: "counter",
      holder,
      key,
      before: num(d.before),
      after: num(d.after),
      gm: false,
    },
    ...(d.defeated === true
      ? [
          {
            kind: "condition" as const,
            holder,
            key: DEFEATED,
            before: false,
            after: true,
            witnesses: ids(d.present ?? d.witnesses),
          },
        ]
      : []),
    // a thing worn down to broken, or mended (the items module)
    ...(d.broke === true || d.mended === true
      ? [
          {
            kind: "condition" as const,
            holder,
            key: BROKEN,
            before: d.mended === true,
            after: d.broke === true,
            witnesses: ids(d.present ?? d.witnesses),
          },
        ]
      : []),
  ];
}

/** `bardo condition`: an event before M9's fixes names only the holder as its witness. */
export function conditionEventChanges(d: Data): HeldChange[] {
  const holder = str(d.id);
  const key = str(d.name);
  if (holder === null || key === null) return [];
  const add = d.op === "add";
  return [
    {
      kind: "condition",
      holder,
      key,
      before: typeof d.had === "boolean" ? d.had : !add,
      after: add,
      witnesses: ids(d.witnesses),
      ...(typeof d.shownHad === "boolean"
        ? { seen: { before: d.shownHad, after: add } }
        : {}),
    },
  ];
}

/** A check's effects: its counters and conditions, and who it defeated; those who saw the check learn the conditions. */
export function rollEventChanges(d: Data): HeldChange[] {
  const fx = d.effects;
  if (!isRecord(fx)) return [];
  const gm = d.gm === true;
  const seen = gm ? [] : ids(d.seen);
  // of those who saw the check, those who perceived the holder: an effect on someone none of a
  // view's viewers perceived is no change it saw (log/perceived.ts)
  const witnessesOf = (holder: string) =>
    seen.filter((w) => rollPerceives(d, [w], holder));
  const out: HeldChange[] = [];
  for (const a of Array.isArray(fx.applied) ? fx.applied : []) {
    if (!isRecord(a)) continue;
    const holder = str(a.who);
    if (holder === null) continue;
    const witnesses = witnessesOf(holder);
    if (a.kind === "counter" && typeof a.counter === "string")
      out.push({
        kind: "counter",
        holder,
        key: a.counter,
        before: num(a.before),
        after: num(a.after),
        gm,
      });
    else if (a.kind === "condition" && typeof a.condition === "string") {
      const add = a.op === "add";
      const changed = a.changed === true;
      out.push({
        kind: "condition",
        holder,
        key: a.condition,
        before: add ? !changed : changed,
        after: add,
        witnesses,
        ...(gm ? { gm: true as const } : {}),
        ...(!gm && typeof a.shownHad === "boolean"
          ? { seen: { before: a.shownHad, after: add } }
          : {}),
      });
    }
  }
  for (const holder of ids(fx.defeated))
    out.push(
      {
        kind: "condition",
        holder,
        key: DEFEATED,
        before: false,
        after: true,
        witnesses: witnessesOf(holder),
      },
      { kind: "fight", holder, key: "in", before: true, after: false },
    );
  return out;
}

/** `bardo fight join`: the combatant is in the fight. */
export function joinEventChanges(d: Data): HeldChange[] {
  const holder = str(d.id);
  return holder === null
    ? []
    : [{ kind: "fight", holder, key: "in", before: false, after: true }];
}

/** The conditions that ended by themselves in an event (time passing, a round, a fight's end). */
export function endedChanges(d: Data): HeldChange[] {
  const ended = Array.isArray(d.ended) ? d.ended : [];
  return ended.flatMap((x): HeldChange[] => {
    if (!isRecord(x)) return [];
    const holder = str(x.holder);
    const key = str(x.condition);
    if (holder === null || key === null) return [];
    const base = { kind: "condition" as const, holder, key };
    // the time learn --condition told ran out: news to its learners, no change of the truth
    if (x.told === true)
      return [
        {
          ...base,
          before: false,
          after: false,
          witnesses: ids(x.witnesses),
          observed: true as const,
          toldEnd: true as const,
        },
      ];
    // an end in the party's world alone leaves the truth as it was
    if (x.shown === true)
      return [
        {
          ...base,
          before: false,
          after: false,
          witnesses: ids(x.witnesses),
          seen: { before: true, after: false },
        },
      ];
    return [
      {
        ...base,
        before: true,
        after: false,
        witnesses: x.gm === true ? [] : ids(x.witnesses),
        ...(x.gm === true ? { gm: true as const } : {}),
      },
    ];
  });
}

/** `learn --condition`: the learner is told whether the holder has the condition now. */
export function learnEventChanges(d: Data): HeldChange[] {
  const c = d.condition;
  const who = str(d.who);
  if (!isRecord(c) || who === null) return [];
  const holder = str(c.holder);
  const key = str(c.name);
  if (holder === null || key === null || typeof c.held !== "boolean") return [];
  return [
    {
      kind: "condition",
      holder,
      key,
      before: c.held,
      after: c.held,
      witnesses: [who],
      observed: true,
      told: true,
    },
  ];
}

/** What arrivals let the party see (metOnArrival): each holder's conditions then, and who saw them. */
export interface MetData {
  readonly holder: string;
  readonly conditions: readonly string[];
  readonly witnesses: readonly string[];
}

export function metOf(d: Data): MetData[] {
  return (Array.isArray(d.met) ? d.met : []).flatMap((x): MetData[] => {
    if (!isRecord(x)) return [];
    const holder = str(x.holder);
    return holder === null
      ? []
      : [
          {
            holder,
            conditions: ids(x.conditions),
            witnesses: ids(x.witnesses),
          },
        ];
  });
}

/**
 * What a journey spent of the party's supplies (travel/supplies.ts): its stock's counters, which
 * those who went see, as they see a party character's. A stock that is not the party's (an NPC
 * carries it) changes counters that are the GM's: no player view reads them.
 */
export function suppliesChanges(d: Data): HeldChange[] {
  const s = d.supplies;
  if (!isRecord(s) || s.party !== true) return [];
  const holder = str(s.stock);
  if (holder === null || !Array.isArray(s.counters)) return [];
  return s.counters.flatMap((c): HeldChange[] =>
    isRecord(c) && typeof c.counter === "string"
      ? [
          {
            kind: "counter",
            holder,
            key: c.counter,
            before: num(c.before),
            after: num(c.after),
            gm: false,
          },
        ]
      : [],
  );
}
