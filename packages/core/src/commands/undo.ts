import { isManagedPath, validateWrite } from "../campaign/fileKinds.ts";
import { AGENT_FILE_STEMS_TEXT, isAgentFileName } from "../campaign/path.ts";
import {
  ENTITY_FOLDERS,
  type EntityHeader,
  parseEntityFile,
} from "../entity/entityFile.ts";
import { type Refusal, refuse } from "../errors.ts";
import { isRecord } from "../guards.ts";
import { isSha256, type Sha256, sha256Hex } from "../hash.ts";
import type { Claim } from "../knowledge/knowledge.ts";
import type { DiceLine, EventLine } from "../log/events.ts";
import { isSeq, undoTarget } from "../log/events.ts";
import { firedKey } from "../playerView/reply.ts";
import { undoneAsSeen } from "../playerView/undo.ts";
import { stripGmOnly } from "../secrets.ts";
import { sightLogOf } from "../sight/perceive.ts";
import { type Sight, type SightHeld, tokenIds } from "../sight/sight.ts";
import { engineHash, parseEngine } from "../state.ts";
import { GM_TABLE } from "../tables/table.ts";
import type { Lens, Shown } from "../views/lens.ts";
import { perceivedBy } from "../world/perception.ts";
import type { CommitContext, Entity } from "../world.ts";
import { eventContext, shownEvent } from "./history.ts";
import { engineOf, type FileWrite, type Plan, plan } from "./plan.ts";

export interface UndoOutput {
  readonly undid: number;
  readonly command: string;
  readonly summary: string;
  readonly files: readonly string[];
  /** What each file held before the undone event: what undo writes back. */
  readonly before?: Readonly<Record<string, string | null>>;
  readonly voided: readonly string[];
  readonly seq: number;
}

/** The view an undo is named through, or null when it cannot be built (nothing is named). */
export interface UndoViewing {
  readonly lens: Lens;
  readonly entities: ReadonlyMap<string, Entity>;
  /** The viewers' knowledge claims, for what they believed of a changed fact (none when absent). */
  readonly claims?: readonly Claim[];
}

/**
 * A file undo restored, as the view may see it: an entity file by the entity's display name,
 * a knowledge file by its holder's, with the path only when it gives nothing away; any other
 * file (bardo.json, a session log) by its path. Without a view nothing is named. `prior` is
 * the file before the undo, to name an entity the undo removes.
 */
export function restoredFile(
  path: string,
  view: UndoViewing | null,
  prior: string | null,
): { name: string; id?: string; path?: string } {
  if (view === null) return { name: "a file" };
  const { lens, entities } = view;
  if (path.startsWith("knowledge/")) {
    const s = lens.display(path.slice("knowledge/".length, -".md".length));
    const name = `knowledge of ${s.name}`;
    return s.id === undefined ? { name } : { name, id: s.id, path };
  }
  const folder = path.split("/")[0] ?? "";
  if (!ENTITY_FOLDERS.includes(folder)) return { name: path, path };
  const now = [...entities.values()].find((e) => e.path === path)?.header;
  let header = now;
  if (!header && prior !== null)
    try {
      header = parseEntityFile(prior).header ?? undefined;
    } catch {
      header = undefined;
    }
  if (!header) return { name: "an entity file" };
  const s: Shown = lens.display(header.id, header);
  return s.id === undefined ? { name: s.name } : { ...s, path };
}

/**
 * What undo shows: the undone event's summary only as the view would show that event (hidden
 * when it does not show it at all), and the restored files named through restoredFile: a path
 * holds an id, and an id can give a hidden name away (review r3 F5). A player view hears only of
 * files near its viewers (nearViewers): a file elsewhere would tell whom the event touched where
 * no party member saw it (review m9-effects). Of an event a player view does not show it learns
 * no command, file or roll, whatever hid it (a --gm command, an add, a secret set, a clue not
 * found): which command, which files and how many rolls would tell what it was (review
 * m10-fixes-4 P2-1).
 */
