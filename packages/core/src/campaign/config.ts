import { isRecord, isStringArray } from "../guards.ts";
import { COMMENT_MARK, LINE_CONTROL } from "../text.ts";
import { isValidId } from "./path.ts";

/**
 * The campaign format this Bardo writes. Format 1 (before modules) has no `modules` and reads as
 * if every module were on; the first command that changes the campaign upgrades it (upgrade.ts).
 */
export const CAMPAIGN_FORMAT = 2;
/** The oldest format this Bardo reads. */
export const OLDEST_FORMAT = 1;
export type CampaignFormat = 1 | 2;
/** How many modules bardo.json may name. */
export const MAX_CONFIG_MODULES = 64;
export const MAX_CAMPAIGN_NAME = 200;

/**
 * A campaign name Bardo accepts, in `init --name` and in bardo.json alike: one line with no blank
 * at either end, no control character, no line or paragraph separator and no HTML comment mark,
 * up to MAX_CAMPAIGN_NAME characters. It is the rule `init` has always had, so every campaign an
 * earlier Bardo made opens (review m7-fixes P1-2): an emoji's joiner or a bidi mark is a
 * character of the name. The guide's title renders it as plain text (markdownText).
 */
export const validCampaignName = (s: string) =>
  s.length > 0 &&
  s.length <= MAX_CAMPAIGN_NAME &&
  s === s.trim() &&
  !LINE_CONTROL.test(s) &&
  !COMMENT_MARK.test(s);
export const WORLD_SEED = /^[0-9a-f]{8,64}$/;

export interface CampaignConfig {
  readonly bardo: CampaignFormat;
  /** Format 2: the ids of the modules that are on. Absent in format 1, where every module is. */
  readonly modules?: readonly string[];
  readonly name: string;
  readonly party: readonly string[];
  readonly dice: string | null;
  /** The combat rule ("none", a rule id, or null), alone or with the combat module's settings. */
  readonly combat?: string | null | CombatSettingsText;
  readonly travel?: { readonly modes: Readonly<Record<string, number>> };
  readonly world?: {
    readonly seed?: string;
    readonly minutesPerStage?: number;
    /** How the world is generated: 1 (before M17, the default) or 2 (a deep world). */
    readonly version?: 1 | 2;
    readonly [key: string]: unknown;
  };
  readonly style: {
    readonly tone: string | null;
    readonly narration: string | null;
  };
  readonly [key: string]: unknown;
}

/** A new campaign: core only. */
export const defaultConfig = (name: string): CampaignConfig => ({
  bardo: CAMPAIGN_FORMAT,
  modules: [],
  name,
  party: [],
  dice: null,
  combat: null,
  style: { tone: null, narration: null },
});

export type ConfigParse =
  | { ok: true; config: CampaignConfig }
  | { ok: false; message: string; newer?: true };

const nullableString = (v: unknown): v is string | null =>
  v === null || typeof v === "string";

const isCombatRule = (v: unknown): v is string | null =>
  v === null ||
  (typeof v === "string" &&
    (v === "none" || /^[a-z][a-z0-9_-]{0,63}$/.test(v)));

/**
 * `"combat"` written as an object: the rule as before, and how long a round lasts on the clock
 * (`"6s"`, `"1m"`) and when a combatant is defeated (`"hp<=0"`), each optional.
 */
export interface CombatSettingsText {
  readonly rule?: string | null;
  readonly round?: string;
  readonly defeat?: string;
  readonly [key: string]: unknown;
}

/** The longest round: an hour. */
export const MAX_ROUND_SECONDS = 3600;
const ROUND = /^(\d{1,4})(s|m)$/;
const DEFEAT = /^([a-z][a-z0-9_.-]{0,79})<=(-?\d{1,9})$/;

/** `"6s"` -> 6, `"1m"` -> 60; null when it is not a round length (1 second to an hour). */
export function roundSeconds(text: unknown): number | null {
  if (typeof text !== "string") return null;
  const m = ROUND.exec(text);
  if (!m) return null;
  const n = Number(m[1]) * (m[2] === "m" ? 60 : 1);
  return n >= 1 && n <= MAX_ROUND_SECONDS ? n : null;
}

