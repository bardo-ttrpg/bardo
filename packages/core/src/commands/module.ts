import {
  type CampaignConfig,
  parseConfig,
  serializeConfig,
} from "../campaign/config.ts";
import type { Rate } from "../economy/currency.ts";
import { type Refusal, refuse } from "../errors.ts";
import {
  LEGACY_MODULE_IDS,
  MODULE_IDS,
  moduleSpec,
  modulesOn,
  withModules,
} from "../modules/enabled.ts";
import { MODULES } from "../modules/modules.ts";
import type { EngineState } from "../state.ts";
import { starterTableText } from "../tables/starter.ts";
import { tablePath } from "../tables/table.ts";
import { TWIST_TABLES } from "./oracle.ts";
import { type FileWrite, type Noop, type Plan, plan } from "./plan.ts";
import type { TableFiles } from "./table.ts";

/** What switching modules reads besides bardo.json: whether a fight runs, and the table files. */
export interface SwitchWorld {
  /** Whether a fight is running (the engine state's fight). */
  readonly fighting: boolean;
  readonly tables: TableFiles;
  /**
   * The engine state and the world pack's exchange rates: switching the economy on keeps the
   * pack's rates in the state, a value the world can shift (review m13 P3-6). Absent: none kept.
   */
  readonly economy?: {
    readonly engine: EngineState;
    readonly rates: Readonly<Record<string, Rate>>;
  };
}

/**
 * The engine state an event that switches modules leaves: with the economy coming on and no rates
 * kept yet, the pack's rates kept in it; else none (the state is not written).
 */
export function ratesKept(
  before: CampaignConfig,
  next: CampaignConfig,
  world: SwitchWorld,
): EngineState | null {
  const e = world.economy;
  if (
    e === undefined ||
    modulesOn(before).includes("economy") ||
    !modulesOn(next).includes("economy") ||
    (e.engine.rates !== undefined && Object.keys(e.engine.rates).length > 0) ||
    Object.keys(e.rates).length === 0
  )
    return null;
  return { ...e.engine, rates: e.rates };
}

/**
 * The files a module brings when it is switched on, written in that same event: for the oracle,
 * the starter inspiration tables its twist rolls on, each one the campaign has no file for (its
 * own is kept). So no question ever writes a file, and the party never learns a twist came up.
 */
export function switchedOnFiles(
  before: CampaignConfig,
  after: CampaignConfig,
  tables: TableFiles,
): FileWrite[] {
  if (
    modulesOn(before).includes("oracle") ||
    !modulesOn(after).includes("oracle")
  )
    return [];
  return TWIST_TABLES.flatMap((id) => {
    const content = starterTableText(id);
    return tables.has(id) || content === null
      ? []
      : [{ path: tablePath(id), content }];
  });
}

/** The ids of the tables `files` copies, for a command's output. */
export const copiedTables = (files: readonly FileWrite[]) =>
  files.map((f) => f.path.slice("tables/".length, -".md".length));

/**
 * Combat switched off while a fight runs would leave a live fight no command can reach, which
 * comes back when combat is on again (review m7 P3-13): end it first.
 */
export function refuseMidFight(
  before: CampaignConfig,
  after: CampaignConfig,
  fighting: boolean,
): Refusal | null {
  return fighting &&
    modulesOn(before).includes("combat") &&
    !modulesOn(after).includes("combat")
    ? refuse(
        "FIGHT_ACTIVE",
        "A fight is running, so combat cannot be switched off: its turn order would stay hidden until combat is on again.",
        "End it first with bardo fight end, then switch combat off.",
      )
    : null;
}

/**
 * One module as `bardo module` lists it. Its keys are compounds, so no plain word becomes one a
 * secret value cannot be searched for.
 */
export interface ModuleLine {
  readonly moduleId: string;
  readonly moduleName: string;
  readonly goodFor: string;
  readonly isOn: boolean;
}

export const moduleLines = (config: CampaignConfig): readonly ModuleLine[] => {
  const on = new Set(modulesOn(config));
  return MODULES.map((m) => ({
    moduleId: m.id,
    moduleName: m.name,
    goodFor: m.goodFor,
    isOn: on.has(m.id),
  }));
};

export const moduleListView = (config: CampaignConfig) => ({
  moduleList: moduleLines(config),
});

