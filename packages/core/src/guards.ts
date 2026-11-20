/** A JSON object: not null, not an array. What `JSON.parse` hands back is narrowed to this first. */
export const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);

type TupleOf<T, N extends number, R extends T[] = []> = R["length"] extends N
  ? R
  : TupleOf<T, N, [T, ...R]>;

/** Whether `xs` has exactly `n` elements, so it can be destructured as an `n`-tuple. */
export const hasLength = <N extends number>(
  xs: readonly string[],
  n: N,
): xs is TupleOf<string, N> => xs.length === n;

/** Exchanges two slots that are both inside the array. */
export function swap<T>(xs: T[], i: number, j: number): void {
  const a = elementAt(xs, i);
  const b = elementAt(xs, j);
  xs[i] = b;
  xs[j] = a;
}

/** Whether `x` is one of `members`: the verifying guard for a string union kept as a list. */
export const isMember = <T extends string>(
  members: readonly T[],
  x: unknown,
): x is T => members.some((m) => m === x);

/** Whether `x` is an array whose every element passes `guard`. */
export const isArrayOf = <T>(
  x: unknown,
  guard: (e: unknown) => e is T,
): x is T[] => Array.isArray(x) && x.every(guard);

export const isStringArray = (x: unknown): x is string[] =>
  Array.isArray(x) && x.every((s) => typeof s === "string");

/**
 * `xs[i]` for an index the caller has already established is inside the array (a regex group
 * the pattern requires, a heap slot below its length). A miss throws instead of becoming
 * `undefined` further on.
 */
export function elementAt<T>(xs: readonly T[], i: number): T {
  if (!Number.isInteger(i) || i < 0 || i >= xs.length)
    throw new RangeError(`index ${i} is outside 0..${xs.length - 1}`);
  return xs[i] as T;
}
