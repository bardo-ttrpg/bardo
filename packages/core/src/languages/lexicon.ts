import type { CampaignConfig } from "../campaign/config.ts";
import { sha256Hex } from "../hash.ts";
import { COMMON } from "../playerView/tongues.ts";
import { rngFrom, type SeedRng } from "../world/dna.ts";
import type { NameSound } from "../world/naming.ts";
import type { WorldPack } from "../world/pack.ts";
import { CONCEPTS } from "./concepts.ts";

export { COMMON } from "../playerView/tongues.ts";

/** A language of the world: one per people of the pack, and the common tongue it may name. */
export interface Language {
  /** The people's id, or `common`. */
  readonly id: string;
  /** How Bardo names it in a line: the people's `tongue`, else "the tongue of the <people>". */
  readonly name: string;
  readonly sound: NameSound;
}

const FALLBACK_PEOPLE = "folk";

/** The pack's own syllables: the sound of the common tongue and of a people without a sound. */
const packSound = (pack: WorldPack): NameSound => ({
  onsets: pack.names.onsets,
  vowels: pack.names.vowels,
  codas: pack.names.codas,
  endings: pack.names.endings,
  syllables: [1, 2],
});

/** The world's languages, in the pack's order of peoples, the common tongue last. */
export function languagesOf(pack: WorldPack): Language[] {
  const peoples = Object.entries(pack.peoples ?? {});
  const own: Language[] =
    peoples.length === 0
      ? [
          {
            id: FALLBACK_PEOPLE,
            name: "the tongue of the Folk",
            sound: packSound(pack),
          },
        ]
      : peoples.map(([id, p]) => ({
          id,
          name: p.tongue ?? `the tongue of the ${p.name}`,
          sound: p.sound ?? packSound(pack),
        }));
  return pack.common === undefined
    ? own
    : [...own, { id: COMMON, name: pack.common, sound: packSound(pack) }];
}

export const languageOf = (pack: WorldPack, id: string): Language | undefined =>
  languagesOf(pack).find((l) => l.id === id);

/**
 * The seed every lexicon of a campaign grows from: the one `bardo.json` froze when the languages
 * module was first switched on (`languages.seed`), so seeding the world later changes no word;
 * without it (a campaign that never had the module on), the world seed, or the campaign's name.
 */
export const languageSeed = (config: CampaignConfig): string => {
  const frozen = (config.languages as { seed?: unknown } | undefined)?.seed;
  if (typeof frozen === "string" && frozen !== "") return frozen;
  return typeof config.world?.seed === "string"
    ? config.world.seed
    : `name:${config.name}`;
};

/** The config with its language seed frozen, as switching the languages module on leaves it. */
export const withLanguageSeed = (config: CampaignConfig): CampaignConfig => {
  const frozen = (config.languages as { seed?: unknown } | undefined)?.seed;
  return typeof frozen === "string" && frozen !== ""
    ? config
    : {
        ...config,
        languages: {
          ...((config.languages as object | undefined) ?? {}),
          seed: languageSeed(config),
        },
      };
};

const seeded = (...parts: readonly string[]): SeedRng =>
  rngFrom(Number.parseInt(sha256Hex(JSON.stringify(parts)).slice(0, 8), 16));

const pick = (rng: SeedRng, items: readonly string[]) =>
  items.length === 0 ? "" : (items[rng.int(items.length)] ?? "");

const VOWEL = /[aeiouyàáâäãåæèéêëìíîïòóôöõøùúûüýÿ]/;
/** A word that reads aloud: 2 to 12 letters, never three vowels or three consonants running. */
const sayable = (w: string) => {
  if (w.length < 2 || w.length > 12) return false;
  const s = w.replace(/[stcpkg]h/g, "þ");
  let c = 0;
  let v = 0;
  for (const ch of s) {
    const vowel = VOWEL.test(ch);
    c = vowel || ch === "'" || ch === "-" ? 0 : c + 1;
    v = vowel ? v + 1 : 0;
    if (c >= 3 || v >= 3) return false;
  }
  return true;
};

/** One word of `count` syllables in the sound: onset and vowel, a coda between and maybe at the end. */
const wordOf = (sound: NameSound, count: number, rng: SeedRng): string => {
  let w = "";
  for (let i = 0; i < count; i++) {
    w += pick(rng, sound.onsets) + pick(rng, sound.vowels);
    if (i < count - 1 || rng.int(2) === 0) w += pick(rng, sound.codas);
  }
  return w.toLowerCase();
};

/**
 * A word not in `taken`, drawn from `rng`: `base` syllables at first, one more every ten draws
 * that read badly or are taken, so a small sound still finds one.
 */