/** The ids a command names, checked: every one a module this Bardo knows. */
export function checkModuleIds(ids: readonly string[]): Refusal | null {
  const unknown = ids.filter((id) => moduleSpec(id) === null);
  if (unknown.length === 0) return null;
  return refuse(
    "UNKNOWN_MODULE",
    `No module ${unknown.map((id) => `“${id}”`).join(", ")}. The modules are ${MODULE_IDS.join(", ")}${unknown.includes("core") ? "; the core is always on" : ""}.`,
    "bardo module lists them with what each is good for.",
  );
}

export interface ModuleSwitchOutput {
  readonly switchedOn: readonly string[];
  readonly switchedOff: readonly string[];
  readonly moduleList: readonly ModuleLine[];
  /** The starter tables a module switched on brought into tables/. */
  readonly tablesCopied: readonly string[];
}

/**
 * `bardo module on|off <id>...`: bardo.json at format 2 with those modules on or off. Their
 * files stay as they are either way, so switching one on again restores everything.
 */
export function decideModuleSwitch(
  input: {
    readonly on: boolean;
    readonly ids: readonly string[];
    /** Write AGENTS.md again over hand edits, keeping a copy (EventSpec.guide "switch"). */
    readonly force?: boolean;
  },
  config: CampaignConfig,
  world: SwitchWorld,
): Plan<ModuleSwitchOutput> | Noop<ModuleSwitchOutput> | Refusal {
  if (input.ids.length === 0)
    return refuse("USAGE", "Name at least one module: bardo module on <id>...");
  const bad = checkModuleIds(input.ids);
  if (bad) return bad;
  const before = new Set(modulesOn(config));
  const changed = MODULE_IDS.filter(
    (id) => input.ids.includes(id) && before.has(id) !== input.on,
  );
  const after = input.on
    ? [...before, ...changed]
    : [...before].filter((id) => !changed.includes(id));
  const next = withModules(config, after);
  const copies = switchedOnFiles(config, next, world.tables);
  const output: ModuleSwitchOutput = {
    switchedOn: input.on ? changed : [],
    switchedOff: input.on ? [] : changed,
    moduleList: moduleLines(next),
    tablesCopied: copiedTables(copies),
  };
  if (changed.length === 0) return { noop: true, output };
  const midFight = refuseMidFight(config, next, world.fighting);
  if (midFight) return midFight;
  const names = changed.map((id) => moduleSpec(id)?.name ?? id).join(", ");
  return plan({
    command: "module",
    summary: `Switched ${input.on ? "on" : "off"}: ${names}`,
    data: {
      action: input.on ? "on" : "off",
      modules: changed,
      ...(input.force ? { force: true } : {}),
    },
    changes: [
      { path: "bardo.json", content: serializeConfig(next) },
      ...copies,
    ],
    ...(() => {
      const kept = ratesKept(config, next, world);
      return kept === null ? {} : { state: kept };
    })(),
    output,
  });
}

export interface UpgradeOutput {
  readonly from: number;
  readonly to: number;
  readonly modules: readonly string[];
}

/**
 * The upgrade of a format-1 campaign: bardo.json at format 2, naming every module it had (a
 * campaign made before modules keeps everything). Null when the campaign is not format 1.
 */
export function decideUpgrade(configText: string): Plan<UpgradeOutput> | null {
  const parsed = parseConfig(configText);
  if (!parsed.ok || parsed.config.bardo !== 1) return null;
  const next = withModules(parsed.config, LEGACY_MODULE_IDS);
  return plan({
    command: "upgrade",
    summary: `Upgraded the campaign to format 2; every module stays on (${LEGACY_MODULE_IDS.join(", ")})`,
    data: { from: 1, to: 2, modules: LEGACY_MODULE_IDS },
    changes: [{ path: "bardo.json", content: serializeConfig(next) }],
    output: { from: 1, to: 2, modules: LEGACY_MODULE_IDS },
  });
}

/**
 * A bardo.json a command decided from a format-1 file, written after the upgrade in the same
 * commit: the same change at format 2 with every module it had on, so the command never writes
 * the old format back. Any other text is kept as it is.
 */
export function upgradedConfigText(text: string): string {
  const parsed = parseConfig(text);
  return parsed.ok && parsed.config.bardo === 1
    ? serializeConfig(withModules(parsed.config, LEGACY_MODULE_IDS))
    : text;
}
