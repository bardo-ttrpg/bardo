import {
  readKey,
  resolveNames,
  type SeenEvent,
  type Sight,
} from "../sight/sight.ts";
import {
  seenReasonKey,
  seenRerollBetween,
  seenRerolls,
  undoneIn,
} from "./rerolls.ts";

/**
 * How a player view names what it reads: an entity by id as the view knows it now (its shown-as
 * until it learns the name), and campaign text with what the view has not learned redacted. A
 * Lens is one.
 */
export interface Namer {
  readonly display: (id: string) => {
    readonly id?: string;
    readonly name: string;
  };
  readonly redact: (text: string) => string;
  /** A name written in text, by its entity and stamp (sight.ts nameToken), as the view reads it now. */
  readonly textName: (id: string, stamp: string, asWord?: boolean) => string;
}

/** A line of a sight as the view reads it now: its names resolved, its text redacted. */
export const readLine = (line: string, namer: Namer) =>
  namer.redact(resolveNames(line, namer));

interface Flag {
  readonly code: "REROLL";
  readonly message: string;
}

/**
 * A player view's history, from its sight log alone (ADR 0007): the events it saw, newest last,
 * each as it saw it, marked when undone or when one of its rolls repeats an earlier one the view
 * weighs; or, with `rolls`, the viewer's own rolls.
 */
export function playerHistory(
  log: readonly SeenEvent[],
  namer: Namer,
  opts: {
    readonly limit: number;
    readonly rolls: boolean;
    readonly view: "party" | "character" | "gm";
  },
) {
  const read = (t: string) => readLine(t, namer);
  const undone = undoneIn(log);
  const found = seenRerolls(log, (t) => readLine(t, namer));
  const warnings: Flag[] = [];
  const flag = (roll: string, of: string, seq: number) => {
    const r = found.get(roll);
    warnings.push({
      code: "REROLL",
      message: `Roll ${roll} (event ${seq}) repeats ${of} ${r ? seenRerollBetween(r) : "with nothing happening in between"}.`,
    });
  };
  if (opts.rolls) {
    const rolls = log.flatMap((s) =>
      (s.sight.dice ?? []).map((d) => ({ d, s })),
    );
    const shown = rolls.slice(-opts.limit).map(({ d, s }) => ({
      ...(d.target === undefined ? {} : { target: read(d.target) }),
      id: d.id,
      seq: s.seq,
      ts: s.ts,
      expr: d.expr,
      total: d.total,
      who: d.who,
      ...(d.forced
        ? { reason: null, forced: true }
        : { reason: d.reason === null ? null : read(d.reason) }),
      ...(d.label === undefined ? {} : { label: read(d.label) }),
      check: d.check,
      ...(d.table === undefined ? {} : { tableId: d.table }),
      ...(d.entry === undefined ? {} : { pickText: read(d.entry) }),
      ...(d.effect === undefined ? {} : { effect: read(d.effect) }),
      ...(d.mod === undefined || d.modReason === undefined
        ? {}
        : { mod: d.mod, modReason: read(d.modReason) }),
      voided: undone.has(s.seq),
      rerollOf: found.get(d.id)?.of ?? null,
    }));
    for (const r of shown) if (r.rerollOf) flag(r.id, r.rerollOf, r.seq);
    return {
      data: { view: opts.view, rolls: shown, total: rolls.length },
      warnings,
    };
  }
  const visible = log.flatMap((s) =>
    s.sight.line === null ? [] : [{ s, line: s.sight.line }],
  );
  const shown = visible.slice(-opts.limit).map(({ s, line }) => {
    const rolls = s.sight.rolls;
    const repeated = rolls.find((r) => found.has(r));
    const rerollOf = repeated ? (found.get(repeated)?.of ?? null) : null;
    if (repeated && rerollOf) flag(repeated, rerollOf, s.seq);
    return {
      seq: s.seq,
      id: s.id,
      ts: s.ts,
      command: s.sight.command,
      summary: readLine(line, namer),
      undone: undone.has(s.seq),
      rolls,
      rerollOf,
    };
  });
  return {
    data: { view: opts.view, events: shown, total: visible.length },
    warnings,
  };
}

/**
 * A sight as the view reads it now: every entity it names resolved as the view knows it (its
 * shown-as until it learns the name), every text redacted, every key read. What two sights must
 * agree on for the view to read them alike, whatever ids lie behind people it cannot tell apart.
 */
export function readSight(s: Sight, namer: Namer) {
  const name = (id: string) => namer.display(id).name;
  const read = (t: string) => readLine(t, namer);
  return {
    command: s.command,
    line: s.line === null ? null : readLine(s.line, namer),
    names: s.names.map((n) => ({ name: name(n.id), kind: n.kind })),
    visits: (s.visits ?? []).map(name),
    rolls: s.rolls,
    undoes: s.undoes ?? null,
    keys: (s.keys ?? []).map((k) => ({
      id: k.id,
      key: readKey(k.key, (t) => readLine(t, namer), seenReasonKey),
      blind: k.blind === true,
    })),
    held: (s.held ?? []).map((h) => ({ ...h, holder: name(h.holder) })),
    bookkeeping: s.bookkeeping === true,
    handChange: s.handChange === true,
    parts: s.parts === true,
    dice: (s.dice ?? []).map((d) => ({
      ...d,
      who: name(d.who),
      ...(d.target === undefined ? {} : { target: read(d.target) }),
      reason: d.reason === null ? null : read(d.reason),
      ...(d.label === undefined ? {} : { label: read(d.label) }),
      ...(d.entry === undefined ? {} : { entry: read(d.entry) }),
      ...(d.effect === undefined ? {} : { effect: read(d.effect) }),
      ...(d.modReason === undefined ? {} : { modReason: read(d.modReason) }),
    })),
  };
}
