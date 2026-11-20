import type { Rng } from "../rng.ts";

export const MAX_DICE = 50;
export const MAX_SIDES = 1000;
export const MAX_MODIFIER = 1000;
export const MAX_NOTATION_CHARS = 24;

export interface DiceSpec {
  readonly count: number;
  readonly sides: number;
  readonly keep: { readonly mode: "high" | "low"; readonly n: number } | null;
  readonly modifier: number;
}

export type DiceIssue =
  | "TOO_LONG"
  | "BAD_NOTATION"
  | "COUNT_RANGE"
  | "SIDES_RANGE"
  | "KEEP_RANGE"
  | "MODIFIER_RANGE";

export type ParseDice =
  | { ok: true; spec: DiceSpec }
  | { ok: false; code: DiceIssue };

const GRAMMAR =
  /^(\d{0,3})d(\d{1,4})(?:k([hl])(\d{1,3}))?(?:([+-])(\d{1,4}))?$/;

export function parseDice(notation: string): ParseDice {
  if (typeof notation !== "string" || notation.length > MAX_NOTATION_CHARS)
    return { ok: false, code: "TOO_LONG" };
  const m = GRAMMAR.exec(notation);
  if (!m) return { ok: false, code: "BAD_NOTATION" };
  const count = m[1] === "" ? 1 : Number(m[1]);
  const sides = Number(m[2]);
  if (count < 1 || count > MAX_DICE) return { ok: false, code: "COUNT_RANGE" };
  if (sides < 2 || sides > MAX_SIDES) return { ok: false, code: "SIDES_RANGE" };
  let keep: DiceSpec["keep"] = null;
  if (m[3] !== undefined) {
    const n = Number(m[4]);
    if (n < 1 || n > count) return { ok: false, code: "KEEP_RANGE" };
    keep = { mode: m[3] === "h" ? "high" : "low", n };
  }
  let modifier = 0;
  if (m[5] !== undefined) {
    modifier = Number(m[6]) * (m[5] === "-" ? -1 : 1);
    if (Math.abs(modifier) > MAX_MODIFIER)
      return { ok: false, code: "MODIFIER_RANGE" };
  }
  return { ok: true, spec: { count, sides, keep, modifier } };
}

/** Positions in `dice` (0-based, ascending), not die faces. */
export type DieIndex = number;

export interface RollResult {
  readonly dice: readonly number[];
  readonly kept: readonly DieIndex[];
  readonly total: number;
}

export function roll(rng: Rng, spec: DiceSpec): RollResult {
  const faces = Array.from({ length: spec.count }, (_, index) => ({
    index,
    face: 1 + rng.int(spec.sides),
  }));
  const keep = spec.keep;
  const kept = keep
    ? faces
        .toSorted(
          (a, b) =>
            (keep.mode === "high" ? b.face - a.face : a.face - b.face) ||
            a.index - b.index,
        )
        .slice(0, keep.n)
        .sort((a, b) => a.index - b.index)
    : faces;
  const total = kept.reduce((s, d) => s + d.face, 0) + spec.modifier;
  return {
    dice: faces.map((d) => d.face),
    kept: kept.map((d) => d.index),
    total,
  };
}

/** The faces `r.kept` points at. */
export const keptFaces = (r: RollResult): number[] =>
  r.kept.flatMap((i) => {
    const face = r.dice[i];
    return face === undefined ? [] : [face];
  });

export const canonical = (s: DiceSpec) =>
  `${s.count}d${s.sides}${s.keep ? `k${s.keep.mode === "high" ? "h" : "l"}${s.keep.n}` : ""}${s.modifier === 0 ? "" : s.modifier > 0 ? `+${s.modifier}` : String(s.modifier)}`;

export const range = (s: DiceSpec) => {
  const n = s.keep ? s.keep.n : s.count;
  return { min: n + s.modifier, max: n * s.sides + s.modifier };
};

export type Degree =
  | "critical_failure"
  | "failure"
  | "success"
  | "critical_success";
export function check(
  r: RollResult,
  spec: DiceSpec,
  difficulty: number,
): {
  success: boolean;
  degree: Degree;
} {
  const success = r.total >= difficulty;
  const kept = keptFaces(r);
  const allMax = kept.every((d) => d === spec.sides);
  const allMin = kept.every((d) => d === 1);
  return {
    success,
    degree: allMax
      ? "critical_success"
      : allMin
        ? "critical_failure"
        : success
          ? "success"
          : "failure",
  };
}
