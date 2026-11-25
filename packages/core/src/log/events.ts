import type { RolledTerm } from "../dice/expr.ts";
import { isArrayOf, isRecord } from "../guards.ts";
import { isSha256, type Sha256 } from "../hash.ts";
import { isStoredSights, type StoredSights } from "../sight/sight.ts";
import { isProtected, type Protected } from "../views/lens.ts";
import type { HeldChange } from "./heldChanges.ts";
import { eventSpecOf, isStoryEvent } from "./registry.ts";

export const LOG_VERSION: 1 = 1;

export interface FileChange {
  readonly path: string;
  readonly before: Sha256 | null;
  readonly after: Sha256 | null;
}

export interface EventLine {
  readonly v: 1;
  readonly seq: number;
  readonly id: string;
  readonly ts: string;
  readonly minute: number;
  readonly command: string;
  readonly summary: string;
  readonly data: Readonly<Record<string, unknown>>;
  readonly files: readonly FileChange[];
  readonly rolls: readonly string[];
  readonly undoes: number | null;
  readonly undoable: boolean;
  readonly protect?: readonly Protected[];
  /** What each viewer perceived of it (sight/perceive.ts); absent on an event written before Bardo stored sights. */
  readonly sights?: StoredSights;
}

export interface RollLine {
  readonly v: 1;
  readonly type: "roll";
  readonly id: string;
  readonly seq: number;
  readonly ts: string;
  readonly minute: number;
  readonly expr: string;
  readonly who: string | null;
  readonly reason: string | null;
  readonly check: string | null;
  readonly terms: readonly RolledTerm[];
  readonly total: number;
  readonly band?: string | null;
  readonly naturalBand?: "top" | "bottom";
  readonly secretStat?: boolean;
  /** A GM-only roll: no player view shows it or its total. */
  readonly gm?: true;
  readonly table?: string;
  readonly entry?: string;
  readonly effect?: string;
  readonly mod?: number;
  readonly modReason?: string;
  /** A public label (roll --label): shown wherever the roll is, and part of what makes it a separate roll. */
  readonly label?: string;
}

export interface VoidLine {
  readonly v: 1;
  readonly type: "void";
  readonly id: string;
  readonly seq: number;
  readonly ts: string;
}

export type DiceLine = RollLine | VoidLine;

const isObj = isRecord;
const isInt = (x: unknown): x is number => Number.isSafeInteger(x);
const isNat = (x: unknown): x is number => isInt(x) && x >= 0;

/**
 * The largest event number Bardo stores: far beyond any campaign (a thousand events a day for
 * two million years) and far below 2^53, so the next number is always exact. A state, journal
 * or log line above it is damaged.
 */
export const MAX_SEQ = 10 ** 12;
/** An event number, or a count of them (a state's revision, an undone event), within MAX_SEQ. */
export const isSeq = (x: unknown): x is number => isNat(x) && x <= MAX_SEQ;
const isStr = (x: unknown): x is string => typeof x === "string";
const isHashOrNull = (x: unknown): x is Sha256 | null =>
  x === null || isSha256(x);
const isFileChange = (f: unknown): f is FileChange =>
  isObj(f) && isStr(f.path) && isHashOrNull(f.before) && isHashOrNull(f.after);

export function parseEventLine(text: string): EventLine | null {
  let o: unknown;
  try {
    o = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObj(o) || o.v !== LOG_VERSION) return null;
  if (
    !isSeq(o.seq) ||
    o.seq < 1 ||
    !isStr(o.id) ||
    !isStr(o.ts) ||
    !isNat(o.minute)
  )
    return null;
  if (!isStr(o.command) || !isStr(o.summary) || !isObj(o.data)) return null;
  if (!isArrayOf(o.files, isFileChange)) return null;
  if (!isArrayOf(o.rolls, isStr)) return null;
  if (
    !(o.undoes === null || isSeq(o.undoes)) ||
    typeof o.undoable !== "boolean"
  )
    return null;
  if (o.protect !== undefined && !isArrayOf(o.protect, isProtected))
    return null;
  if (o.sights !== undefined && !isStoredSights(o.sights)) return null;
  return {
    ...o,
    v: LOG_VERSION,
    seq: o.seq,
    id: o.id,
    ts: o.ts,
    minute: o.minute,
    command: o.command,
    summary: o.summary,
    data: o.data,
    files: o.files,
    rolls: o.rolls,
    undoes: o.undoes,
    undoable: o.undoable,
  };
}

