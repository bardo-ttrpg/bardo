/**
 * An encounter table's conditions: the header keys of a table file (tables/<id>.md) that make it
 * an encounter table, and say where and when it fits. Each condition is a list; a table fits when
 * every condition it gives holds one of the situation's words.
 */
export interface EncounterConditions {
  readonly terrain: readonly string[] | null;
  /** The world map's place kinds: its level (region, subregion, settlement, landmark) or the pack's word for it (a station). */
  readonly place: readonly string[] | null;
  readonly region: readonly string[] | null;
  readonly time: readonly string[] | null;
  readonly season: readonly string[] | null;
  readonly weather: readonly string[] | null;
  /** The percent chance of an encounter at each check, when the table sets its own. */
  readonly chance: number | null;
}

export const NO_CONDITIONS: EncounterConditions = {
  terrain: null,
  place: null,
  region: null,
  time: null,
  season: null,
  weather: null,
  chance: null,
};

export const ENCOUNTER_CONDITIONS = [
  "terrain",
  "place",
  "region",
  "time",
  "season",
  "weather",
] as const;
export type EncounterCondition = (typeof ENCOUNTER_CONDITIONS)[number];

export const ENCOUNTER_KEYS: readonly string[] = [
  "encounter",
  ...ENCOUNTER_CONDITIONS,
  "chance",
];

/** The times of day a condition may name: the day's quarters, and `day` for morning and afternoon. */
export const TIMES_OF_DAY = [
  "morning",
  "afternoon",
  "evening",
  "night",
  "day",
] as const;

export const MAX_CONDITION_WORDS = 12;
/** The highest chance a table, a region or the pack may set: an encounter is never more likely than not. */
export const MAX_ENCOUNTER_CHANCE = 50;

const WORD = /^[a-z0-9][a-z0-9 _-]{0,39}$/;

/** A condition's words as written (`forest, hills`), lower-cased; or the issue. */
export function encounterWords(value: string): readonly string[] | null {
  const words = value
    .split(",")
    .map((w) => w.trim().toLowerCase())
    .filter((w) => w !== "");
  if (
    words.length === 0 ||
    words.length > MAX_CONDITION_WORDS ||
    !words.every((w) => WORD.test(w)) ||
    new Set(words).size !== words.length
  )
    return null;
  return words;
}

/** A whole percent from 0 to MAX_ENCOUNTER_CHANCE (`15` or `15%`), or null. */
export function encounterChance(value: string | number): number | null {
  const n =
    typeof value === "number"
      ? value
      : /^\d{1,3}%?$/.test(value.trim())
        ? Number(value.trim().replace(/%$/, ""))
        : Number.NaN;
  return Number.isInteger(n) && n >= 0 && n <= MAX_ENCOUNTER_CHANCE ? n : null;
}

/** `c` with one header key read in, or the issue code of its value. */
export function encounterValue(
  c: EncounterConditions,
  key: string,
  value: string,
): EncounterConditions | string {
  if (key === "encounter") return value === "true" ? c : "BAD_ENCOUNTER";
  if (key === "chance") {
    const n = encounterChance(value);
    return n === null ? "BAD_CHANCE" : { ...c, chance: n };
  }
  const words = encounterWords(value);
  if (words === null) return "BAD_CONDITION";
  if (
    key === "time" &&
    !words.every((w) => (TIMES_OF_DAY as readonly string[]).includes(w))
  )
    return "BAD_TIME_OF_DAY";
  return { ...c, [key]: words };
}

/** The header lines of a table's conditions, in the order parseTableFile reads them. */
export const serializeConditions = (c: EncounterConditions): string[] => [
  "encounter: true",
  ...ENCOUNTER_CONDITIONS.flatMap((k) => {
    const words = c[k];
    return words ? [`${k}: ${words.join(", ")}`] : [];
  }),
  ...(c.chance === null ? [] : [`chance: ${c.chance}`]),
];

/** How many conditions a table gives: the table that gives the most of those that fit is picked. */
export const conditionCount = (c: EncounterConditions) =>
  ENCOUNTER_CONDITIONS.filter((k) => c[k] !== null).length;

/** Where and when a check is made, as the conditions read it; null where it is not known. */
export interface EncounterSituation {
  readonly terrain: string | null;
  /** The pack's word for the place's kind (world/structure.ts), or its level when that is the word. */
  readonly place: string | null;
  /** The place's level on the world map, when the pack names its kind another word. */
  readonly level?: string | null;
  readonly region: string | null;
  readonly time: (typeof TIMES_OF_DAY)[number];
  readonly season: string | null;
  readonly weather: string | null;
}

/** Whether every condition `c` gives holds the situation's word (`time: day` holds morning and afternoon). */
export function conditionsFit(
  c: EncounterConditions,
  s: EncounterSituation,
): boolean {
  return ENCOUNTER_CONDITIONS.every((k) => {
    const words = c[k];
    if (words === null) return true;
    if (k === "time")
      return (
        words.includes(s.time) ||
        (words.includes("day") &&
          (s.time === "morning" || s.time === "afternoon"))
      );
    const v = s[k];
    if (k === "place" && s.level && words.includes(s.level.toLowerCase()))
      return true;
    return v !== null && words.includes(v.toLowerCase());
  });
}

/**
 * The time of day at a minute: night before 6, morning to 12, afternoon to 18, evening after, on
 * a day of `perDay` minutes counted as 24 hours.
 */
export function timeOfDay(
  minute: number,
  perDay: number,
): EncounterSituation["time"] {
  const hour = Math.floor(((minute % perDay) * 24) / perDay);
  return hour < 6
    ? "night"
    : hour < 12
      ? "morning"
      : hour < 18
        ? "afternoon"
        : "evening";
}
