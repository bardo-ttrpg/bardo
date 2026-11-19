// Culture and naming: a small seeded phonotactic description of a people, and a name generator
// that follows it. Ported from the old world/culture.ts; the syllables come from the pack.
// Pure, deterministic. A saved culture is returned untouched (materialize), so a generator
// upgrade never renames anything already committed. Names are 3 to 14 characters.
import {
  materialize,
  rngFrom,
  type SeedRng,
  subSeed,
  type WorldDna,
} from "./dna.ts";
import type { WorldPack } from "./pack.ts";

export interface Culture {
  readonly regionId: string;
  readonly onsets: readonly string[]; // consonant starts, may include ""
  readonly vowels: readonly string[];
  readonly codas: readonly string[]; // may include ""
  readonly endings: readonly string[]; // typical place-name ends, e.g. "ford", "wick"
  readonly syllables: readonly [number, number]; // min, max syllables before the ending
}

// A culture is a few picks from each list, so two regions rarely sound alike but each region
// sounds consistent with itself.
const some = (
  rng: SeedRng,
  items: readonly string[],
  min: number,
  max: number,
) => {
  const want = min + rng.int(max - min + 1);
  const out = new Set<string>();
  while (out.size < Math.min(want, new Set(items).size))
    out.add(rng.pick(items));
  return [...out].sort();
};

export function regionCulture(
  dna: WorldDna,
  regionId: string,
  pack: WorldPack,
  committed: Readonly<Record<string, Culture>> = {},
) {
  return materialize(dna, committed, "culture", [regionId], (rng): Culture => {
    const min = 2;
    return {
      regionId,
      onsets: some(rng, pack.names.onsets, 5, 9),
      vowels: some(rng, pack.names.vowels, 2, 4),
      codas: some(rng, pack.names.codas, 2, 4),
      endings: some(rng, pack.names.endings, 2, 3),
      syllables: [min, min + rng.int(2)],
    };
  });
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// One name, drawn with the caller's rng (so the caller decides what it is tied to).
export function makeName(culture: Culture, rng: SeedRng): string {
  const [lo, hi] = culture.syllables;
  const count = lo + rng.int(hi - lo + 1);
  let stem = "";
  for (let i = 0; i < count; i++) {
    const coda = i === count - 1 ? "" : rng.pick(culture.codas);
    stem += rng.pick(culture.onsets) + rng.pick(culture.vowels) + coda;
  }
  const name = capital(stem + rng.pick(culture.endings));
  return name.length > 14 ? name.slice(0, 14) : name;
}

// A personal name in the region's culture: the same sounds as its places, without a place
// ending, 3 to 10 letters. Fixed by (seed, region, person) so a character keeps one name.
export function personName(
  dna: WorldDna,
  regionId: string,
  personId: string,
  pack: WorldPack,
  committed: Readonly<Record<string, Culture>> = {},
): string {
  const culture = regionCulture(dna, regionId, pack, committed).record;
  const rng = rngFrom(subSeed(dna, "culture", [regionId, "person", personId]));
  const [lo, hi] = culture.syllables;
  const count = Math.max(2, lo) + rng.int(Math.max(1, hi - lo + 1));
  let stem = "";
  for (let i = 0; i < count; i++) {
    const coda = i === count - 1 ? rng.pick(culture.codas) : "";
    stem += rng.pick(culture.onsets) + rng.pick(culture.vowels) + coda;
  }
  const name = capital(stem);
  return name.length > 10
    ? name.slice(0, 10)
    : name.length < 3
      ? `${name}an`
      : name;
}