export function undoView(
  o: UndoOutput,
  view: UndoViewing | null,
  events: readonly EventLine[],
  prior: ReadonlyMap<string, string | null>,
  dice: readonly DiceLine[] = [],
) {
  const near = view ? nearViewers(view) : () => true;
  const target = events.find((e) => e.seq === o.undid);
  const log =
    view === null || view.lens.kind === "gm"
      ? null
      : sightLogOf(view.lens, { events, dice, claims: view.claims ?? [] });
  const line =
    view === null || target === undefined
      ? null
      : log === null
        ? shownEvent(view.lens, target, eventContext(events, []))
        : undoneAsSeen(log, o.undid, view.lens);
  const shown = line?.summary ?? null;
  const gmOnly = shown === null && view?.lens.kind !== "gm";
  const seen = log?.find((s) => s.seq === o.undid)?.sight ?? null;
  const gmEnds =
    log === null || target === undefined
      ? () => false
      : unseenEndsOf(target, seen?.held ?? []);
  // a player view hears undo give back only what its sight of the event held (fileInSight),
  // and only the rolls its sight showed (a GM-only die in an event it saw is none of them)
  const sawFile =
    log === null || view === null
      ? () => true
      : fileInSight(seen, target, view);
  const { before, ...rest } = o;
  return {
    ...rest,
    // a line that stands in for an event names the command it reads as, never the event's own
    command: gmOnly ? null : (line?.command ?? o.command),
    files: gmOnly
      ? []
      : o.files
          .filter((path) => near(path, prior.get(path) ?? null))
          .filter((path) => sawFile(path, prior.get(path) ?? null))
          .filter(
            (path) =>
              !gmEnds(path, prior.get(path) ?? null, before?.[path] ?? null),
          )
          .filter(
            (path) =>
              !view ||
              view.lens.kind === "gm" ||
              !prior.has(path) ||
              before === undefined ||
              !Object.hasOwn(before, path) ||
              !gmJournalOnly(
                path,
                prior.get(path) ?? null,
                before[path] ?? null,
              ),
          )
          .map((path) =>
            // a thread's or clue's path holds its id: of an event the view did not see, it would
            // tell that one exists
            shown === null && /^story\/(?:threads|clues)\//.test(path)
              ? { name: "a story file" }
              : restoredFile(path, view, prior.get(path) ?? null),
          ),
    voided:
      gmOnly || (log !== null && seen === null)
        ? []
        : log === null
          ? o.voided
          : o.voided.filter((id) => seen?.rolls.includes(id)),
    summary: shown,
    hidden: shown === null,
  };
}
export type UndoView = ReturnType<typeof undoView>;

/** The commands whose events run the clock: what they write beyond entities, time passing writes. */
export const PASSES_TIME: ReadonlySet<string> = new Set([
  "time",
  "move",
  "travel",
  "downtime",
  "fight",
]);

/**
 * Whether a restored file is one the view's sight of the undone event showed a change to, by what
 * the sight shows of it, so the undo of a stand-in reads as the undo of the command it stands in
 * for (an NPC's journey or downtime as time passing, a journey seen leaving as a move):
 * - an entity's file (or its knowledge) when the sight names it, holds news of its conditions,
 *   counters or facts, visited it, or it is one of the view's own; of an old record, which
 *   stored no sight, also those who stood with one of the view's characters;
 * - of an event that runs the clock, whose stand-ins read as time passing or a move, any other
 *   file only when its sight shows a consequence firing, which is what time passing writes there;
 * - of any other event, any other file only when the sight reads under the event's own command:
 *   its stand-ins (a defeat by a counter or a roll) read under another. Whether a line stands in
 *   is not stored in the sight: that would itself tell an NPC's journey from the GM's time.
 */
