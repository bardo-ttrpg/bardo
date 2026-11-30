import type { CampaignConfig } from "../campaign/config.ts";
import type { Warning } from "../errors.ts";
import type { CalendarDef } from "../time/calendar.ts";
import {
  CALENDAR_PATH,
  type CalendarParse,
  parseCalendar,
} from "../time/calendarFile.ts";
import { ATLAS_PATH, type AtlasParse, parseAtlas } from "./atlas.ts";
import type { EconomyProfile } from "./economy.ts";
import type { HistoryEvent } from "./history.ts";
import { goodNames, PACK_PATH, type PackParse, parsePack } from "./pack.ts";
import { DEFAULT_PACK } from "./packs.ts";
import type { WorldData } from "./view.ts";
import {
  GEOGRAPHY_PATH,
  type GeographyDoc,
  HISTORY_PATH,
  MARKETS_PATH,
  parseGeography,
  parseHistory,
  parseMarkets,
  type WorldParse,
} from "./worldFiles.ts";

/** How many minutes one stage of a route takes when bardo.json's world does not say. */
export const DEFAULT_MINUTES_PER_STAGE = 60;

/** The text of each world file; null when it is absent, or when the caller needs no reading of it. */
export interface WorldTexts {
  readonly pack: string | null;
  readonly calendar: string | null;
  readonly geography: string | null;
  readonly history: string | null;
  readonly markets: string | null;
  /** rules/world/atlas.md (a deep world's). */
  readonly atlas?: string | null;
}

/** What each file's text made of itself; null when there was none. */
export interface WorldParsed {
  readonly pack: PackParse | null;
  readonly calendar: CalendarParse | null;
  readonly geography: WorldParse<GeographyDoc> | null;
  readonly history: WorldParse<readonly HistoryEvent[]> | null;
  /** Read without the pack's goods: a good the pack lacks is for the caller to report. */
  readonly markets: WorldParse<readonly EconomyProfile[]> | null;
  readonly atlas: AtlasParse | null;
}

export interface WorldReading {
  /** What the views use: a file that does not read is left out (null), the pack falls back to the default. */
  readonly world: WorldData;
  /** A world file is there but does not read, so the views leave the world out and world seed refuses to write over it. */
  readonly broken: boolean;
  readonly warnings: readonly Warning[];
  readonly packExists: boolean;
  readonly calendarExists: boolean;
  readonly parsed: WorldParsed;
}

/** The campaign calendar, or null (with a warning when the file is there but does not read). */
export function readCalendar(text: string | null): {
  readonly calendar: CalendarDef | null;
  readonly warnings: readonly Warning[];
  readonly parsed: CalendarParse | null;
} {
  if (text === null) return { calendar: null, warnings: [], parsed: null };
  const parsed = parseCalendar(text);
  if (parsed.ok) return { calendar: parsed.calendar, warnings: [], parsed };
  return {
    calendar: null,
    warnings: [
      {
        code: "BAD_CALENDAR",
        message: `${CALENDAR_PATH} does not read (${parsed.issues.join(", ")}), so time shows as Day N, HH:MM. Run bardo check.`,
        path: CALENDAR_PATH,
      },
    ],
    parsed,
  };
}

/**
 * `settings` is bardo.json's `world` (its seed and minutes per stage). A file left out of
 * `texts` reads as absent.
 */
export function readWorld(
  given: Partial<WorldTexts>,
  settings: CampaignConfig["world"],
): WorldReading {
  const texts: WorldTexts = {
    pack: null,
    calendar: null,
    geography: null,
    history: null,
    markets: null,
    atlas: null,
    ...given,
  };
  const cal = readCalendar(texts.calendar);
  const warnings: Warning[] = [...cal.warnings];
  let broken = false;
  const unreadable = (path: string, what: string) => {
    broken = true;
    warnings.push({
      code: "BAD_WORLD_FILE",
      message: `${path} does not read (${what}), so the world is left out. Run bardo check.`,
      path,
    });
  };
  const doc = <D>(
    path: string,
    parsed:
      | { readonly ok: true; readonly doc: D }
      | { readonly ok: false; readonly issues: readonly string[] }
      | null,
  ): D | null => {
    if (parsed === null) return null;
    if (parsed.ok) return parsed.doc;
    unreadable(path, parsed.issues.join(", "));
    return null;
  };

  const pack = texts.pack === null ? null : parsePack(texts.pack);
  if (pack && !pack.ok) unreadable(PACK_PATH, "its schema does not hold");
  const worldPack = pack?.ok ? pack.pack : DEFAULT_PACK;

  const geography =
    texts.geography === null
      ? null
      : parseGeography(texts.geography, worldPack);
  const markets = texts.markets === null ? null : parseMarkets(texts.markets);
  const history =
    texts.history === null ? null : parseHistory(texts.history, worldPack);
  const goods = goodNames(worldPack);
  const atlas = texts.atlas == null ? null : parseAtlas(texts.atlas);

  const world: WorldData = {
    seed: settings?.seed ?? null,
    pack: worldPack,
    calendar: cal.calendar,
    geography: doc(GEOGRAPHY_PATH, geography),
    markets: doc(
      MARKETS_PATH,
      texts.markets === null ? null : parseMarkets(texts.markets, goods),
    ),
    history: doc(HISTORY_PATH, history),
    atlas: doc(ATLAS_PATH, atlas),
    minutesPerStage: settings?.minutesPerStage ?? DEFAULT_MINUTES_PER_STAGE,
  };
  return {
    world,
    broken,
    warnings,
    packExists: texts.pack !== null,
    calendarExists: texts.calendar !== null,
    parsed: { pack, calendar: cal.parsed, geography, history, markets, atlas },
  };
}
