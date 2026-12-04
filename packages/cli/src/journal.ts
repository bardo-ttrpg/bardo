// The commit journal, .bardo/pending.json, and the state it ends with: their shapes and parsers.

import {
  checkUndoBlob,
  groupAt,
  isRecord,
  isSeq,
  isSha256,
  isWritablePath,
  parseDiceLine,
  parseEngine,
  parseEventLine,
  type Sha256,
  shardNumber,
  shardPath,
  type UndoBlob,
  validateWrite,
} from "@bardo/core";

export interface State {
  readonly bardo: 1;
  readonly revision: number;
  readonly clock: number;
  readonly [key: string]: unknown;
}

/**
 * One file a journal will write. `content` and `before` keep the keys of the stored
 * `.bardo/pending.json`: null content deletes the file, `before` is the hash the file had.
 */
export interface JournalWrite {
  readonly path: string;
  readonly content: string | null;
  readonly before: Sha256 | null;
}

export interface Journal {
  readonly v: 2;
  readonly seq: number;
  readonly writes: readonly JournalWrite[];
  readonly undo: UndoBlob | null;
  readonly prune: string | null;
  readonly event: string;
  readonly dice: readonly string[];
  readonly state: State;
  /** The entity index shards the commit writes (null content removes one); absent before M15. */
  readonly index?: readonly IndexWrite[];
}

export interface IndexWrite {
  readonly path: string;
  readonly content: string | null;
}

export const validState = (s: unknown): s is State =>
  isRecord(s) && s.bardo === 1 && isSeq(s.revision) && parseEngine(s) !== null;

/** A `state.json` text as a State, or null when it is not JSON or not a valid state. */
export const parseState = (text: string): State | null => {
  let s: unknown;
  try {
    s = JSON.parse(text);
  } catch {
    return null;
  }
  return validState(s) ? s : null;
};

const PRUNE_PATH = /^\.bardo\/undo\/(\d{1,15})\.json$/;

/** A record a journal appends to a JSONL log must stay one line of it. */
const oneLine = (record: string) => !/[\r\n]/.test(record);

export function parseJournal(text: string): Journal | null {
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(j) || j.v !== 2) return null;
  const { seq, writes: rawWrites, dice: rawDice, event, state } = j;
  if (
    !isSeq(seq) ||
    seq < 1 ||
    !Array.isArray(rawWrites) ||
    !Array.isArray(rawDice) ||
    typeof event !== "string" ||
    !validState(state) ||
    state.revision !== seq
  )
    return null;
  const writes: JournalWrite[] = [];
  const seen = new Set<string>();
  for (const w of rawWrites) {
    if (
      !isRecord(w) ||
      typeof w.path !== "string" ||
      !isWritablePath(w.path) ||
      seen.has(w.path) ||
      !(w.content === null || typeof w.content === "string") ||
      !(w.before === null || isSha256(w.before)) ||
      validateWrite(w.path, w.content) !== null
    )
      return null;
    seen.add(w.path);
    writes.push({ path: w.path, content: w.content, before: w.before });
  }
  let undo: UndoBlob | null = null;
  if (j.undo !== null) {
    undo = checkUndoBlob(j.undo);
    if (!undo || undo.seq !== seq) return null;
  }
  let prune: string | null = null;
  if (j.prune !== null) {
    const p = j.prune;
    const m = typeof p === "string" ? PRUNE_PATH.exec(p) : null;
    if (typeof p !== "string" || !m) return null;
    const n = Number(groupAt(m, 1));
    if (n < 1 || n >= seq) return null;
    prune = p;
  }
  const ev = oneLine(event) ? parseEventLine(event) : null;
  if (!ev || ev.seq !== seq) return null;
  const dice: string[] = [];
  for (const d of rawDice) {
    const line = typeof d === "string" && oneLine(d) ? parseDiceLine(d) : null;
    if (typeof d !== "string" || !line || line.seq !== seq) return null;
    dice.push(d);
  }
  // the index is derived: a shard write this Bardo cannot use (another Bardo's, damaged) never
  // blocks the replay of the event; it is left out, and rollForward removes any shard it cannot read
  const index: IndexWrite[] = [];
  for (const w of Array.isArray(j.index) ? j.index : []) {
    const n =
      isRecord(w) && typeof w.path === "string" ? shardNumber(w.path) : null;
    if (n === null || !isRecord(w) || index.some((o) => o.path === w.path))
      continue;
    index.push({
      path: shardPath(n),
      content: typeof w.content === "string" ? w.content : null,
    });
  }
  return {
    v: 2,
    seq,
    writes,
    undo,
    prune,
    event,
    dice,
    state,
    ...(index.length ? { index } : {}),
  };
}