function fileInSight(
  sight: Sight | null,
  target: EventLine | undefined,
  view: UndoViewing,
) {
  if (sight === null || target === undefined) return () => false;
  // those a seen firing names are there only as its witnesses (its place, those standing there):
  // a firing writes knowledge and the journal, never an entity file, so they show no entity's
  // change; the line names those it acts on with tokens of their own
  const seenFired = new Set(sight.fired ?? []);
  const firingOnly = new Set(
    (Array.isArray(target.data.fired) ? target.data.fired : []).flatMap((f) =>
      isRecord(f) &&
      typeof f.id === "string" &&
      seenFired.has(firedKey({ ...f, id: f.id }))
        ? [
            ...(Array.isArray(f.witnesses) ? f.witnesses : []),
            ...(typeof f.place === "string" ? [f.place] : []),
          ].filter((x): x is string => typeof x === "string")
        : [],
    ),
  );
  const inLine = sight.line === null ? new Set<string>() : tokenIds(sight.line);
  const changed = new Set<string>([
    ...view.lens.viewers,
    ...sight.names
      .map((n) => n.id)
      .filter((id) => !firingOnly.has(id) || inLine.has(id)),
    ...(sight.held ?? []).map((h) => h.holder),
    ...(sight.conditions ?? []).map((c) => c.holder),
    ...(sight.facts ?? []).map((f) => f.holder),
    ...(sight.visits ?? []),
  ]);
  // a knowledge file is also the firing's: those it names learned of it
  const knew = new Set([...changed, ...sight.names.map((n) => n.id)]);
  const ids = changed;
  const witnesses = Array.isArray(target.data.witnesses)
    ? target.data.witnesses.filter((w): w is string => typeof w === "string")
    : [];
  if (
    target.sights === undefined &&
    target.command === "record" &&
    sight.line !== null &&
    witnesses.some((w) => view.lens.viewers.includes(w))
  )
    for (const w of witnesses) {
      ids.add(w);
      knew.add(w);
    }
  const other = PASSES_TIME.has(target.command)
    ? (sight.fired ?? []).length > 0
    : sight.command === target.command;
  return (path: string, prior: string | null) => {
    if (path.startsWith("knowledge/"))
      return knew.has(path.slice("knowledge/".length, -".md".length));
    const folder = path.split("/")[0] ?? "";
    if (!ENTITY_FOLDERS.includes(folder)) return other;
    const id = entityIdAt(path, view.entities, prior);
    return id !== null && ids.has(id);
  };
}

/** The id of the entity a file holds: as it stands, or as it stood before undo removes it. */
function entityIdAt(
  path: string,
  entities: ReadonlyMap<string, Entity>,
  prior: string | null,
): string | null {
  const now = [...entities.values()].find((e) => e.path === path);
  if (now) return now.header.id;
  if (prior === null) return null;
  try {
    return parseEntityFile(prior).header?.id ?? null;
  } catch {
    return null;
  }
}

/**
 * Whether undo changes a session journal (sessions/<date>.md) only in its GM-only part: a GM-only
 * consequence that fired, which writes there and nowhere a player view reads. Undo of the same
 * event without it restores no journal, so a player view must not hear of it either (review
 * m10-fixes-2, noninterference).
 */
function gmJournalOnly(
  path: string,
  now: string | null,
  restored: string | null,
) {
  if (!/^sessions\/\d{4}-\d{2}-\d{2}\.md$/.test(path)) return false;
  const shown = (text: string | null) =>
    text === null
      ? ""
      : stripGmOnly(text)
          .split("\n")
          .filter((l) => l.startsWith("- "))
          .join("\n");
  return shown(now) === shown(restored);
}

/**
 * Whether undo restores an entity file only from ends the view did not see in the undone event
 * (none in its sight's `held`): the end of what a --gm change did, or of a condition the view
 * never knew of (time/masks.ts, perceive.ts heldSeen). Undo of the same event without them
 * writes no such file, so a player view must not hear of it either (review m9-fixes-2,
 * noninterference; the second found at 40 runs in m10b).
 */
