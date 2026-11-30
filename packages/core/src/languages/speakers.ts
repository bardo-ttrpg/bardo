import type { Scalar } from "../entity/entityFile.ts";
import { type Refusal, refuse } from "../errors.ts";
import type { WorldPack } from "../world/pack.ts";
import type { Entity } from "../world.ts";
import { COMMON, languagesOf } from "./lexicon.ts";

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

export const tonguesOf = (pack: WorldPack): Tongues => ({
  names: new Map(languagesOf(pack).map((l) => [l.id, l.name])),
  common: pack.common !== undefined,
});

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
 * The languages a person speaks: their `languages` fact; without one, their people's tongue (the
 * `people` fact) and the common tongue when the pack names one.
 */
export function speaksOf(
  facts: Readonly<Record<string, Scalar>>,
  tongues: Tongues,
): string[] {
  const own = languageList(facts[LANGUAGES_KEY]);
  if (own !== null) return own;
  const people = facts[PEOPLE_KEY];
  return [
    ...(typeof people === "string" && tongues.names.has(people)
      ? [people]
      : []),
    ...(tongues.common ? [COMMON] : []),
  ];
}

/** The languages a person can name when they hear them: those they speak, those they have heard of, and the common tongue. */
export const knowsOfOf = (
  facts: Readonly<Record<string, Scalar>>,
  tongues: Tongues,
): string[] => [
  ...new Set([
    ...speaksOf(facts, tongues),
    ...(languageList(facts[HEARD_KEY]) ?? []),
    ...(tongues.common ? [COMMON] : []),
  ]),
];

/** Of those who hear speech in `language`: who follows it, and who can at least name it. */
export interface Hearing {
  readonly language: string;
  readonly languageName: string;
  readonly understood: readonly string[];
  readonly recognised: readonly string[];
}

export function hearingOf(
  hearers: readonly string[],
  entities: ReadonlyMap<string, Entity>,
  language: string,
  tongues: Tongues,
): Hearing {
  const facts = (id: string) => entities.get(id)?.header.facts ?? {};
  return {
    language,
    languageName: tongues.names.get(language) ?? language,
    understood: hearers.filter((h) =>
      speaksOf(facts(h), tongues).includes(language),
    ),
    recognised: hearers.filter((h) =>
      knowsOfOf(facts(h), tongues).includes(language),
    ),
  };
}

/** A language `--in` may name: one of the pack's. */
export const knownLanguage = (
  id: string,
  tongues: Tongues,
): string | Refusal =>
  tongues.names.has(id)
    ? id
    : refuse(
        "UNKNOWN_LANGUAGE",
        `The world has no language “${id}”. Its languages: ${[...tongues.names.keys()].join(", ")}.`,
        "A people's language has the people's id; the common tongue is common.",
      );

/** Why a value cannot stand in a `languages` fact, or null when it can. */
export function languageFactIssue(
  key: string,
  value: Scalar,
  tongues: Tongues | null,
): string | null {
  const list = languageList(value);
  if (list === null || list.length === 0)
    return `${key} lists language ids, separated by commas, such as "${[...(tongues?.names.keys() ?? ["hill", "common"])].slice(0, 2).join(", ")}".`;
  const unknown =
    tongues === null ? [] : list.filter((l) => !tongues.names.has(l));
  return unknown.length
    ? `The world has no language ${unknown.map((u) => `“${u}”`).join(", ")}. Its languages: ${[...(tongues?.names.keys() ?? [])].join(", ")}.`
    : null;
}