export function parseDiceLine(text: string): DiceLine | null {
  let o: unknown;
  try {
    o = JSON.parse(text);
  } catch {
    return null;
  }
  if (
    !isObj(o) ||
    o.v !== LOG_VERSION ||
    !isStr(o.id) ||
    !isSeq(o.seq) ||
    !isStr(o.ts)
  )
    return null;
  if (o.type === "void")
    return {
      ...o,
      v: LOG_VERSION,
      type: "void",
      id: o.id,
      seq: o.seq,
      ts: o.ts,
    };
  if (o.type !== "roll") return null;
  if (!isStr(o.expr) || !isInt(o.total) || !Array.isArray(o.terms)) return null;
  if (
    !(o.who === null || isStr(o.who)) ||
    !(o.reason === null || isStr(o.reason))
  )
    return null;
  if (!(o.check === null || isStr(o.check)) || !isNat(o.minute)) return null;
  if (!(o.band === undefined || o.band === null || isStr(o.band))) return null;
  if (!(o.secretStat === undefined || typeof o.secretStat === "boolean"))
    return null;
  if (!(o.gm === undefined || o.gm === true)) return null;
  if (!(o.table === undefined || isStr(o.table))) return null;
  if (!(o.entry === undefined || isStr(o.entry))) return null;
  if (!(o.effect === undefined || isStr(o.effect))) return null;
  if (!(o.mod === undefined || isInt(o.mod))) return null;
  if (!(o.modReason === undefined || isStr(o.modReason))) return null;
  if (!(o.label === undefined || isStr(o.label))) return null;
  return {
    ...o,
    v: LOG_VERSION,
    type: "roll",
    id: o.id,
    seq: o.seq,
    ts: o.ts,
    minute: o.minute,
    expr: o.expr,
    who: o.who,
    reason: o.reason,
    check: o.check,
    // Only that it is an array is checked, as it always was: a hand-edited line with odd terms still parses.
    terms: o.terms as readonly RolledTerm[],
    total: o.total,
  };
}

export interface ParsedLog<T> {
  readonly lines: readonly T[];
  readonly bad: readonly number[];
}

export function parseLog<T>(
  text: string,
  parse: (line: string) => T | null,
): ParsedLog<T> {
  const lines: T[] = [];
  const bad: number[] = [];
  text.split("\n").forEach((raw, i) => {
    if (raw.trim() === "") return;
    const v = parse(raw);
    if (v === null) bad.push(i + 1);
    else lines.push(v);
  });
  return { lines, bad };
}

/** Seqs of events that a later undo reversed. */
export const undoneSeqs = (events: readonly EventLine[]) =>
  new Set(events.flatMap((e) => (e.undoes === null ? [] : [e.undoes])));

/** The rolls made with `--force`, by their event: the reason of each is the GM's note. */
export const forcedRollSeqs = (events: readonly EventLine[]) =>
  new Set(
    events.flatMap((e) =>
      e.command === "roll" && e.data.forced === true ? [e.seq] : [],
    ),
  );

/** The event `undo` would reverse: the latest undoable one not yet undone. */
export function undoTarget(events: readonly EventLine[]): EventLine | null {
  const undone = undoneSeqs(events);
  return (
    events
      .toReversed()
      .find((e) => e.undoable && e.undoes === null && !undone.has(e.seq)) ??
    null
  );
}

/** What every file written by Bardo should hash to now, from the event log. */
export function expectedHashes(
  events: readonly EventLine[],
): Map<string, string | null> {
  const out = new Map<string, string | null>();
  for (const e of [...events].sort((a, b) => a.seq - b.seq))
    for (const f of e.files) out.set(f.path, f.after);
  return out;
}

/**
 * A reason (an oracle question) as re-roll detection compares it: its case, the whitespace around
 * it, runs of whitespace inside it and the punctuation that ends it do not count, so "Is the
 * bridge out?" and "is the  bridge out" are the same question.
 */
