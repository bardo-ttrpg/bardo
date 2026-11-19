// World DNA: reproducible generation input. Ported unchanged from the old world/dna.ts. Pure:
// no clock, no Math.random, no I/O. A seed reproduces generation only under the same generator
// versions, and never overrides a committed fact: materializing an id that already exists
// returns the saved record untouched.
//
// This seeded generator is for world generation only. Dice use the CLI's secure randomness.
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

export interface WorldDna {
  readonly seed: string;
  // module id -> generator version (positive integer)
  readonly generators: Readonly<Record<string, number>>;
  readonly constraints: Readonly<Record<string, string | number | boolean>>;
}

export type DnaIssue =
  | "SEED_INVALID"
  | "MODULE_INVALID"
  | "VERSION_INVALID"
  | "CONSTRAINT_INVALID";

const ID = /^[a-z][a-z0-9_]{0,31}$/;

export function validateDna(dna: WorldDna): DnaIssue[] {
  const issues: DnaIssue[] = [];
  if (
    typeof dna.seed !== "string" ||
    dna.seed.length === 0 ||
    dna.seed.length > 64
  )
    issues.push("SEED_INVALID");
  for (const [module, version] of Object.entries(dna.generators)) {
    if (!ID.test(module)) issues.push("MODULE_INVALID");
    if (!Number.isSafeInteger(version) || version < 1)
      issues.push("VERSION_INVALID");
  }
  for (const [key, value] of Object.entries(dna.constraints)) {
    const scalar =
      typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value)) ||
      (typeof value === "string" && value.length <= 200);
    if (!ID.test(key) || !scalar) issues.push("CONSTRAINT_INVALID");
  }
  return issues;
}

const digest = (parts: readonly unknown[]) =>
  sha256(utf8ToBytes(JSON.stringify(parts)));

// Permanent identity of a generated thing. Independent of the generator version, so a
// generator upgrade never renames what already exists. `path` is the stable address of the
// thing inside its module, e.g. ["region", "3"].
export const entityId = (
  dna: WorldDna,
  module: string,
  path: readonly string[],
) =>
  `${module}_${bytesToHex(digest(["id", dna.seed, module, path])).slice(0, 20)}`;

// Seed for one thing's generation. Depends on the module's version on purpose: a new generator
// may produce different output for a thing that is not yet committed.
export function subSeed(
  dna: WorldDna,
  module: string,
  path: readonly string[],
): number {
  const version = Object.hasOwn(dna.generators, module)
    ? dna.generators[module]
    : undefined;
  if (version === undefined) throw new Error(`Unknown generator: ${module}`);
  const bytes = digest(["seed", dna.seed, module, version, path]);
  return new DataView(bytes.buffer, bytes.byteOffset).getUint32(0, false);
}

/** A seeded generator for world generation (not the dice Rng, which is secure). */
export interface SeedRng {
  next(): number; // [0, 1)
  int(maxExclusive: number): number;
  pick<T>(items: readonly T[]): T;
}

// mulberry32: tiny, fast, fully specified. Not for security.
export function rngFrom(seed: number): SeedRng {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int(max) {
      if (!Number.isSafeInteger(max) || max < 1)
        throw new Error("int() needs a positive integer");
      return Math.floor(next() * max);
    },
    pick(items) {
      if (items.length === 0) throw new Error("pick() needs items");
      return items[Math.floor(next() * items.length)] as never;
    },
  };
}

export interface Materialized<R> {
  readonly id: string;
  readonly record: R;
  // "committed": returned exactly as saved. "generated": new, the caller must commit it before
  // anything depends on it.
  readonly source: "committed" | "generated";
  readonly generatorVersion: number | null;
}

export function materialize<R>(
  dna: WorldDna,
  committed: Readonly<Record<string, R>>,
  module: string,
  path: readonly string[],
  generate: (rng: SeedRng) => R,
): Materialized<R> {
  const id = entityId(dna, module, path);
  if (Object.hasOwn(committed, id))
    return {
      id,
      record: committed[id] as R,
      source: "committed",
      generatorVersion: null,
    };
  return {
    id,
    record: generate(rngFrom(subSeed(dna, module, path))),
    source: "generated",
    generatorVersion: dna.generators[module] ?? null,
  };
}
