// Modules (ADR 0004) and the campaign format: which modules are on, switching them, the modules
// answer of session zero, and the upgrade of a campaign made before modules.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type CampaignConfig,
  defaultConfig,
  parseConfig,
  serializeConfig,
} from "../src/campaign/config.ts";
import { checkCampaign } from "../src/commands/check.ts";
import {
  decideModuleSwitch,
  decideUpgrade,
  upgradedConfigText,
} from "../src/commands/module.ts";
import type { Noop, Plan } from "../src/commands/plan.ts";
import {
  decideModulesAnswer,
  decideSetupAnswer,
  setupView,
} from "../src/commands/setup.ts";
import { isRefusal, type Refusal } from "../src/errors.ts";

const NO_FIGHT = { fighting: false, tables: new Map() } as const;

import { type DiceLine, type EventLine, parseLog } from "../src/log/events.ts";
import { EVENT_SPECS } from "../src/log/registry.ts";
import {
  isModuleOn,
  LEGACY_MODULE_IDS,
  MODULE_IDS,
  moduleOfCommand,
  modulesOn,
} from "../src/modules/enabled.ts";
import { MODULES } from "../src/modules/modules.ts";
import {
  newSessionZero,
  parseSessionZero,
  SESSION_ZERO_PATH,
  serializeSessionZero,
} from "../src/story/sessionZero.ts";
import { parseTableFile } from "../src/tables/table.ts";
import { written } from "./helpers.ts";

const ok = <T>(r: Plan<T> | Noop<unknown> | Refusal): Plan<T> => {
  if (isRefusal(r)) throw new Error(`${r.code}: ${r.message}`);
  if ("noop" in r) throw new Error("noop");
  return r;
};
const codeOf = (r: unknown) =>
  isRefusal(r)
    ? r.code
    : r !== null && typeof r === "object" && "noop" in r
      ? "NOOP"
      : "OK";
const configOf = (text: string): CampaignConfig => {
  const c = parseConfig(text);
  if (!c.ok) throw new Error(c.message);
  return c.config;
};
const v1 = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({ bardo: 1, name: "Old", party: [], dice: null, ...extra });

describe("the module registry", () => {
  it("lists world, calendar, combat, factions, players, languages, exploration, oracle and the M14 modules, each with a name, a plain good-for sentence and a guide section", () => {
    expect(MODULE_IDS).toEqual([
      "world",
      "calendar",
      "combat",
      "factions",
      // M12: the people at the table ("players": a table is a list the dice pick from)
      "players",
      // M13: items, and the economy
      "items",
      "economy",
      // M17: each people's language, who speaks what
      "languages",
      // M14: hidden ways, travel by road and weather, supplies and the map
      "exploration",
      "oracle",
      // M14
      "encounters",
      "downtime",
      "puzzles",
      // M16: the world moves on its own
      "simulation",
    ]);
    for (const m of MODULES) {
      expect(m.name.length).toBeGreaterThan(2);
      expect(m.goodFor).toMatch(/^[A-Z].{20,}\.$/);
      expect(m.guide).toBe(m.id);
    }
  });
  it("owns exactly the event kinds whose specs name it", () => {
    for (const m of MODULES)
      for (const key of m.events) {
        const [command, action] = key.split("/");
        const specs = EVENT_SPECS.filter(
          (k) =>
            k.command === command && (action === "*" || k.action === action),
        );
        expect(specs.length, key).toBeGreaterThan(0);
        for (const k of specs) expect(k.module, key).toBe(m.id);
      }
    for (const k of EVENT_SPECS)
      if (k.module !== "core")
        expect(
          MODULES.find((m) => m.id === k.module)?.events.some(
            (e) => e === `${k.command}/*` || e === `${k.command}/${k.action}`,
          ),
          `${k.command}/${k.action}`,
        ).toBe(true);
  });
  it("finds the module of a command, from its longest name", () => {
    expect(moduleOfCommand(["world", "seed"])?.id).toBe("world");
    expect(moduleOfCommand(["world"])?.id).toBe("world");
    expect(moduleOfCommand(["fight", "start"])?.id).toBe("combat");
    expect(moduleOfCommand(["name"])).toBeNull();
    expect(moduleOfCommand(["scene"])).toBeNull();
  });
});

