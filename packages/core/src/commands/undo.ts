// bardo undo — restores the before-images of the latest event that can be undone. It refuses
// when a file changed since that event (UNDO_CONFLICT) rather than lose the change. Rolls are
// never erased: the event's rolls are voided in the dice log.
import { isSafePath } from "../campaign/path.ts";
import { type Refusal, refuse } from "../errors.ts";
import type { EventLine } from "../log/events.ts";
import { undoTarget } from "../log/events.ts";
import { engineHash, parseEngine } from "../state.ts";
import type { CommitContext } from "../world.ts";
import { engineOf, type Plan, plan } from "./plan.ts";

/** .bardo/undo/<seq>.json: what each file held before event <seq>. */
export interface UndoBlob {
  readonly v: 1;
  readonly seq: number;
  readonly files: readonly {
    readonly path: string;
    readonly before: string | null; // content; null: the file did not exist
    readonly after: string | null; // hash after the event
  }[];
  // The engine state (clock, fight, schedule) before the event, and the hash of its state
  // after, when the event changed it.
  readonly state?: {
    readonly before: Readonly<Record<string, unknown>>;
    readonly after: string;
  };
}

export const UNDO_KEEP = 200;
export const undoBlobPath = (seq: number) => `.bardo/undo/${seq}.json`;

/**
 * A path a command may write: campaign-relative, POSIX, no "..", no absolute or drive paths,
 * an allowed file name, and never Bardo's own .bardo/ folder. (The CLI store also refuses a
 * path that leaves the campaign through a symlink.)
 */
export const isWritablePath = (path: string) =>
  isSafePath(path) && path.split("/")[0] !== ".bardo";

const HASH = /^[0-9a-f]{64}$/;

/** Parses an undo image, refusing (null) any path a command may not write. */
export function parseUndoBlob(text: string): UndoBlob | null {
  try {
    return checkUndoBlob(JSON.parse(text));
  } catch {
    return null;
  }
}

export function checkUndoBlob(o: unknown): UndoBlob | null {
  const b = o as UndoBlob;
  if (
    typeof b !== "object" ||
    b === null ||
    b.v !== 1 ||
    !Number.isSafeInteger(b.seq) ||
    b.seq < 1 ||
    !Array.isArray(b.files)
  )
    return null;
  const seen = new Set<string>();
  for (const f of b.files) {
    if (
      typeof f !== "object" ||
      f === null ||
      typeof f.path !== "string" ||
      !isWritablePath(f.path) ||
      seen.has(f.path) ||
      !(f.before === null || typeof f.before === "string") ||
      !(f.after === null || (typeof f.after === "string" && HASH.test(f.after)))
    )
      return null;
    seen.add(f.path);
  }
  if (
    b.state !== undefined &&
    (typeof b.state !== "object" ||
      b.state === null ||
      parseEngine(b.state.before) === null ||
      typeof b.state.after !== "string" ||
      !HASH.test(b.state.after))
  )
    return null;
  return b;
}

export function decideUndo(
  world: {
    readonly events: readonly EventLine[];
    readonly blob: (seq: number) => UndoBlob | null;
    readonly currentHash: (path: string) => string | null;
  },
  ctx: CommitContext,
): Plan | Refusal {
  const target = undoTarget(world.events);
  if (!target) return refuse("NOTHING_TO_UNDO");
  const blob = world.blob(target.seq);
  if (!blob || blob.seq !== target.seq)
    return refuse(
      "NOTHING_TO_UNDO",
      `The undo image of event ${target.seq} is missing or damaged.`,
      `Bardo keeps the last ${UNDO_KEEP} events.`,
    );
  const changed = blob.files
    .filter((f) => world.currentHash(f.path) !== f.after)
    .map((f) => f.path);
  const engine = engineOf(ctx);
  const restore = blob.state ? parseEngine(blob.state.before) : null;
  if (blob.state && engineHash(engine) !== blob.state.after)
    changed.push(".bardo/state.json");
  if (changed.length)
    return refuse(
      "UNDO_CONFLICT",
      `Changed since event ${target.seq}: ${changed.join(", ")}.`,
      "Run bardo check, then fix the file by hand or accept it.",
    );
  return plan({
    command: "undo",
    summary: `Undid event ${target.seq}: ${target.summary}`,
    data: { undid: target.seq, command: target.command },
    changes: blob.files.map((f) => ({ path: f.path, content: f.before })),
    voids: target.rolls,
    undoes: target.seq,
    undoable: false,
    ...(restore ? { state: restore } : {}),
    output: {
      undid: target.seq,
      command: target.command,
      summary: target.summary,
      files: blob.files.map((f) => f.path),
      voided: target.rolls,
      seq: ctx.seq,
    },
  });
}
