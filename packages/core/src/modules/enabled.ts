import type { CampaignConfig } from "../campaign/config.ts";
import { type Refusal, refuse } from "../errors.ts";
import { withLanguageSeed } from "../languages/lexicon.ts";
import { MODULES, type ModuleSpec } from "./modules.ts";

export const MODULE_IDS: readonly string[] = MODULES.map((m) => m.id);

/**
 * The modules a format-1 campaign (made before modules) has on: every module there was when
 * modules came (M7). A module added since starts off there too, as in any campaign.
 */
export const LEGACY_MODULE_IDS: readonly string[] = [
  "world",
  "calendar",
  "combat",
];

export const moduleSpec = (id: string): ModuleSpec | null =>
  MODULES.find((m) => m.id === id) ?? null;

/**
 * The modules that are on: a format-1 campaign (made before modules) has the legacy modules; a
 * format-2 one has the ones bardo.json names that this Bardo knows, in Bardo's order.
 */
export function modulesOn(config: CampaignConfig): readonly string[] {
  if (config.bardo === 1 || config.modules === undefined)
    return LEGACY_MODULE_IDS;
  const named = new Set(config.modules);
  return MODULE_IDS.filter((id) => named.has(id));
}

/** Whether a module (or the core, which is always on) is on in this campaign. */
export const isModuleOn = (config: CampaignConfig, id: string) =>
  id === "core" || modulesOn(config).includes(id);

/** Ids bardo.json names that this Bardo does not know (a newer Bardo's, or a typo). */
export const unknownModules = (config: CampaignConfig): readonly string[] =>
  (config.modules ?? []).filter((id) => moduleSpec(id) === null);

/** The module that owns a CLI command (`world seed`, `fight`), or null for a core command. */
export function moduleOfCommand(path: readonly string[]): ModuleSpec | null {
  for (let n = path.length; n > 0; n--) {
    const typed = path.slice(0, n).join(" ");
    const m = MODULES.find((x) => x.commands.includes(typed));
    if (m) return m;
  }
  return null;
}

/** The config at format 2 with these modules on, in Bardo's order (unknown ids it names are kept). */
export const withModules = (
  config: CampaignConfig,
  on: readonly string[],
): CampaignConfig => {
  const want = new Set(on);
  return {
    // switching the languages module on freezes the seed its words grow from
    ...(want.has("languages") ? withLanguageSeed(config) : config),
    bardo: 2,
    modules: [
      ...MODULE_IDS.filter((id) => want.has(id)),
      ...unknownModules(config),
    ],
  };
};

/** The refusal for a command of a module that is off. */
export const moduleOffRefusal = (id: string): Refusal => {
  const m = moduleSpec(id);
  return refuse(
    "MODULE_OFF",
    `The ${m?.name ?? id} module is off in this campaign, so its commands are too. Its files are kept.`,
    `If the game needs it, switch it on: bardo module on ${id}`,
  );
};