export const reasonKey = (s: string) =>
  s
    .toLowerCase()
    .replace(/[\p{P}\s]+$/u, "")
    .trim()
    .replace(/\s+/g, " ");

export const sameReason = (a: string, b: string) =>
  reasonKey(a) === reasonKey(b);
/** A roll's public label as a key part: every view that shows the roll shows it. */
const labelKey = (r: Pick<RollLine, "label">) =>
  r.label === undefined ? "" : `|label:${reasonKey(r.label)}`;

/**
 * What makes two rolls the same roll: who, the check or table, the reason (or the dice, with
 * none) and the label. Whether a roll is GM-only is no part of it: peeking with --gm, then rolling
 * for the party, is a re-roll.
 */
const rollKey = (
  r: Pick<RollLine, "who" | "reason" | "expr" | "check" | "table" | "label">,
) =>
  `${r.who ?? ""}|${r.check ?? ""}|${r.table === undefined ? "" : `table:${r.table}|`}${r.reason === null ? `expr:${r.expr}` : `why:${reasonKey(r.reason)}`}${labelKey(r)}`;

/** The people an event of rolls is about: who rolled, against whom, at whom; and whether it was forced. */
export interface RollSides {
  readonly who: unknown;
  readonly vs?: unknown;
  readonly target?: unknown;
  /** Made with --force: its reason is the GM's, and no player view shows it (forcedRollSeqs). */
  readonly forced?: unknown;
}

/** A roll's people as a player view's line shows them (history.ts rollShows). */
export interface ShownSides {
  /** Who rolled and against whom: as the view reads them, or `someone`; null: none. */
  readonly who: string | null;
  readonly vs: string | null;
  /** Whom it is about, as the line names them; null where it names no one. */
  readonly target: string | null;
}

/**
 * The key of a roll as a player view sees it, from what that view shows of it alone: its people
 * as its line shows them (`shown`; absent: by id), so two lines that read alike key alike. A
 * forced roll (review m10-fixes-11 P2-1), and with `party` a roll by someone whose event is about
 * no party character (review m10-fixes-7 P2-1), key on who, the check or table, the dice, the
 * sides and the public label, never on the GM's reason, which that view does not show (`blind`).
 * Any other roll keys on who, its reason and label as the view reads them, their hidden names
 * redacted.
 */
const shownKey = (
  r: Pick<RollLine, "who" | "reason" | "expr" | "check" | "table" | "label">,
  sides: RollSides,
  party: readonly string[] | undefined,
  redact: (text: string) => string = (t) => t,
  shown: ShownSides | null = null,
): { readonly key: string; readonly blind: boolean } => {
  const label = r.label === undefined ? {} : { label: redact(r.label) };
  const about = [sides.who, sides.vs, sides.target];
  const blind =
    sides.forced === true ||
    (party !== undefined &&
      r.who !== null &&
      !about.some((id) => typeof id === "string" && party.includes(id)));
  const id = (x: unknown) => (typeof x === "string" ? x : "");
  // this roll's own roller as the line shows them: an opposed check's defender rolls too
  const who =
    shown === null || r.who === null
      ? r.who
      : r.who === sides.who
        ? shown.who
        : r.who === sides.vs
          ? shown.vs
          : r.who;
  if (!blind)
    return {
      key: rollKey({
        ...r,
        who,
        reason: r.reason === null ? null : redact(r.reason),
        ...label,
      }),
      blind,
    };
  const [w, vs, target] =
    shown === null
      ? [id(sides.who), id(sides.vs), id(sides.target)]
      : [shown.who ?? "", shown.vs ?? "", shown.target ?? ""];
  return {
    key: `${who ?? ""}|${r.check ?? ""}|${r.table === undefined ? "" : `table:${r.table}|`}expr:${r.expr}|sides:${w},${vs},${target}${labelKey(label)}`,
    blind,
  };
};

/**
 * A roll that repeats an earlier one: which, and what came in between: nothing, or only changes
 * by hand putting back what a check did (`reverted`: what the first roll did, or what another
 * check did). `unreasoned`: the view keyed them without the GM's reason, which it does not show.
 */
