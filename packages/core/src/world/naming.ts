import { isRefusal, type Refusal, refuse, type Warning } from "../errors.ts";
import type { Rng } from "../rng.ts";
import { rngFrom } from "./dna.ts";
import type { WorldPack } from "./pack.ts";

/** How a people's names sound: syllables built from these letter groups (ADR 0001). */
export interface NameSound {
  readonly onsets: readonly string[];
  readonly vowels: readonly string[];
  readonly codas: readonly string[];
  readonly endings: readonly string[];
  readonly syllables: readonly [number, number];
}

/** A people of the world pack: one sound and one set of name forms, by status. */
export interface People {
  readonly name: string;
  /** What its language is called in a line, such as "Dwarvish" (languages module). */
  readonly tongue?: string;
  /** Given and family names are built from this sound unless `given` / `family` list them. */
  readonly sound?: NameSound;
  readonly given?: readonly string[];
  readonly family?: readonly string[];
  readonly titles?: readonly string[];
  readonly trades?: readonly string[];
  readonly nicknames?: readonly string[];
  /** How a child is named after a parent, such as "{parent}son": stands for {family}. */
  readonly parent?: string;
  /** Status → its name forms, such as "{given} {family}". The first status is the default. */
  readonly forms: Readonly<Record<string, readonly string[]>>;
  /** The currency this people uses (the economy module), by its id in the pack's currencies. */
  readonly currency?: string;
}

export const NAME_PLACEHOLDERS = [
  "given",
  "family",
  "title",
  "trade",
  "nickname",
  "place",
] as const;

export interface NameRequest {
  readonly people: string | null;
  readonly status: string | null;
  readonly family: string | null;
  readonly parent: string | null;
  /** The place's name, for a form such as "{given} of {place}". */
  readonly place: string | null;
  readonly count: number;
}

export interface NameSuggestions {
  readonly people: string;
  readonly status: string;
  readonly names: readonly string[];
  readonly warnings: readonly Warning[];
}

export const MAX_NAMES = 10;
const FALLBACK = "folk";

/** A pack without peoples names from its own syllables, given names only. */
const peoplesOf = (pack: WorldPack): Readonly<Record<string, People>> =>
  pack.peoples && Object.keys(pack.peoples).length > 0
    ? pack.peoples
    : {
        [FALLBACK]: {
          name: "Folk",
          sound: {
            onsets: pack.names.onsets,
            vowels: pack.names.vowels,
            codas: pack.names.codas,
            endings: [""],
            syllables: [2, 3],
          },
          forms: { commoner: ["{given}"] },
        },
      };

const VOWELS = new Set("aeiouyàáâäãåæèéêëìíîïòóôöõøùúûüýÿ");
const DOUBLES = new Set("lnrstmeo");
/**
 * A name that reads aloud: 3 to 10 letters; never three consonants or three vowels in a row;
 * a letter doubled only where English often doubles it (ll, nn, rr, ss, tt, mm, ee, oo).
 * Playtests: "Jirjedhiridge", "Clordhabend"; first samples: "Bansaa", "Kakkuur".
 */
export function pronounceable(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower.length < 3 || lower.length > 10 || !/^[\p{L}'-]+$/u.test(lower))
    return false;
  // sh, th, ch and ph are one sound each
  const s = lower.replace(/[stcp]h/g, "þ");
  let consonants = 0;
  let vowels = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charAt(i);
    const mark = ch === "'" || ch === "-";
    consonants = VOWELS.has(ch) || mark ? 0 : consonants + 1;
    vowels = VOWELS.has(ch) ? vowels + 1 : 0;
    if (consonants >= 3 || vowels >= 3) return false;
    if (i >= 1 && ch === s.charAt(i - 1) && !DOUBLES.has(ch)) return false;
  }
  return true;
}

const pick = <T>(rng: Rng, items: readonly T[]): T | undefined =>
  items.length === 0 ? undefined : items[rng.int(items.length)];
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const isVowel = (ch: string) => VOWELS.has(ch.toLowerCase());

/**
 * One name from a sound, or null for a draw that reads badly: a syllable said twice running
 * ("Gaga"), or two vowels where syllables or the ending meet ("Kuin", "Ranteen"), which takes
 * a consonant between them when the sound has one (review m5-names F3).
 */
function sounded(sound: NameSound, rng: Rng): string | null {
  const [lo, hi] = sound.syllables;
  const count = lo + rng.int(hi - lo + 1);
  const consonant = sound.codas.filter((c) => c !== "");
  const join = (a: string, b: string) => {
    if (
      a === "" ||
      b === "" ||
      !isVowel(a.at(-1) ?? "") ||
      !isVowel(b[0] ?? "")
    )
      return a + b;
    const c = pick(rng, consonant);
    return c === undefined ? null : a + c + b;
  };
  let stem = "";
  let last = "";
  for (let i = 0; i < count; i++) {
    const syllable =
      (pick(rng, sound.onsets) ?? "") + (pick(rng, sound.vowels) ?? "");
    if (syllable === last) return null;
    last = syllable;
    const joined = join(stem, syllable);
    if (joined === null) return null;
    stem = joined + (i === count - 1 ? "" : (pick(rng, sound.codas) ?? ""));
  }
  const whole = join(stem, pick(rng, sound.endings) ?? "");
  if (whole === null || /(.{2,3})\1/i.test(whole)) return null;
  return capital(whole);
}

