/** The id of the common tongue, when the pack names one. */
export const COMMON = "common";

type Scalar = string | number | boolean;

/** The fact that lists the languages a person speaks, by id: `languages: "hill, common"`. */
export const LANGUAGES_KEY = "languages";
/** The fact that lists the languages a person knows of but cannot follow: `languages.heard`. */
export const HEARD_KEY = "languages.heard";
/** The fact that names a person's people, whose tongue they speak by default. */
export const PEOPLE_KEY = "people";

export const isLanguageKey = (key: string) =>
  key === LANGUAGES_KEY || key.startsWith(`${LANGUAGES_KEY}.`);

/**
 * The facts that decide who follows speech in a language: the only facts speaksOf and knowsOfOf
 * read (they read through followingFacts), so a key that ever decides it is one of these. What a
 * party character follows is what the party reads, so `set` refuses a --gm or secret change of
 * any of them on a party character, the scene's sight of the present carries them, and check
 * notes one kept secret.
 */
export const decidesFollowing = (key: string) =>
  key === PEOPLE_KEY || isLanguageKey(key);

/** Of a person's facts, those that decide what they follow (decidesFollowing). */
export const followingFacts = (
  facts: Readonly<Record<string, Scalar>>,
): Readonly<Record<string, Scalar>> =>
  Object.fromEntries(
    Object.entries(facts).filter(([k]) => decidesFollowing(k)),
  );

/** What decides who speaks what: the pack's language ids, names, and whether it has a common tongue. */
export interface Tongues {
  readonly names: ReadonlyMap<string, string>;
  readonly common: boolean;
}

/** The language ids a fact value lists, or null when it lists none (a number, a flag). */
export const languageList = (v: Scalar | undefined): string[] | null =>
  typeof v === "string"
    ? [
        ...new Set(
          v
            .split(/[,\s]+/)
            .map((x) => x.trim().toLowerCase())
            .filter((x) => x !== ""),
        ),
      ]
    : null;

/**
 * The languages a person speaks: their `languages` fact when it lists only the world's language
 * ids; without one, their people's tongue (the `people` fact) and the common tongue when the pack
 * names one. A fact that is not such a list (a count, free text an older campaign wrote) adds the
 * ids it does name to those defaults, and replaces nothing.
 */
export function speaksOf(
  all: Readonly<Record<string, Scalar>>,
  tongues: Tongues,
): string[] {
  const facts = followingFacts(all);
  const people = facts[PEOPLE_KEY];
  const defaults = [
    ...(typeof people === "string" && tongues.names.has(people)
      ? [people]
      : []),
    ...(tongues.common ? [COMMON] : []),
  ];
  const own = languageList(facts[LANGUAGES_KEY]);
  if (own === null) return defaults;
  const known = own.filter((l) => tongues.names.has(l));
  return known.length > 0 && known.length === own.length
    ? own
    : [...new Set([...defaults, ...known])];
}