export interface Reroll {
  readonly of: string;
  readonly reverted: "first" | "another" | false;
  readonly unreasoned?: true;
}

/** How a REROLL message says what came between the two rolls, truly whichever check was put back. */
export const rerollBetween = (r: Reroll) =>
  r.reverted === "first"
    ? "after only putting back what the first roll did"
    : r.reverted === "another"
      ? "after only putting back what another check did"
      : "with nothing happening in between";

/**
 * How a view reads the log for re-rolls: the GM's sees every event; a player view's sees only
 * those it `shows` (history.ts eventFor), so an event it does not show is nothing happening in
 * between, whatever made it hidden (review m10-fixes-4 P2-1).
 */
export type RerollView = { readonly gm: true } | PlayerRerollView;
export interface PlayerRerollView {
  readonly gm: false;
  readonly shows: (e: EventLine) => boolean;
  /** The party, whose views never show the GM's reason on a roll about no party character. */
  readonly party?: readonly string[];
  /** How the view reads a roll's reason and label: their hidden names redacted (Lens.redact). */
  readonly redact?: (text: string) => string;
  /**
   * The people of the roll of event `seq` as its line shows them to the view (history.ts
   * rollShows). Absent, or null for an event it cannot read: their ids.
   */
  readonly sides?: (seq: number) => ShownSides | null;
  /**
   * The value before of a counter change in event `seq` as the view reads it (the party's
   * belief, not the truth a GM-only check left), or "hidden" where it reads no value (a secret
   * counter): such a change by hand puts nothing back that the view could see.
   */
  readonly counterBefore?: (
    holder: string,
    key: string,
    truth: number | null,
    seq: number,
  ) => number | null | "hidden";
}

/**
 * Map from a roll id to the id of the earlier roll it repeats, as a view sees the log. The GM sees
 * every pair. The party's view leaves GM-only rolls out entirely, so it never learns that one
 * happened: to the party, a roll after a GM-only one is a first roll.
 */
export function findRerolls(
  dice: readonly DiceLine[],
  events: readonly EventLine[],
  view: RerollView,
): Map<string, string> {
  return new Map(
    [...rerollsOf(dice, events, view)].map(([id, r]) => [id, r.of]),
  );
}

/** findRerolls, with whether a hand change putting back what the first did came in between. */
export function rerollsOf(
  dice: readonly DiceLine[],
  events: readonly EventLine[],
  view: RerollView,
  /** A roll not yet in the log (rerollOf's probe), judged whatever the view shows. */
  probe: string | null = null,
  /** The probe's sides, as its event will record them. */
  probeSides: RollSides | null = null,
  /** False: the GM's key leaves the label out (labelledRepeatsOf). */
  labels = true,
): Map<string, Reroll> {
  const { parting: story, putBack } = partingEvents(events, view);
  // a player view weighs a roll by no one (the GM's open dice, as ever) and the rolls of the events
  // it shows: an NPC's roll it never saw is none of its own (review m10-fixes-6, unseen detail)
  const shown = view.gm
    ? null
    : new Set(events.filter((e) => view.shows(e)).map((e) => e.seq));
  const rolls = dice
    .filter(
      (d): d is RollLine =>
        d.type === "roll" &&
        (view.gm ||
          (d.gm !== true &&
            (d.who === null || d.id === probe || shown?.has(d.seq) === true))),
    )
    .sort((a, b) => a.seq - b.seq);
  const out = new Map<string, Reroll>();
  const last = new Map<string, RollLine>();
  const bySeq = new Map(events.map((e) => [e.seq, e]));
  let s = 0;
  const sorted = [...story].sort((a, b) => a - b);
  for (const r of rolls) {
    for (
      let seq = sorted[s];
      seq !== undefined && seq < r.seq;
      seq = sorted[s]
    ) {
      last.clear();
      s++;
    }
    const sides =
      r.id === probe && probeSides !== null
        ? probeSides
        : ((bySeq.get(r.seq)?.data as RollSides | undefined) ?? { who: r.who });
    const seen = view.gm
      ? null
      : shownKey(
          r,
          sides,
          view.party,
          view.redact,
          view.sides?.(r.seq) ?? null,
        );
    const k =
      seen?.key ??
      (labels
        ? rollKey(r)
        : rollKey({
            who: r.who,
            reason: r.reason,
            expr: r.expr,
            check: r.check,
            ...(r.table === undefined ? {} : { table: r.table }),
          }));
    const prev = last.get(k);
    // the view left out a reason the GM gave one of them
    const unreasoned =
      prev !== undefined &&
      seen?.blind === true &&
      (r.reason !== null || prev.reason !== null);
    // The rolls of one event (a table rolled three times, the oracle's two dice) never repeat each
    // other: a later event's roll repeats the first of them.
    if (prev?.seq === r.seq) continue;
    if (prev) {
      const between = putBack.filter((p) => p.seq > prev.seq && p.seq < r.seq);
      out.set(r.id, {
        of: prev.id,
        reverted: between.some((p) => p.of.has(prev.seq))
          ? "first"
          : between.length
            ? "another"
            : false,
        ...(unreasoned ? { unreasoned: true as const } : {}),
      });
    }
    last.set(k, r);
  }
  return out;
}