describe("the campaign format", () => {
  it("reads format 1 as every module it had on (not those added since), format 2 as the modules it names", () => {
    expect(modulesOn(configOf(v1()))).toEqual(["world", "calendar", "combat"]);
    expect(modulesOn(configOf(v1()))).toEqual(LEGACY_MODULE_IDS);
    const c2 = configOf(
      JSON.stringify({ bardo: 2, modules: ["combat"], name: "New" }),
    );
    expect(modulesOn(c2)).toEqual(["combat"]);
    expect(isModuleOn(c2, "world")).toBe(false);
    expect(isModuleOn(c2, "core")).toBe(true);
    expect(modulesOn(defaultConfig("X"))).toEqual([]);
  });
  it("refuses a newer format clearly, and bad modules", () => {
    const newer = parseConfig(JSON.stringify({ bardo: 3, name: "Future" }));
    expect(newer).toMatchObject({ ok: false, newer: true });
    if (!newer.ok) expect(newer.message).toMatch(/newer Bardo/);
    for (const bad of [
      { bardo: 2, name: "x" },
      { bardo: 2, name: "x", modules: "world" },
      { bardo: 2, name: "x", modules: ["world", "world"] },
      { bardo: 2, name: "x", modules: ["World"] },
      { bardo: 1, name: "x", modules: [] },
    ])
      expect(parseConfig(JSON.stringify(bad)).ok, JSON.stringify(bad)).toBe(
        false,
      );
  });
  it("upgrades format 1 to 2 with every module on, keeping every other key", () => {
    const text = v1({ combat: "struggle", extra: { a: 1 } });
    const up = decideUpgrade(text);
    if (!up) throw new Error("no upgrade");
    expect(up.command).toBe("upgrade");
    const after = configOf(written(up.changes[0]));
    expect(after).toMatchObject({
      bardo: 2,
      modules: LEGACY_MODULE_IDS,
      combat: "struggle",
      extra: { a: 1 },
    });
    expect(decideUpgrade(written(up.changes[0]))).toBeNull();
    expect(decideUpgrade("not json")).toBeNull();
  });
  it("a bardo.json decided from a format-1 file is written at format 2 with every module on (property)", () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom("wren", "ash", "tamsin"), { maxLength: 3 }),
        fc.option(fc.constantFrom("2d6", "d20"), { nil: null }),
        (party, dice) => {
          const text = v1({ party: [...new Set(party)], dice });
          const out = configOf(upgradedConfigText(text));
          expect(out.bardo).toBe(2);
          expect(modulesOn(out)).toEqual(LEGACY_MODULE_IDS);
          expect(out.party).toEqual([...new Set(party)]);
          const v2 = serializeConfig(out);
          expect(upgradedConfigText(v2)).toBe(v2);
        },
      ),
    );
  });
});