function unseenEndsOf(target: EventLine, held: readonly SightHeld[]) {
  const seenHeld = new Set(
    held.flatMap((h) =>
      h.kind === "condition" ? [`${h.holder}#${h.key}`] : [],
    ),
  );
  const ended = Array.isArray(target.data.ended) ? target.data.ended : [];
  const unseen = new Set(
    ended.flatMap((x) =>
      isRecord(x) &&
      typeof x.holder === "string" &&
      typeof x.condition === "string" &&
      !seenHeld.has(`${x.holder}#${x.condition}`)
        ? [`${x.holder}#${x.condition}`]
        : [],
    ),
  );
  // a holder an end the view sees wrote too: that file is named, as it would be without the others
  const seen = new Set(
    held.flatMap((h) => (h.kind === "condition" ? [h.holder] : [])),
  );
  if (unseen.size === 0) return () => false;
  const header = (text: string | null) => {
    if (text === null) return null;
    try {
      return parseEntityFile(text).header ?? null;
    } catch {
      return null;
    }
  };
  return (_path: string, now: string | null, was: string | null) => {
    const a = header(now);
    const b = header(was);
    if (a === null || b === null || a.id !== b.id || seen.has(a.id))
      return false;
    const changed = [
      ...a.conditions.filter((c) => !b.conditions.includes(c)),
      ...b.conditions.filter((c) => !a.conditions.includes(c)),
    ];
    return (
      changed.length > 0 &&
      changed.every((c) => unseen.has(`${a.id}#${c}`)) &&
      JSON.stringify({ ...a, conditions: [] }) ===
        JSON.stringify({ ...b, conditions: [] })
    );
  };
}

/**
 * Whether a player view may hear that undo restored a file: any file but a person's, a thing's
 * or a knowledge file; one of those only when it is a viewer's, or its holder is or was where a
 * viewer is (as the file was before the undo, or is now). Elsewhere, a restored file would tell
 * whom the undone event touched where no party member saw it (a condition ending on time, an
 * NPC's counter).
 */
const nearViewers = ({ lens, entities }: UndoViewing) => {
  if (lens.kind === "gm") return () => true;
  // as the header stands (now, or before the undo), among everyone else as they stand now
  const near = (h: EntityHeader | undefined) => {
    if (h === undefined) return false;
    if (lens.viewers.includes(h.id)) return true;
    const e = entities.get(h.id);
    const as: Entity = { path: e?.path ?? "", body: e?.body ?? "", header: h };
    const standing =
      e?.header === h ? entities : new Map(entities).set(h.id, as);
    return perceivedBy(lens.viewers, as, standing, lens.party);
  };
  return (path: string, prior: string | null) => {
    if (path.startsWith("knowledge/")) {
      const holder = path.slice("knowledge/".length, -".md".length);
      return (
        lens.viewers.includes(holder) || near(entities.get(holder)?.header)
      );
    }
    const folder = path.slice(0, path.indexOf("/"));
    if (!ENTITY_FOLDERS.includes(folder) || folder === "places") return true;
    let was: EntityHeader | undefined;
    if (prior !== null)
      try {
        was = parseEntityFile(prior).header ?? undefined;
      } catch {
        was = undefined;
      }
    const now = [...entities.values()].find((e) => e.path === path)?.header;
    return near(now) || near(was);
  };
};

/** .bardo/undo/<seq>.json: what each file held before event <seq>. */
export interface UndoBlob {
  readonly v: 1;
  readonly seq: number;
  readonly files: readonly {
    readonly path: string;
    readonly before: string | null;
    readonly after: Sha256 | null;
  }[];
  readonly state?: {
    readonly before: Readonly<Record<string, unknown>>;
    readonly after: Sha256;
  };
}

export const UNDO_KEEP = 200;
export const undoBlobPath = (seq: number) => `.bardo/undo/${seq}.json`;

/**
 * A path a command, a journal replay or an undo may write: exactly a file name Bardo itself
 * writes. bardo.json; an entity, knowledge or rule file named by a valid id; a session log named
 * by its date; the fixed world and story files. Never .bardo/, the guides `init` writes once, or any other
 * name, in a tracked folder or not, that an agent or editor loads (`sessions/CLAUDE.md`,
 * `.claude/settings.json`, `.mcp.json`), nor a file an agent loads as instructions in any case and
 * any folder (`npcs/Agents.md`), which a case-insensitive file system aliases to one.
 */