/**
 * The GM's re-rolls a label alone parts: two rolls alike in all but their `--label`, with nothing
 * between them. A label marks a separate roll for every view, but a label the party never reads
 * (a --gm roll's) must not hide a peek from the GM (review m10-fixes-9 P3-3).
 */
export function labelledRepeatsOf(
  dice: readonly DiceLine[],
  events: readonly EventLine[],
): Map<string, Reroll> {
  const keyed = rerollsOf(dice, events, { gm: true });
  const labels = new Map(
    dice.flatMap((d) => (d.type === "roll" ? [[d.id, d.label]] : [])),
  );
  return new Map(
    [...rerollsOf(dice, events, { gm: true }, null, null, false)].filter(
      ([id, r]) =>
        !keyed.has(id) &&
        reasonKey(labels.get(id) ?? "") !== reasonKey(labels.get(r.of) ?? ""),
    ),
  );
}

/**
 * The events that part a roll from the same roll made again: every story event no undo took
 * back, but a change by hand (EventSpec.handChange) that puts a counter or a condition back as it
 * was before a check's effect changed it, since the last parting event. A check, a hand fix of
 * what it did, and the same check again is still a re-roll (review m9-effects P2-3). A player
 * view reads only the events it shows: one it does not show neither parts two rolls nor changed
 * anything it held. But an event written before Bardo recorded who saw its kind
 * (EventSpec.unrecorded) reads as it did then: where the log cannot tell, no re-roll is flagged
 * (review m10-fixes-6 P3-2).
 */
function partingEvents(
  events: readonly EventLine[],
  view: RerollView,
): {
  parting: number[];
  /** Each hand change that put something back, and the events whose change it put back. */
  putBack: { readonly seq: number; readonly of: ReadonlySet<number> }[];
} {
  const undone = undoneSeqs(events);
  const out: number[] = [];
  const putBack: { seq: number; of: Set<number> }[] = [];
  // each counter or condition a check's effect changed since the last parting event: each value
  // before, and the events that changed it from that value
  const before = new Map<string, Map<string, Set<number>>>();
  const keyOf = (c: HeldChange) => `${c.kind}:${c.holder}#${c.key}`;
  for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
    if (e.undoes !== null || undone.has(e.seq)) continue;
    const spec = eventSpecOf(e);
    // an event older than the record of who saw it parts the rolls in every view, as it did then
    if (!view.gm && !view.shows(e) && spec?.unrecorded?.(e.data) !== true)
      continue;
    // a party view reads conditions in the party's world (no --gm change, and the rest as it had
    // them), and counters by the values it reads: none of a secret one
    const held = (spec?.held?.(e.data) ?? []).flatMap((c): HeldChange[] => {
      if (view.gm) return [c];
      if (c.kind === "counter") {
        const was = view.counterBefore?.(c.holder, c.key, c.before, e.seq);
        return was === undefined
          ? [c]
          : was === "hidden"
            ? []
            : [{ ...c, before: was }];
      }
      if (c.kind !== "condition") return [c];
      return c.gm ? [] : [{ ...c, ...(c.seen ?? {}) }];
    });
    if (!isStoryEvent(e)) {
      for (const c of held) {
        const k = keyOf(c);
        const was = before.get(k) ?? new Map<string, Set<number>>();
        const by = was.get(String(c.before)) ?? new Set<number>();
        by.add(e.seq);
        was.set(String(c.before), by);
        before.set(k, was);
      }
      continue;
    }
    const of = new Set<number>();
    if (spec?.handChange === true)
      for (const c of held)
        if (c.before !== c.after)
          for (const seq of before.get(keyOf(c))?.get(String(c.after)) ?? [])
            of.add(seq);
    if (of.size) {
      putBack.push({ seq: e.seq, of });
      continue;
    }
    out.push(e.seq);
    before.clear();
  }
  return { parting: out, putBack };
}

