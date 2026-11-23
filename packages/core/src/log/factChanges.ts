import type { Scalar } from "../entity/entityFile.ts";
import { isRecord } from "../guards.ts";

/** One fact a set changed, as its event keeps it: an open value, or only that a secret changed. */
export interface FactChange {
  readonly key: string;
  /** The open value before and after; null when there was none (absent, or secret). */
  readonly before: Scalar | null;
  readonly after: Scalar | null;
  /** The change was to a secret: fact; its values are not kept in the log. */
  readonly secret: boolean;
}

const valueText = (v: Scalar) =>
  typeof v === "string" ? JSON.stringify(v) : String(v);

/** One open change in words: `mood "calm" to "glad"`, `mood set to "glad"`, `mood unset (was "calm")`. */
export function changeText(
  key: string,
  before: Scalar | null,
  after: Scalar | null,
  arrow = "to",
): string {
  if (after === null)
    return before === null
      ? `${key} unset`
      : `${key} unset (was ${valueText(before)})`;
  return before === null
    ? `${key} set to ${valueText(after)}`
    : `${key} ${valueText(before)} ${arrow} ${valueText(after)}`;
}

/** The open changes of a set, as a sentence; null when it changed only secrets. */
export function openSummary(
  name: string,
  changes: readonly FactChange[],
): string | null {
  const open = changes.filter((c) => !c.secret);
  if (open.length === 0) return null;
  return `${name}: ${open.map((c) => changeText(c.key, c.before, c.after)).join(", ")}`;
}

const isScalar = (v: unknown): v is Scalar =>
  typeof v === "string" || typeof v === "number" || typeof v === "boolean";

/** A set event's changes, as its data holds them; [] for a line that does not hold them. */
export function factChangesOf(data: Readonly<Record<string, unknown>>) {
  const c = data.changes;
  if (!Array.isArray(c)) return [];
  return c.flatMap((x): FactChange[] =>
    isRecord(x) &&
    typeof x.key === "string" &&
    typeof x.secret === "boolean" &&
    (x.before === null || isScalar(x.before)) &&
    (x.after === null || isScalar(x.after))
      ? [{ key: x.key, before: x.before, after: x.after, secret: x.secret }]
      : [],
  );
}