describe("bardo module on|off", () => {
  const core = defaultConfig("X");
  it("switches modules on and off, at format 2, and is a noop when nothing changes", () => {
    const on = ok(
      decideModuleSwitch(
        { on: true, ids: ["combat", "world"] },
        core,
        NO_FIGHT,
      ),
    );
    expect(on.command).toBe("module");
    expect(on.data).toEqual({ action: "on", modules: ["world", "combat"] });
    const c = configOf(written(on.changes[0]));
    expect(c.modules).toEqual(["world", "combat"]);
    expect(
      codeOf(decideModuleSwitch({ on: true, ids: ["world"] }, c, NO_FIGHT)),
    ).toBe("NOOP");
    const off = ok(
      decideModuleSwitch({ on: false, ids: ["world"] }, c, NO_FIGHT),
    );
    expect(configOf(written(off.changes[0])).modules).toEqual(["combat"]);
    const old = ok(
      decideModuleSwitch(
        { on: false, ids: ["calendar"] },
        configOf(v1()),
        NO_FIGHT,
      ),
    );
    expect(configOf(written(old.changes[0]))).toMatchObject({
      bardo: 2,
      modules: ["world", "combat"],
    });
  });
  it("refuses an unknown module, the core and an empty list", () => {
    expect(
      codeOf(
        decideModuleSwitch(
          { on: true, ids: ["no-such-module"] },
          core,
          NO_FIGHT,
        ),
      ),
    ).toBe("UNKNOWN_MODULE");
    expect(
      codeOf(decideModuleSwitch({ on: false, ids: ["core"] }, core, NO_FIGHT)),
    ).toBe("UNKNOWN_MODULE");
    expect(
      codeOf(decideModuleSwitch({ on: true, ids: [] }, core, NO_FIGHT)),
    ).toBe("USAGE");
  });
  it("switching the oracle on copies the starter inspiration tables it lacks, in that event (review m8 P3-2)", () => {
    const paths = (p: Plan) => p.changes.map((c) => c.path);
    const on = ok(
      decideModuleSwitch({ on: true, ids: ["oracle"] }, core, NO_FIGHT),
    );
    expect(paths(on)).toEqual([
      "bardo.json",
      "tables/inspiration-action.md",
      "tables/inspiration-subject.md",
    ]);
    expect(on.output).toMatchObject({
      tablesCopied: ["inspiration-action", "inspiration-subject"],
    });
    const own = new Map([
      ["inspiration-action", { text: "mine", parse: parseTableFile("mine") }],
    ]);
    const kept = ok(
      decideModuleSwitch({ on: true, ids: ["oracle"] }, core, {
        fighting: false,
        tables: own,
      }),
    );
    expect(paths(kept)).toEqual([
      "bardo.json",
      "tables/inspiration-subject.md",
    ]);
    const withOracle = configOf(written(on.changes[0]));
    expect(
      paths(
        ok(
          decideModuleSwitch(
            { on: false, ids: ["oracle"] },
            withOracle,
            NO_FIGHT,
          ),
        ),
      ),
    ).toEqual(["bardo.json"]);
    expect(
      paths(
        ok(
          decideModuleSwitch(
            { on: true, ids: ["world"] },
            withOracle,
            NO_FIGHT,
          ),
        ),
      ),
    ).toEqual(["bardo.json"]);
    const answered = ok(
      decideModulesAnswer(
        { ids: ["oracle"], youDecide: false },
        newSessionZero(),
        core,
        NO_FIGHT,
      ),
    );
    expect(paths(answered)).toEqual([
      SESSION_ZERO_PATH,
      "bardo.json",
      "tables/inspiration-action.md",
      "tables/inspiration-subject.md",
    ]);
  });
  it("keeps an id it does not know, which a newer Bardo may have written", () => {
    const c = configOf(
      JSON.stringify({ bardo: 2, name: "x", modules: ["no-such-module"] }),
    );
    const on = ok(
      decideModuleSwitch({ on: true, ids: ["world"] }, c, NO_FIGHT),
    );
    expect(configOf(written(on.changes[0])).modules).toEqual([
      "world",
      "no-such-module",
    ]);
  });
});

