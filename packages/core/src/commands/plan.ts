// What a command decided: the files to write, the event to log, the rolls to append. The CLI
// store commits a Plan as one unit (lock, journal, undo image, atomic writes, logs).
import type { RolledTerm } from "../dice/expr.ts";
import type { Warning } from "../errors.ts";

export interface RollDraft {
  readonly id: string;
  readonly expr: string;
  readonly who: string | null;
  readonly reason: string | null;
  readonly check: string | null;
  readonly terms: readonly RolledTerm[];
  readonly total: number;
}

export interface FileWrite {
  readonly path: string;
  readonly content: string | null; // null deletes the file
}

export interface Plan {
  readonly command: string;
  readonly summary: string;
  // Stored in the event line. Keep it small: the files hold the state.
  readonly data: Readonly<Record<string, unknown>>;
  readonly changes: readonly FileWrite[];
  // Files whose current content is adopted as Bardo's own without writing them (check --accept).
  readonly adopt: readonly {
    readonly path: string;
    readonly hash: string | null;
  }[];
  readonly rolls: readonly RollDraft[];
  readonly voids: readonly string[];
  readonly undoes: number | null;
  readonly undoable: boolean;
  // The envelope's `data`.
  readonly output: unknown;
  readonly warnings: readonly Warning[];
}

export const plan = (
  p: Partial<Plan> & Pick<Plan, "command" | "summary" | "output">,
): Plan => ({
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

/** One line of text a command stores: a name, a reason, a recorded sentence. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are the point
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
export const validLine = (s: string, max = 500) =>
  s.length > 0 &&
  s.length <= max &&
  s === s.trim() &&
  !CONTROL.test(s) &&
  !/<!--|-->/.test(s);

/** Free prose for an entity body: several lines, no other control characters. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are the point
const PROSE_CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;
export const validProse = (s: string, max = 8000) =>
  s.trim().length > 0 && s.length <= max && !PROSE_CONTROL.test(s);
