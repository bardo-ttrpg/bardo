import { isRecord, isStringArray } from "../guards.ts";
import { isValidId } from "./path.ts";

export const CAMPAIGN_FORMAT = 1;
export const MAX_CAMPAIGN_NAME = 200;
export const WORLD_SEED = /^[0-9a-f]{8,64}$/;

export interface CampaignConfig {
  readonly bardo: 1;
  readonly name: string;
  readonly party: readonly string[];
  readonly dice: string | null;
  readonly combat?: string | null;
  readonly travel?: { readonly modes: Readonly<Record<string, number>> };
  readonly world?: {
    readonly seed?: string;
    readonly minutesPerStage?: number;
    readonly [key: string]: unknown;
  };
  readonly style: {
    readonly tone: string | null;
    readonly narration: string | null;
  };
  readonly [key: string]: unknown;
}

export const defaultConfig = (name: string): CampaignConfig => ({
  bardo: 1,
  name,
  party: [],
  dice: null,
  combat: null,
  style: { tone: null, narration: null },
});

export type ConfigParse =
  | { ok: true; config: CampaignConfig }
  | { ok: false; message: string };

const nullableString = (v: unknown): v is string | null =>
  v === null || typeof v === "string";

const isCombatSetting = (v: unknown): v is string | null =>
  v === null ||
  (typeof v === "string" &&
    (v === "none" || /^[a-z][a-z0-9_-]{0,63}$/.test(v)));

/** How a campaign resolves fights: not decided yet, no rules at all, or a rule file's id. */
export type CombatChoice =
  | { readonly kind: "unset" }
  | { readonly kind: "none" }
  | { readonly kind: "rule"; readonly rule: string };

/** The stored `combat` field (absent or null, "none", or a rule id) as a choice. */
export const combatChoice = (config: CampaignConfig): CombatChoice => {
  const c = config.combat ?? null;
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
  if (o.bardo !== CAMPAIGN_FORMAT)
    return {
      ok: false,
      message: `bardo.json needs "bardo": ${CAMPAIGN_FORMAT}.`,
    };
  if (
    typeof o.name !== "string" ||
    o.name.trim() === "" ||
    o.name.length > MAX_CAMPAIGN_NAME
  )
    return {
      ok: false,
      message: `bardo.json needs a "name" of up to ${MAX_CAMPAIGN_NAME} characters.`,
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
      message: '"combat" must be null, "none" or a rule id.',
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
          w.minutesPerStage > 1440))
    )
      return {
        ok: false,
        message:
          '"world" must be {"seed": "<8 to 64 lowercase hex digits>", "minutesPerStage": <1 to 1440>}.',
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
      bardo: 1,
      name: o.name,
      party,
      dice,
      ...(o.combat === undefined ? {} : { combat }),
      style: { ...style, tone, narration },
    },
  };
}

export const serializeConfig = (c: CampaignConfig) =>
  `${JSON.stringify(c, null, 2)}\n`;
