// bardo.json: the campaign's identity, its party and its house style. Unknown keys are kept,
// so a later Bardo (or the player) can add settings without this version dropping them.
import { isValidId } from "./path.ts";

export const CAMPAIGN_FORMAT = 1;
export const MAX_CAMPAIGN_NAME = 200;
/** A world seed: 8 to 64 lowercase hex digits. */
export const WORLD_SEED = /^[0-9a-f]{8,64}$/;

export interface CampaignConfig {
  readonly bardo: 1;
  readonly name: string;
  readonly party: readonly string[];
  readonly dice: string | null;
  // The rule fights use: null (not decided yet: ask the player), "none" (the system has no
  // combat rules), or a rule id.
  readonly combat?: string | null;
  // Travel modes multiply leg minutes: {"modes": {"foot": 1, "horse": 0.5}}.
  readonly travel?: { readonly modes: Readonly<Record<string, number>> };
  // The generated world: its seed (hex, written by bardo world seed) and how many minutes one
  // stage of a generated route takes (default 60).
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

const nullableString = (v: unknown) => v === null || typeof v === "string";

export function parseConfig(text: string): ConfigParse {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, message: "bardo.json is not valid JSON." };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return { ok: false, message: "bardo.json must hold one JSON object." };
  const o = raw as Record<string, unknown>;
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
    !Array.isArray(party) ||
    party.some((p) => typeof p !== "string" || !isValidId(p)) ||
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
  if (
    !(
      combat === null ||
      combat === "none" ||
      (typeof combat === "string" && /^[a-z][a-z0-9_-]{0,63}$/.test(combat))
    )
  )
    return {
      ok: false,
      message: '"combat" must be null, "none" or a rule id.',
    };
  if (o.travel !== undefined) {
    const t = o.travel as { modes?: unknown };
    const modes = t?.modes;
    if (
      typeof t !== "object" ||
      t === null ||
      Array.isArray(t) ||
      typeof modes !== "object" ||
      modes === null ||
      Array.isArray(modes) ||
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
    const w = o.world as Record<string, unknown>;
    if (
      typeof w !== "object" ||
      w === null ||
      Array.isArray(w) ||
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
  const style = (o.style ?? { tone: null, narration: null }) as Record<
    string,
    unknown
  >;
  if (
    typeof style !== "object" ||
    style === null ||
    !nullableString(style.tone ?? null) ||
    !nullableString(style.narration ?? null)
  )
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
      party: party as string[],
      dice: dice as string | null,
      ...(o.combat === undefined ? {} : { combat: combat as string | null }),
      style: {
        ...style,
        tone: (style.tone ?? null) as string | null,
        narration: (style.narration ?? null) as string | null,
      },
    },
  };
}

export const serializeConfig = (c: CampaignConfig) =>
  `${JSON.stringify(c, null, 2)}\n`;
