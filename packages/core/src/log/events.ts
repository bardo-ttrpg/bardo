// The two append-only logs under .bardo/. Every line is one JSON object with a version, so a
// later Bardo can read old campaigns.
//
//   events.jsonl  one line per command that changed the campaign: what changed (before and
//                 after hashes of every file), which rolls it made, what it undid.
//   dice.jsonl    one line per roll, and a "void" line when undo voids a roll. Rolls are
//                 never erased.
import type { RolledTerm } from "../dice/expr.ts";

export const LOG_VERSION: 1 = 1;

export interface FileChange {
  readonly path: string;
  readonly before: string | null; // sha256 of the content, null: the file did not exist
  readonly after: string | null;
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
}

export interface VoidLine {
  readonly v: 1;
  readonly type: "void";
  readonly id: string; // the roll voided
  readonly seq: number; // the undo event that voided it
  readonly ts: string;
}

export type DiceLine = RollLine | VoidLine;

const isObj = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);
const isNat = (x: unknown): x is number =>
  Number.isSafeInteger(x) && (x as number) >= 0;
const isStr = (x: unknown): x is string => typeof x === "string";
const isHash = (x: unknown) =>
  x === null || (isStr(x) && /^[0-9a-f]{64}$/.test(x));

export function parseEventLine(text: string): EventLine | null {
  let o: unknown;
  try {
    o = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObj(o) || o.v !== LOG_VERSION) return null;
  if (
    !isNat(o.seq) ||
    o.seq < 1 ||
    !isStr(o.id) ||
    !isStr(o.ts) ||
    !isNat(o.minute)
  )
    return null;
  if (!isStr(o.command) || !isStr(o.summary) || !isObj(o.data)) return null;
  if (
    !Array.isArray(o.files) ||
    !o.files.every(
      (f) => isObj(f) && isStr(f.path) && isHash(f.before) && isHash(f.after),
    )
  )
    return null;
  if (!Array.isArray(o.rolls) || !o.rolls.every(isStr)) return null;
  if (
    !(o.undoes === null || isNat(o.undoes)) ||
    typeof o.undoable !== "boolean"
  )
    return null;
  return o as unknown as EventLine;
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
    !isNat(o.seq) ||
    !isStr(o.ts)
  )
    return null;
  if (o.type === "void") return o as unknown as VoidLine;
  if (o.type !== "roll") return null;
  if (
    !isStr(o.expr) ||
    !Number.isSafeInteger(o.total) ||
    !Array.isArray(o.terms)
  )
    return null;
  if (
    !(o.who === null || isStr(o.who)) ||
    !(o.reason === null || isStr(o.reason))
  )
    return null;
  if (!(o.check === null || isStr(o.check)) || !isNat(o.minute)) return null;
  return o as unknown as RollLine;
}

export interface ParsedLog<T> {
  readonly lines: readonly T[];
  readonly bad: readonly number[]; // 1-based line numbers that did not parse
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

/** The event `undo` would reverse: the latest undoable one not yet undone. */
export function undoTarget(events: readonly EventLine[]): EventLine | null {
  const undone = undoneSeqs(events);
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i] as EventLine;
    if (e.undoable && e.undoes === null && !undone.has(e.seq)) return e;
  }
  return null;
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

// ---- re-rolls --------------------------------------------------------------------------
// A roll repeats an earlier one when the same roller rolls for the same reason (or, without a
// reason, the same expression) and nothing happened in the story in between. Undo is not a
// story event, so undoing a roll and rolling again is a re-roll. Undone story events do not
// count either.
const NOT_STORY = new Set(["roll", "undo", "accept", "init"]);
const normal = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
const rollKey = (r: Pick<RollLine, "who" | "reason" | "expr" | "check">) =>
  `${r.who ?? ""}|${r.check ?? ""}|${r.reason === null ? `expr:${r.expr}` : `why:${normal(r.reason)}`}`;

/** Map from a roll id to the id of the earlier roll it repeats. */
export function findRerolls(
  dice: readonly DiceLine[],
  events: readonly EventLine[],
): Map<string, string> {
  const undone = undoneSeqs(events);
  const story = events
    .filter((e) => !NOT_STORY.has(e.command) && !undone.has(e.seq))
    .map((e) => e.seq);
  const rolls = dice
    .filter((d): d is RollLine => d.type === "roll")
    .sort((a, b) => a.seq - b.seq);
  const out = new Map<string, string>();
  const last = new Map<string, RollLine>();
  let s = 0;
  const sorted = [...story].sort((a, b) => a - b);
  for (const r of rolls) {
    while (s < sorted.length && (sorted[s] as number) < r.seq) {
      last.clear();
      s++;
    }
    const k = rollKey(r);
    const prev = last.get(k);
    if (prev) out.set(r.id, prev.id);
    last.set(k, r);
  }
  return out;
}

/** Would a new roll repeat one already in the log? */
export function rerollOf(
  dice: readonly DiceLine[],
  events: readonly EventLine[],
  draft: Pick<RollLine, "who" | "reason" | "expr" | "check" | "seq" | "id">,
): string | null {
  const probe = {
    ...draft,
    v: 1,
    type: "roll",
    ts: "",
    minute: 0,
    terms: [],
    total: 0,
  } as RollLine;
  return findRerolls([...dice, probe], events).get(draft.id) ?? null;
}

export const voidedRolls = (dice: readonly DiceLine[]) =>
  new Set(dice.filter((d) => d.type === "void").map((d) => d.id));
