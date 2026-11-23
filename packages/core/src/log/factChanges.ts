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
  /** An open change: what each holder believed before it (believedAt), absent in older logs. */
  readonly believed?: Believed;
}

/**
 * What the party and those who saw a set believed of a fact before it: `first` for a viewer
 * who knew of no change, and for each who did, the value and the event they knew it from.
 */
export interface Believed {
  readonly first: Scalar | null;
  readonly by: Readonly<
    Record<string, { readonly value: Scalar | null; readonly at: number }>
  >;
}

const valueText = (v: Scalar) =>
  typeof v === "string" ? JSON.stringify(v) : String(v);

/**
 * One open change in words: `mood "calm" to "glad"`, `mood set to "glad"`, `mood unset (was
 * "calm")`; `mood is "glad"` for a set to the value it held, which shows it to those who
 * believed otherwise.
 */
export function changeText(
  key: string,
  before: Scalar | null,
  after: Scalar | null,
  arrow = "to",
): string {
  if (before !== null && before === after)
    return `${key} is ${valueText(after)}`;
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

const isValue = (v: unknown): v is Scalar | null => v === null || isScalar(v);

function believedOf(x: unknown): Believed | undefined {
  if (!isRecord(x) || !isValue(x.first) || !isRecord(x.by)) return undefined;
  const by: Record<string, { value: Scalar | null; at: number }> = {};
  for (const [h, b] of Object.entries(x.by)) {
    if (!isRecord(b) || !isValue(b.value) || !Number.isSafeInteger(b.at))
      return undefined;
    by[h] = { value: b.value, at: b.at as number };
  }
  return { first: x.first, by };
}

/** A set event's changes, as its data holds them; [] for a line that does not hold them. */
export function factChangesOf(data: Readonly<Record<string, unknown>>) {
  const c = data.changes;
  if (!Array.isArray(c)) return [];
  return c.flatMap((x): FactChange[] => {
    if (
      !isRecord(x) ||
      typeof x.key !== "string" ||
      typeof x.secret !== "boolean" ||
      !isValue(x.before) ||
      !isValue(x.after)
    )
      return [];
    const believed = believedOf(x.believed);
    return [
      {
        key: x.key,
        before: x.before,
        after: x.after,
        secret: x.secret,
        ...(believed ? { believed } : {}),
      },
    ];
  });
}