export const isWritablePath = (path: string): boolean =>
  isManagedPath(path) && !isAgentFilePath(path);

/** The last segment of the path names a file an agent loads as instructions. */
export const isAgentFilePath = (path: string): boolean =>
  isAgentFileName(path.slice(path.lastIndexOf("/") + 1));

/** The refusal for a write to such a file: Bardo reads it, never writes it. */
export const refuseAgentFile = (path: string): Refusal =>
  refuse(
    "AGENT_FILE_NAME",
    `${path} is named like a file a coding agent loads as instructions (${AGENT_FILE_STEMS_TEXT}), so Bardo reads it but will not write it.`,
    "Rename the file and its id by hand (for example to claude-2, and fix every at: and exit that names it), then run bardo check.",
  );

/**
 * Where .bardo/state.json changed outside Bardo, as far as the undo images still kept can tell
 * (each records the state its event started from and the one it left; an undo leaves the state
 * the event it took back started from): before event `before`, whose start was not the state the
 * log had left, or after the last event (`before` null), when the file is not the state that left.
 * Null: no such change, or none the images can show. Undo refuses on the same test, and a hand edit
 * that a later command carried on is found here too (review m10-fixes-5 P3-2).
 */
export function stateEditedAt(
  events: readonly EventLine[],
  blob: (seq: number) => UndoBlob | null,
  engine: Parameters<typeof engineHash>[0],
): { readonly before: number | null } | null {
  const hashOf = (fields: Readonly<Record<string, unknown>>) => {
    const e = parseEngine(fields);
    return e === null ? null : engineHash(e);
  };
  let known: string | null = null;
  for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
    if (e.undoes !== null) {
      const target = blob(e.undoes);
      if (target === null) known = null;
      else if (target.state) known = hashOf(target.state.before);
      continue;
    }
    // an event undo cannot take back (accept, repair, the guide's write) changes no state
    if (!e.undoable) continue;
    const own = blob(e.seq);
    if (own === null) {
      known = null;
      continue;
    }
    if (!own.state) continue;
    if (known !== null && hashOf(own.state.before) !== known)
      return { before: e.seq };
    known = own.state.after;
  }
  return known !== null && known !== engineHash(engine)
    ? { before: null }
    : null;
}

/** Parses an undo image, refusing (null) any path a command may not write. */
export function parseUndoBlob(text: string): UndoBlob | null {
  try {
    return checkUndoBlob(JSON.parse(text));
  } catch {
    return null;
  }
}

/** The image's own fields are checked and the rest is passed through as found: keys this version does not know (a later one may add them) and the key order are kept, because recovery writes the image back. */
function checkUndoFile(f: unknown): UndoBlob["files"][number] | null {
  if (
    !isRecord(f) ||
    typeof f.path !== "string" ||
    !isManagedPath(f.path) ||
    !(f.before === null || typeof f.before === "string") ||
    validateWrite(f.path, f.before) !== null
  )
    return null;
  if (f.after !== null && !isSha256(f.after)) return null;
  return { ...f, path: f.path, before: f.before, after: f.after };
}

export function checkUndoBlob(o: unknown): UndoBlob | null {
  if (
    !isRecord(o) ||
    o.v !== 1 ||
    !isSeq(o.seq) ||
    o.seq < 1 ||
    !Array.isArray(o.files)
  )
    return null;
  const seen = new Set<string>();
  const files: UndoBlob["files"][number][] = [];
  for (const raw of o.files) {
    const f = checkUndoFile(raw);
    if (f === null || seen.has(f.path)) return null;
    seen.add(f.path);
    files.push(f);
  }
  if (o.state === undefined) return { ...o, v: 1, seq: o.seq, files };
  const st = o.state;
  if (
    !isRecord(st) ||
    !isRecord(st.before) ||
    parseEngine(st.before) === null ||
    !isSha256(st.after)
  )
    return null;
  return {
    ...o,
    v: 1,
    seq: o.seq,
    files,
    state: { ...st, before: st.before, after: st.after },
  };
}