describe("the modules question of session zero", () => {
  const sz = newSessionZero();
  const core = defaultConfig("X");
  it("comes after the setting, and bardo setup lists each module with what it is good for", () => {
    expect(sz.answers.map((a) => a.id).slice(0, 3)).toEqual([
      "game",
      "setting",
      "modules",
    ]);
    const atModules = {
      ...sz,
      answers: sz.answers.map((a) =>
        a.id === "game" || a.id === "setting"
          ? { ...a, state: "you-decide" as const }
          : a,
      ),
    };
    const v = setupView(atModules, false, true, false, [
      { moduleId: "world", moduleName: "World", goodFor: "g.", isOn: false },
    ]);
    expect(v.nextQuestion).toMatchObject({
      questionId: "modules",
      moduleChoices: [{ moduleId: "world" }],
    });
    expect(setupView(sz, false).nextQuestion).not.toHaveProperty(
      "moduleChoices",
    );
  });
  it("records the answer and switches those modules on and the others off, in one event", () => {
    const p = ok(
      decideModulesAnswer(
        { ids: ["combat", "world"], youDecide: false },
        sz,
        { ...core, modules: ["calendar"] },
        NO_FIGHT,
      ),
    );
    expect(p.changes.map((c) => c.path)).toEqual([
      "story/session-zero.md",
      "bardo.json",
    ]);
    expect(configOf(written(p.changes[1])).modules).toEqual([
      "world",
      "combat",
    ]);
    const z = parseSessionZero(written(p.changes[0]));
    expect(
      z.ok && z.value.answers.find((a) => a.id === "modules"),
    ).toMatchObject({ state: "answered", text: "world, combat" });
    expect(p.data).toMatchObject({
      question: "modules",
      modules: ["world", "combat"],
    });
  });
  it("--you-decide marks it the GM's choice and still names the modules; none is the core alone", () => {
    const p = ok(
      decideModulesAnswer(
        { ids: ["calendar"], youDecide: true },
        sz,
        core,
        NO_FIGHT,
      ),
    );
    const z = parseSessionZero(written(p.changes[0]));
    expect(
      z.ok && z.value.answers.find((a) => a.id === "modules"),
    ).toMatchObject({ state: "you-decide", text: "calendar" });
    const none = ok(
      decideModulesAnswer(
        { ids: ["none"], youDecide: false },
        sz,
        { ...core, modules: ["world"] },
        NO_FIGHT,
      ),
    );
    expect(configOf(written(none.changes[1])).modules).toEqual([]);
    expect(
      codeOf(
        decideModulesAnswer(
          { ids: ["none"], youDecide: false },
          sz,
          core,
          NO_FIGHT,
        ),
      ),
    ).toBe("OK");
  });
  it("refuses no ids, none with others, an unknown module, and a plain answer", () => {
    for (const [ids, code] of [
      [[], "USAGE"],
      [["none", "world"], "USAGE"],
      [["no-such-module"], "UNKNOWN_MODULE"],
    ] as const)
      expect(
        codeOf(
          decideModulesAnswer({ ids, youDecide: true }, sz, core, NO_FIGHT),
        ),
        ids.join(","),
      ).toBe(code);
    expect(
      codeOf(
        decideSetupAnswer(
          { id: "modules", answer: "world please", youDecide: false },
          sz,
        ),
      ),
    ).toBe("USAGE");
  });
  it("a session zero file written before the question reads with it open", () => {
    const text = serializeSessionZero(sz)
      .split("\n## Modules\n")
      .map((part, i) =>
        i === 0 ? part : part.slice(part.indexOf("\n## ") + 1),
      )
      .join("\n");
    expect(text).not.toContain("q:modules");
    const z = parseSessionZero(text);
    expect(z.ok).toBe(true);
    if (z.ok)
      expect(z.value.answers.find((a) => a.id === "modules")).toMatchObject({
        state: "open",
      });
  });
});

describe("check and modules", () => {
  const noLogs = {
    events: parseLog<EventLine>("", () => null),
    dice: parseLog<DiceLine>("", () => null),
  };
  const run = (config: Record<string, unknown>) =>
    checkCampaign({
      configText: JSON.stringify(config),
      files: [],
      ...noLogs,
    }).warnings.map((w) => w.code);
  it("warns about the combat rule only while combat is on", () => {
    const base = { name: "x", combat: "missing-rule" };
    expect(run({ ...base, bardo: 1 })).toContain("UNKNOWN_RULE");
    expect(run({ ...base, bardo: 2, modules: ["combat"] })).toContain(
      "UNKNOWN_RULE",
    );
    expect(run({ ...base, bardo: 2, modules: [] })).not.toContain(
      "UNKNOWN_RULE",
    );
  });
  it("warns about a module id it does not know", () => {
    expect(run({ name: "x", bardo: 2, modules: ["no-such-module"] })).toContain(
      "UNKNOWN_MODULE",
    );
  });
});