/**
 * Would a new roll repeat one already in the log, as its own output sees it: the GM's for a
 * GM-only roll, else the party's, which `shows` the events it sees, or reads the log as a whole
 * player view does (RerollView)?
 */
export function rerollOf(
  dice: readonly DiceLine[],
  events: readonly EventLine[],
  draft: Pick<RollLine, "who" | "reason" | "expr" | "check" | "seq" | "id"> &
    Pick<Partial<RollLine>, "gm" | "table" | "label">,
  shows: ((e: EventLine) => boolean) | PlayerRerollView,
  /** The party, and the sides the new roll's event will record: what a player view keys it on. */
  party?: { readonly party: readonly string[]; readonly sides: RollSides },
): Reroll | null {
  const probe: RollLine = {
    ...draft,
    v: 1,
    type: "roll",
    ts: "",
    minute: 0,
    terms: [],
    total: 0,
  };
  return (
    rerollsOf(
      [...dice, probe],
      events,
      draft.gm === true
        ? { gm: true }
        : {
            ...(typeof shows === "function"
              ? { gm: false as const, shows }
              : shows),
            ...(party ? { party: party.party } : {}),
          },
      draft.id,
      party?.sides ?? null,
    ).get(draft.id) ?? null
  );
}

export const voidedRolls = (dice: readonly DiceLine[]) =>
  new Set(dice.filter((d) => d.type === "void").map((d) => d.id));

export type LogRepair =
  | {
      readonly ok: true;
      readonly kept: string;
      readonly damaged: string;
      readonly line: number;
    }
  | { readonly ok: false; readonly line: number; readonly reason: string };

/**
 * What `check --fix` may do to a log: null when every line parses; a repair when the only
 * damage is a torn last line (a partial line, or a partial line followed by a complete copy
 * of the same record, which is what recovery leaves after a crash mid-append); a refusal for
 * anything else, which needs a person.
 */
export function logRepair<T>(
  text: string,
  parse: (line: string) => T | null,
): LogRepair | null {
  const lines = text.split("\n");
  const bad = lines.flatMap((l, i) =>
    l.trim() !== "" && parse(l) === null ? [{ i, frag: l }] : [],
  );
  const [first] = bad;
  if (first === undefined) return null;
  const { i, frag } = first;
  if (bad.length > 1)
    return { ok: false, line: i + 1, reason: "more than one line is damaged" };
  let partial = false;
  try {
    JSON.parse(frag);
  } catch {
    partial = true;
  }
  if (!partial)
    return {
      ok: false,
      line: i + 1,
      reason: "the line is complete but is not a valid record",
    };
  const start = lines.slice(0, i).reduce((n, l) => n + l.length + 1, 0);
  const rest = lines.slice(i + 1);
  const blank = (ls: readonly string[]) => ls.every((l) => l.trim() === "");
  if (blank(rest))
    return {
      ok: true,
      kept: text.slice(0, start),
      damaged: text.slice(start),
      line: i + 1,
    };
  const [next = "", ...afterNext] = rest;
  if (blank(afterNext) && next.length > frag.length && next.startsWith(frag))
    return {
      ok: true,
      kept: text.slice(0, start) + text.slice(start + frag.length + 1),
      damaged: `${frag}\n`,
      line: i + 1,
    };
  return {
    ok: false,
    line: i + 1,
    reason: "the damaged line is not a torn last line",
  };
}