const freshWord = (
  sound: NameSound,
  base: number,
  rng: SeedRng,
  taken: ReadonlySet<string>,
): string => {
  let last = "";
  for (let k = 0; k < 60; k++) {
    const w = wordOf(sound, Math.min(6, base + Math.floor(k / 10)), rng);
    last = w;
    if (sayable(w) && !taken.has(w)) return w;
  }
  let n = 2;
  while (taken.has(`${last}${n}`)) n++;
  return taken.has(last) || last === "" ? `${last}${n}` : last;
};

/** How many syllables the concept at `index` starts from: the commonest are the shortest. */
const syllablesFor = (index: number, sound: NameSound) => {
  const [lo, hi] = sound.syllables;
  if (index < 60) return 1;
  if (index < 200) return Math.max(1, Math.min(2, lo));
  return Math.max(1, Math.min(3, hi));
};

/** One concept and its word in a language. */
export interface LexiconEntry {
  readonly concept: string;
  readonly word: string;
}

const lexicons = new Map<string, readonly LexiconEntry[]>();

/**
 * The lexicon of a language: every concept of Bardo's list with a word built from its sound, no
 * two alike. The same seed and language give the same words, in every version of Bardo.
 */
export function lexiconOf(
  language: Language,
  seed: string,
): readonly LexiconEntry[] {
  const key = JSON.stringify([seed, language.id, language.sound]);
  const known = lexicons.get(key);
  if (known) return known;
  const taken = new Set<string>();
  const out = CONCEPTS.map((concept, i) => {
    const rng = seeded("lexicon", seed, language.id, concept);
    const word = freshWord(
      language.sound,
      syllablesFor(i, language.sound),
      rng,
      taken,
    );
    taken.add(word);
    return { concept, word };
  });
  if (lexicons.size > 32) lexicons.clear();
  lexicons.set(key, out);
  return out;
}

/** The forms of an English word whose concept it may be: itself, then without a plural or a tense. */
const stems = (w: string): string[] => [
  w,
  ...(w.endsWith("ies") ? [`${w.slice(0, -3)}y`] : []),
  ...(w.endsWith("es") ? [w.slice(0, -2)] : []),
  ...(w.endsWith("s") ? [w.slice(0, -1)] : []),
  ...(w.endsWith("ed") ? [w.slice(0, -2), w.slice(0, -1)] : []),
  ...(w.endsWith("ing") ? [w.slice(0, -3), `${w.slice(0, -3)}e`] : []),
  ...(w.endsWith("'s") ? [w.slice(0, -2)] : []),
];

/** One word of a rendered phrase: the English, the word in the language, and whether the lexicon held it. */
export interface PhraseWord {
  readonly english: string;
  readonly word: string;
  readonly known: boolean;
  /** A name kept as it is. */
  readonly name?: true;
}

export interface Phrase {
  /** The phrase in the language, its punctuation and capitals kept. */
  readonly text: string;
  readonly words: readonly PhraseWord[];
}

const WORD = /\p{L}[\p{L}'’-]*/gu;
/** Where a sentence starts: the phrase's start, or after an end mark. */
const SENTENCE_START = /(?:^|[.!?:;]\s*)$/;
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * A flavour phrase in a language, by concept: each English word the lexicon holds (or a plural or
 * tense of it) takes its word; a capitalised word inside a sentence that it does not hold is a
 * name and stays; any other word takes a made-up word of its own, the same each time, never one
 * the lexicon holds. Bardo has no grammar: the order stays the English one.
 */
export function renderPhrase(
  language: Language,
  seed: string,
  phrase: string,
): Phrase {
  const lexicon = lexiconOf(language, seed);
  const byConcept = new Map(lexicon.map((e) => [e.concept, e.word]));
  const taken = new Set(lexicon.map((e) => e.word));
  const words: PhraseWord[] = [];
  const text = phrase.replace(WORD, (english, at: number) => {
    const lower = english.toLowerCase().replace(/’/g, "'");
    const concept = stems(lower).find((s) => byConcept.has(s));
    const found = concept === undefined ? undefined : byConcept.get(concept);
    const capitalised = english.charAt(0) !== english.charAt(0).toLowerCase();
    // a name in the middle of a sentence stays the name it is
    if (
      found === undefined &&
      capitalised &&
      !SENTENCE_START.test(phrase.slice(0, at))
    ) {
      words.push({ english, word: english, known: false, name: true });
      return english;
    }
    const word =
      found ??
      freshWord(
        language.sound,
        Math.max(1, Math.min(4, Math.round(lower.length / 3))),
        seeded("unknown", seed, language.id, lower),
        taken,
      );
    words.push({ english, word, known: found !== undefined });
    return capitalised ? capital(word) : word;
  });
  return { text, words };
}