/** When a combatant is defeated: their counter at or below a number. */
export interface Defeat {
  readonly counter: string;
  readonly atMost: number;
}

/** `"hp<=0"` -> the defeat rule; null when it is not one. */
export function parseDefeat(text: unknown): Defeat | null {
  if (typeof text !== "string") return null;
  const m = DEFEAT.exec(text);
  if (!m) return null;
  return { counter: m[1] as string, atMost: Number(m[2]) };
}

const isCombatSetting = (v: unknown): boolean => {
  if (isCombatRule(v)) return true;
  if (!isRecord(v)) return false;
  return (
    (v.rule === undefined || isCombatRule(v.rule)) &&
    (v.round === undefined || roundSeconds(v.round) !== null) &&
    (v.defeat === undefined || parseDefeat(v.defeat) !== null)
  );
};

/** The combat module's settings: no round length and no defeat rule unless bardo.json gives them. */
export interface CombatSettings {
  readonly roundSeconds: number | null;
  readonly defeat: Defeat | null;
}

export const combatSettings = (config: CampaignConfig): CombatSettings => {
  const c = config.combat;
  if (!isRecord(c)) return { roundSeconds: null, defeat: null };
  return {
    roundSeconds: c.round === undefined ? null : roundSeconds(c.round),
    defeat: c.defeat === undefined ? null : parseDefeat(c.defeat),
  };
};

/** How a campaign resolves fights: not decided yet, no rules at all, or a rule file's id. */
export type CombatChoice =
  | { readonly kind: "unset" }
  | { readonly kind: "none" }
  | { readonly kind: "rule"; readonly rule: string };

/** The stored `combat` field (absent or null, "none", or a rule id) as a choice. */
export const combatChoice = (config: CampaignConfig): CombatChoice => {
  const raw = config.combat ?? null;
  const c = isRecord(raw) ? (isCombatRule(raw.rule) ? raw.rule : null) : raw;
  if (c === null) return { kind: "unset" };
  return c === "none" ? { kind: "none" } : { kind: "rule", rule: c };
};

/** How many levels of arrays and objects bardo.json may nest, the file's own object being the first. */
export const MAX_CONFIG_DEPTH = 32;

/** Whether `root` nests containers deeper than `max` levels. Walks with a list, not recursion. */
const nestsDeeperThan = (root: unknown, max: number): boolean => {
  const todo: { value: unknown; depth: number }[] = [{ value: root, depth: 1 }];
  for (let next = todo.pop(); next !== undefined; next = todo.pop()) {
    const { value, depth } = next;
    if (typeof value !== "object" || value === null) continue;
    if (depth > max) return true;
    for (const child of Object.values(value))
      todo.push({ value: child, depth: depth + 1 });
  }
  return false;
};

