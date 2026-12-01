import { fileKindOf } from "../campaign/fileKinds.ts";
import type { RolledTerm } from "../dice/expr.ts";
import type { Refusal, Warning } from "../errors.ts";
import type { Sha256 } from "../hash.ts";
import { defaultEngine, type EngineState } from "../state.ts";
import { COMMENT_MARK, LINE_CONTROL, PROSE_CONTROL } from "../text.ts";
import type { CommitContext } from "../world.ts";

export interface RollDraft {
  readonly id: string;
  readonly expr: string;
  readonly who: string | null;
  readonly reason: string | null;
  readonly check: string | null;
  readonly terms: readonly RolledTerm[];
  readonly total: number;
  readonly band?: string | null;
  /** A natural face of the rule set the band (a natural 20), not the total. */
  readonly naturalBand?: "top" | "bottom";
  readonly secretStat?: boolean;
  /** A GM-only roll: no player view shows it or its total. */
  readonly gm?: true;
  /** A roll on a table (bardo table roll, the oracle): the table whose entry it chose or filled in. */
  readonly table?: string;
  /** For the roll that chose an entry: the entry, every placeholder filled in. */
  readonly entry?: string;
  /** For the dice of a check's effect: the effect, as the rule states it (`hit: target hp -1d8`). */
  readonly effect?: string;
  /** A situational modifier added to the check's total, and why. */
  readonly mod?: number;
  readonly modReason?: string;
  /** The roll's public label (roll --label): every view that shows the roll shows it, and it keys the roll. */
  readonly label?: string;
  /**
   * Dice the campaign's seed and the day fix (the world's ticks, module simulation): rolling the
   * same days again rolls the same faces, so it is never a re-roll.
   */
  readonly seeded?: true;
}

/** A file a command writes: the text it will hold afterwards. */
export interface FileSet {
  readonly path: string;
  readonly content: string;
}

/** A file a command deletes. Only undo does, for a file that did not exist before the undone event. */
export interface FileRemoval {
  readonly path: string;
  readonly remove: true;
}

export type FileWrite = FileSet | FileRemoval;

export const isRemoval = (w: FileWrite): w is FileRemoval =>
  "remove" in w && w.remove === true;

/** What the file holds after the write: its text, or null when it is gone. The stored formats say null for gone. */
export const contentOf = (w: FileWrite): string | null =>
  isRemoval(w) ? null : w.content;

/** `Output` is the decision's answer, the envelope's `data` before a player view shapes it. */
export interface Plan<Output = unknown> {
  readonly command: string;
  readonly summary: string;
  readonly data: Readonly<Record<string, unknown>>;
  readonly changes: readonly FileWrite[];
  readonly adopt: readonly {
    readonly path: string;
    readonly hash: Sha256 | null;
  }[];
  readonly rolls: readonly RollDraft[];
  readonly voids: readonly string[];
  readonly undoes: number | null;
  readonly undoable: boolean;
  readonly state?: EngineState;
  readonly output: Output;
  readonly warnings: readonly Warning[];
}

/** A decision with nothing to do: the answer to show, and nothing to write. */
export interface Noop<Output = unknown> {
  readonly noop: true;
  readonly output: Output;
  readonly warnings?: readonly Warning[];
}

export const plan = <Output>(
  p: Partial<Plan<Output>> &
    Pick<Plan<Output>, "command" | "summary" | "output">,
): Plan<Output> => ({
  data: {},
  changes: [],
  adopt: [],
  rolls: [],
  voids: [],
  undoes: null,
  undoable: true,
  warnings: [],
  ...p,
});

export const engineOf = (ctx: CommitContext): EngineState =>
  ctx.state ?? { ...defaultEngine, clock: ctx.minute };

export const validLine = (s: string, max = 500) =>
  s.length > 0 &&
  s.length <= max &&
  s === s.trim() &&
  !LINE_CONTROL.test(s) &&
  !COMMENT_MARK.test(s);

export const validProse = (s: string, max = 8000) =>
  s.trim().length > 0 && s.length <= max && !PROSE_CONTROL.test(s);

/**
 * Whether Bardo can read back a file a command is about to write, with the same parser every
 * later command uses. Null when it can (or the file has no parser, like a session log); a
 * refusal otherwise: the cap code when a cap is passed, BAD_INPUT for anything else.
 */
export function validateWrite(
  path: string,
  content: string | null,
): Refusal | null {
  if (content === null) return null;
  return fileKindOf(path)?.validate?.(path, content) ?? null;
}
