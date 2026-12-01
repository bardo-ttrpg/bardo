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
  facts: Readonly<Record<string, Scalar>>,
  tongues: Tongues,
): string[] {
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