export function parseConfig(text: string): ConfigParse {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, message: "bardo.json is not valid JSON." };
  }
  if (!isRecord(raw))
    return { ok: false, message: "bardo.json must hold one JSON object." };
  if (nestsDeeperThan(raw, MAX_CONFIG_DEPTH))
    return {
      ok: false,
      message: `bardo.json nests data deeper than ${MAX_CONFIG_DEPTH} levels.`,
    };
  const o = raw;
  if (
    typeof o.bardo === "number" &&
    Number.isSafeInteger(o.bardo) &&
    o.bardo > CAMPAIGN_FORMAT
  )
    return {
      ok: false,
      newer: true,
      message: `bardo.json is campaign format ${o.bardo}, from a newer Bardo; this one reads formats ${OLDEST_FORMAT} to ${CAMPAIGN_FORMAT}.`,
    };
  if (o.bardo !== 1 && o.bardo !== 2)
    return {
      ok: false,
      message: `bardo.json needs "bardo": ${CAMPAIGN_FORMAT}.`,
    };
  const format: CampaignFormat = o.bardo;
  if (format === 1 && o.modules !== undefined)
    return {
      ok: false,
      message: `"modules" needs "bardo": ${CAMPAIGN_FORMAT}.`,
    };
  const modules = o.modules;
  if (
    format === 2 &&
    (!isStringArray(modules) ||
      modules.length > MAX_CONFIG_MODULES ||
      modules.some((m) => !/^[a-z][a-z0-9-]{0,31}$/.test(m)) ||
      new Set(modules).size !== modules.length)
  )
    return {
      ok: false,
      message: `"modules" must be a list of distinct module ids (at most ${MAX_CONFIG_MODULES}).`,
    };
  if (typeof o.name !== "string" || !validCampaignName(o.name))
    return {
      ok: false,
      message: `bardo.json needs a "name": one line of up to ${MAX_CAMPAIGN_NAME} characters, with no control characters.`,
    };
  const party = o.party ?? [];
  if (
    !isStringArray(party) ||
    party.some((p) => !isValidId(p)) ||
    new Set(party).size !== party.length
  )
    return {
      ok: false,
      message: '"party" must be a list of distinct character ids.',
    };
  const dice = o.dice ?? null;
  if (!nullableString(dice))
    return { ok: false, message: '"dice" must be text or null.' };
  const combat = o.combat ?? null;
  if (!isCombatSetting(combat))
    return {
      ok: false,
      message:
        '"combat" must be null, "none", a rule id, or {"rule": <one of those>, "round": "6s", "defeat": "hp<=0"} (each optional).',
    };
  if (o.travel !== undefined) {
    const t = o.travel;
    const modes = isRecord(t) ? t.modes : undefined;
    if (
      !isRecord(t) ||
      !isRecord(modes) ||
      Object.keys(modes).length > 32 ||
      Object.entries(modes).some(
        ([k, v]) =>
          !/^[a-z][a-z0-9_-]{0,31}$/.test(k) ||
          typeof v !== "number" ||
          !Number.isFinite(v) ||
          v <= 0 ||
          v > 100,
      )
    )
      return {
        ok: false,
        message:
          '"travel" must be {"modes": {"<mode>": <factor>}}, each factor a number above 0 and at most 100.',
      };
  }
  if (o.world !== undefined) {
    const w = o.world;
    if (
      !isRecord(w) ||
      (w.seed !== undefined &&
        (typeof w.seed !== "string" || !WORLD_SEED.test(w.seed))) ||
      (w.minutesPerStage !== undefined &&
        (typeof w.minutesPerStage !== "number" ||
          !Number.isSafeInteger(w.minutesPerStage) ||
          w.minutesPerStage < 1 ||
          w.minutesPerStage > 1440)) ||
      (w.version !== undefined && w.version !== 1 && w.version !== 2)
    )
      return {
        ok: false,
        message:
          '"world" must be {"seed": "<8 to 64 lowercase hex digits>", "minutesPerStage": <1 to 1440>, "version": 1 or 2}.',
      };
  }
  const style = o.style ?? { tone: null, narration: null };
  if (typeof style !== "object" || style === null)
    return {
      ok: false,
      message: '"style" must hold "tone" and "narration" as text or null.',
    };
  // A JSON array passes: it has no tone or narration, and is kept as the object it spreads to.
  const tone = isRecord(style) ? (style.tone ?? null) : null;
  const narration = isRecord(style) ? (style.narration ?? null) : null;
  if (!nullableString(tone) || !nullableString(narration))
    return {
      ok: false,
      message: '"style" must hold "tone" and "narration" as text or null.',
    };
  return {
    ok: true,
    config: {
      ...o,
      bardo: format,
      ...(isStringArray(modules) ? { modules } : {}),
      name: o.name,
      party,
      dice,
      ...(o.combat === undefined
        ? {}
        : { combat: combat as string | null | CombatSettingsText }),
      style: { ...style, tone, narration },
    },
  };
}

export const serializeConfig = (c: CampaignConfig) =>
  `${JSON.stringify(c, null, 2)}\n`;
