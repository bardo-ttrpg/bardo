// bardo undo — restores the before-images of the latest event that can be undone. It refuses
// when a file changed since that event (UNDO_CONFLICT) rather than lose the change. Rolls are
// never erased: the event's rolls are voided in the dice log.
import { type Refusal, refuse } from "../errors.ts";
import type { EventLine } from "../log/events.ts";
import { undoTarget } from "../log/events.ts";
import type { CommitContext } from "../world.ts";
import { type Plan, plan } from "./plan.ts";

/** .bardo/undo/<seq>.json: what each file held before event <seq>. */
export interface UndoBlob {
  readonly v: 1;
  readonly seq: number;
  readonly files: readonly {
    readonly path: string;
    readonly before: string | null; // content; null: the file did not exist
    readonly after: string | null; // hash after the event
  }[];
}

export const UNDO_KEEP = 200;
export const undoBlobPath = (seq: number) => `.bardo/undo/${seq}.json`;

export function parseUndoBlob(text: string): UndoBlob | null {
  try {
    const o = JSON.parse(text) as UndoBlob;
    if (o.v !== 1 || !Number.isSafeInteger(o.seq) || !Array.isArray(o.files))
      return null;
    for (const f of o.files)
      if (
        typeof f.path !== "string" ||
        !(f.before === null || typeof f.before === "string") ||
        !(f.after === null || typeof f.after === "string")
      )
        return null;
    return o;
  } catch {
    return null;
  }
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
      `The undo image of event ${target.seq} is gone.`,
      `Bardo keeps the last ${UNDO_KEEP} events.`,
    );
  const changed = blob.files
    .filter((f) => world.currentHash(f.path) !== f.after)
    .map((f) => f.path);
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
