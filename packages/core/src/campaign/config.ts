// bardo.json: the campaign's identity, its party and its house style. Unknown keys are kept,
// so a later Bardo (or the player) can add settings without this version dropping them.
import { isValidId } from "./path.ts";

export const CAMPAIGN_FORMAT = 1;
export const MAX_CAMPAIGN_NAME = 200;

export interface CampaignConfig {
  readonly bardo: 1;
  readonly name: string;
  readonly party: readonly string[];
  readonly dice: string | null;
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