export function decideUndo(
  world: {
    readonly events: readonly EventLine[];
    readonly blob: (seq: number) => UndoBlob | null;
    readonly currentHash: (path: string) => string | null;
    /** The GM-only tables' paths, which the refusal never names: undo answers in the party view. */
    readonly gmTablePaths?: ReadonlySet<string>;
    /** Whether the party's view shows an event (rerollView): the refusal names nothing of one it does not. */
    readonly shows: (e: EventLine) => boolean;
  },
  ctx: CommitContext,
): Plan<UndoOutput> | Refusal {
  const target = undoTarget(world.events);
  if (!target) return refuse("NOTHING_TO_UNDO");
  const blob = world.blob(target.seq);
  if (!blob || blob.seq !== target.seq)
    return refuse(
      "NOTHING_TO_UNDO",
      `The undo image of event ${target.seq} is missing or damaged.`,
      `Bardo keeps the last ${UNDO_KEEP} events.`,
    );
  // the image must hold what the log says the event changed: a hand-edited or forged image would
  // be written back as Bardo's own and undo would no longer be exact (#73). Every file in it
  // matches its log entry, and every file the log says changed is in it (the log also lists
  // files the event only read, and the image files an event wrote back unchanged).
  const logged = new Map(target.files.map((f) => [f.path, f]));
  const imaged = new Set(blob.files.map((f) => f.path));
  const forged =
    target.files.some((f) => f.before !== f.after && !imaged.has(f.path)) ||
    blob.files.some((f) => {
      const l = logged.get(f.path);
      return (
        l === undefined ||
        l.after !== f.after ||
        l.before !== (f.before === null ? null : sha256Hex(f.before))
      );
    });
  if (forged)
    return refuse(
      "BAD_UNDO",
      `The undo image of event ${target.seq} does not match what the log recorded: it was changed by hand.`,
      "Bardo will not restore it. Put the files back from a copy or version control.",
    );
  const agentFile = blob.files.find((f) => isAgentFilePath(f.path));
  if (agentFile) return refuseAgentFile(agentFile.path);
  const changed = blob.files
    .filter((f) => world.currentHash(f.path) !== f.after)
    .map((f) => f.path);
  const engine = engineOf(ctx);
  const restore = blob.state ? parseEngine(blob.state.before) : null;
  if (blob.state && engineHash(engine) !== blob.state.after)
    changed.push(".bardo/state.json");
  if (changed.length)
    return !world.shows(target)
      ? refuse(
          "UNDO_CONFLICT",
          `A file that event ${target.seq}, an event hidden from the party, wrote has changed since.`,
          "Run bardo check --gm, which names it. Undo takes the event back only from the file as the event left it: put that back by hand, then undo again; accepting the edit does not let undo through.",
        )
      : refuse(
          "UNDO_CONFLICT",
          `Changed since event ${target.seq}: ${[
            ...new Set(
              changed.map((p) => (world.gmTablePaths?.has(p) ? GM_TABLE : p)),
            ),
          ].join(", ")}.`,
          "Run bardo check, which names the files. Undo takes the event back only from the files as the event left them: put the change back by hand, then undo again. Accepting the edit with bardo check --accept does not let undo through.",
        );
  return plan({
    command: "undo",
    summary: `Undid event ${target.seq}: ${target.summary}`,
    data: { undid: target.seq, command: target.command },
    changes: blob.files.map(
      (f): FileWrite =>
        f.before === null
          ? { path: f.path, remove: true }
          : { path: f.path, content: f.before },
    ),
    voids: target.rolls,
    undoes: target.seq,
    undoable: false,
    ...(restore ? { state: restore } : {}),
    output: {
      undid: target.seq,
      command: target.command,
      summary: target.summary,
      files: blob.files.map((f) => f.path),
      before: Object.fromEntries(blob.files.map((f) => [f.path, f.before])),
      voided: target.rolls,
      seq: ctx.seq,
    },
  });
}