/** A word for one placeholder, or null when this request cannot fill it. */
function fill(
  slot: string,
  people: People,
  req: NameRequest,
  rng: Rng,
): string | null {
  const generated = () => {
    if (!people.sound) return null;
    for (let i = 0; i < 20; i++) {
      const n = sounded(people.sound, rng);
      if (n !== null && pronounceable(n)) return n;
    }
    return null;
  };
  switch (slot) {
    case "given":
      return people.given ? (pick(rng, people.given) ?? null) : generated();
    case "family":
      if (req.parent !== null && people.parent)
        return people.parent.replaceAll("{parent}", () => req.parent ?? "");
      if (req.family !== null) return req.family;
      return people.family ? (pick(rng, people.family) ?? null) : generated();
    case "title":
      return pick(rng, people.titles ?? []) ?? null;
    case "trade":
      return pick(rng, people.trades ?? []) ?? null;
    case "nickname":
      return pick(rng, people.nicknames ?? []) ?? null;
    case "place":
      return req.place === null ? null : req.place.replace(/^The /, "the ");
    default:
      return null;
  }
}

const SLOT = /\{([a-z]+)\}/g;
/** How names compare: any case, any accents (Inés is Ines), any Unicode form. */
const key = (s: string) =>
  s.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();

/**
 * Up to `count` names for one people and status. None is a name in `used` (the campaign's names
 * and aliases), and none has a given name or nickname that is a word of one (review m5-names
 * F1: no second "Alex"). Fewer when the forms run out.
 */
export function suggestNames(
  pack: WorldPack,
  req: NameRequest,
  used: ReadonlySet<string>,
  rng: Rng,
): NameSuggestions | Refusal {
  const peoples = peoplesOf(pack);
  const ids = Object.keys(peoples);
  const id = req.people ?? ids[0] ?? FALLBACK;
  const people = peoples[id];
  if (!people || !Object.hasOwn(peoples, id))
    return refuse(
      "UNKNOWN_PEOPLE",
      `The world pack has no people “${id}”. Its peoples: ${ids.join(", ")}.`,
    );
  const statuses = Object.keys(people.forms);
  const status = req.status ?? statuses[0] ?? "";
  const forms = Object.hasOwn(people.forms, status)
    ? (people.forms[status] ?? [])
    : undefined;
  if (forms === undefined)
    return refuse(
      "UNKNOWN_STATUS",
      `${people.name} have no status “${status}”. Theirs: ${statuses.join(", ")}.`,
    );
  const placed = forms.filter(
    (f) => req.place !== null || !f.includes("{place}"),
  );
  const kin = req.family !== null || (req.parent !== null && !!people.parent);
  const family = placed.filter((f) => f.includes("{family}"));
  const usable = kin && family.length > 0 ? family : placed;
  const warnings: Warning[] = [];
  if (req.parent !== null && !people.parent)
    warnings.push({
      code: "PARENT_UNUSED",
      message: `${people.name} do not name children after a parent: --parent was not used.`,
    });
  if (req.family !== null && family.length === 0)
    warnings.push({
      code: "FAMILY_UNUSED",
      message: `No ${status} name form of ${people.name} holds a family name: --family was not used.`,
    });
  const out: string[] = [];
  const taken = new Set(
    [...used].flatMap((u) => [key(u), ...key(u).split(/[\s-]+/)]),
  );
  const want = Math.max(1, Math.min(MAX_NAMES, req.count));
  for (let tries = 0; out.length < want && tries < want * 40; tries++) {
    const form = pick(rng, usable);
    if (form === undefined) break;
    const parts = new Map<string, string | null>();
    const name = form.replace(SLOT, (_, slot: string) => {
      if (!parts.has(slot)) parts.set(slot, fill(slot, people, req, rng));
      return parts.get(slot) ?? "\u0000";
    });
    if (name.includes("\u0000")) continue;
    const given = parts.get("given");
    const fam = parts.get("family");
    if (given != null && fam != null && key(given) === key(fam)) continue;
    const own = parts.get("given") ?? parts.get("nickname");
    if (taken.has(key(name)) || (own != null && taken.has(key(own)))) continue;
    taken.add(key(name));
    if (own != null) taken.add(key(own));
    out.push(name.replace(/\s+/g, " ").trim());
  }
  return { people: id, status, names: out, warnings };
}

/**
 * The `people.status` pairs of a pack's peoples that no request can name, even with a place:
 * a sound that only makes names too short or unpronounceable, or forms that need a word list
 * the people lacks. Tried with fixed seeds, so check reports the same pairs every time.
 */
export function silentForms(pack: WorldPack): string[] {
  const out: string[] = [];
  for (const [id, people] of Object.entries(pack.peoples ?? {}))
    for (const status of Object.keys(people.forms)) {
      const names = [1, 2, 3].some((seed) => {
        const r = rngFrom(seed);
        const s = suggestNames(
          pack,
          {
            people: id,
            status,
            family: null,
            parent: null,
            place: "Place",
            count: 1,
          },
          new Set(),
          { int: (n) => r.int(n) },
        );
        return !isRefusal(s) && s.names.length > 0;
      });
      if (!names) out.push(`${id}.${status}`);
    }
  return out;
}
