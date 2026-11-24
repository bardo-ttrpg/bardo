// An entity's file is named after its id, and a coding agent loads CLAUDE.md, AGENTS.md, GEMINI.md
// and the like as instructions (case-insensitively on macOS and Windows). So a new id is never one
// of those words, and an id Bardo derives from a name steers around them. A campaign that already
// holds such a file is read like any other; only writing to it is refused.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import {
  AGENT_FILE_STEMS,
  AGENT_FILE_STEMS_TEXT,
  isAgentFileName,
  isNewId,
  isValidId,
  slugify,
} from "../src/campaign/path.ts";
import { type AddInput, decideAdd, neutralId } from "../src/commands/add.ts";
import { checkCampaign } from "../src/commands/check.ts";
import { decideRulesAdd } from "../src/commands/rules.ts";
import {
  checkUndoBlob,
  decideUndo,
  isWritablePath,
  refuseAgentFile,
} from "../src/commands/undo.ts";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import { ERROR_CODES, isRefusal, type Refusal } from "../src/errors.ts";
import { sha256Hex } from "../src/hash.ts";
import { type DiceLine, type EventLine, parseLog } from "../src/log/events.ts";
import type { CommitContext, Entity } from "../src/world.ts";
import { written } from "./helpers.ts";

const ctx: CommitContext = {
  seq: 4,
  ts: "2026-11-20T10:00:00.000Z",
  today: "2026-11-20",
  minute: 0,
};
const world = (entities: Entity[] = []) => ({
  config: defaultConfig("T"),
  entities: new Map(entities.map((e) => [e.header.id, e] as const)),
  paths: new Set(entities.map((e) => e.path)),
});
const add = (input: AddInput, entities: Entity[] = []) =>
  decideAdd(input, world(entities), ctx);
const stored = (input: AddInput, entities: Entity[] = []) => {
  const p = add(input, entities);
  if (isRefusal(p)) throw new Error(p.message);
  const w = p.changes[0];
  if (w === undefined) throw new Error("no write");
  const { header } = parseEntityFile(written(w));
  if (!header) throw new Error("no header");
  return { path: w.path, header };
};

describe("the reserved agent file stems", () => {
  it("are one list, compared without regard to case or Unicode case folding", () => {
    expect([...AGENT_FILE_STEMS]).toEqual([
      "claude",
      "agents",
      "agent",
      "gemini",
      "qwen",
    ]);
    for (const n of [
      "claude",
      "CLAUDE.md",
      "Agents.md",
      "AGENT.md",
      "gemini.MD",
      "GeMiNi.md",
      "QWEN.md",
      "qwen.md",
      "claude.local.md",
      "agentſ.md",
    ])
      expect(isAgentFileName(n), n).toBe(true);
    for (const n of [
      "claudia.md",
      "claude-2.md",
      "agentic.md",
      "the-agents.md",
      "geminid.md",
      "xclaude.md",
      "qwen-2.md",
    ])
      expect(isAgentFileName(n), n).toBe(false);
  });

  it("are not new ids, and near misses are", () => {
    for (const id of AGENT_FILE_STEMS) expect(isNewId(id), id).toBe(false);
    for (const id of [
      "claude-2",
      "claudia",
      "agentic",
      "the-agents",
      "gemini2",
    ])
      expect(isNewId(id), id).toBe(true);
    expect(isNewId("con")).toBe(false);
  });

  it("stay readable: an existing entity with such an id loads", () => {
    for (const id of AGENT_FILE_STEMS) {
      expect(isValidId(id), id).toBe(true);
      const { header } = parseEntityFile(
        `---\nbardo: npc\nid: ${id}\nname: "X"\n---\n`,
      );
      expect(header?.id).toBe(id);
    }
  });

  it("are all named, from the one list, in every message that names them", () => {
    expect(AGENT_FILE_STEMS_TEXT).toBe("claude, agents, agent, gemini or qwen");
    expect(ERROR_CODES.BAD_ID[1]).toContain(
      `reserved device name or an agent instruction file name such as ${AGENT_FILE_STEMS_TEXT}`,
    );
    expect(ERROR_CODES.AGENT_FILE_NAME[1]).toContain(AGENT_FILE_STEMS_TEXT);
    expect(refuseAgentFile("npcs/claude.md").message).toContain(
      AGENT_FILE_STEMS_TEXT,
    );
  });
});

describe("an id Bardo derives from a name", () => {
  it("steers around the reserved stems and never errors", () => {
    expect(slugify("Claude")).toBe("claude");
    expect(slugify("Sister Ide")).toBe("sister-ide");
    const w = world();
    expect(neutralId("Claude", "npc", w)).toBe("claude-2");
    expect(neutralId("QWEN", "thing", w)).toBe("qwen-2");
  });

  it("keeps the old output for device names (byte-identical)", () => {
    expect(slugify("Con")).toBe("con-x");
    expect(slugify("nul")).toBe("nul-x");
    expect(neutralId("Con", "npc", world())).toBe("con-x");
    expect(neutralId("a Nul", "npc", world())).toBe("nul-x");
    expect(neutralId("a hooded pilgrim", "npc", world())).toBe(
      "hooded-pilgrim",
    );
  });

  it("numbers a neutral id with the existing collision scheme", () => {
    const w = world();
    expect(neutralId("The Agents", "npc", w)).toBe("agents-2");
    expect(neutralId("a Claude", "npc", w)).toBe("claude-2");
  });

  it("keeps a seeded id's stem plain: claude-<hex>, never claude-2-<hex>", () => {
    const stem = slugify("Claude") ?? "";
    expect(stem).toBe("claude");
    expect(isNewId(`${stem}-1a2b3c`)).toBe(true);
  });

  it("keeps the name: add Claude stores npcs/claude-2.md, shown as Claude", () => {
    const { path, header } = stored({ kind: "npc", name: "Claude" });
    expect(path).toBe("npcs/claude-2.md");
    expect(header.id).toBe("claude-2");
    expect(header.name).toBe("Claude");
  });

  it("keeps shown_as: a hidden NPC shown as The Agents gets agents-2", () => {
    const { path, header } = stored({
      kind: "npc",
      name: "Vexa Roth",
      shownAs: "The Agents",
    });
    expect(path).toBe("npcs/agents-2.md");
    expect(header.shownAs).toBe("The Agents");
  });
});

describe("an explicit id", () => {
  it("claude, agents, agent, gemini or qwen is refused with the reason", () => {
    for (const id of [...AGENT_FILE_STEMS, "Agents", "GEMINI"]) {
      const r = add({ kind: "npc", name: "Claude", id }) as Refusal;
      expect(isRefusal(r), id).toBe(true);
      expect(r.code).toBe("BAD_ID");
      expect(`${r.message} ${r.hint ?? ""}`).toContain(
        `agent instruction file name such as ${AGENT_FILE_STEMS_TEXT}`,
      );
    }
  });

  it("is refused for a new rule too, as BAD_ID (no file exists to name)", () => {
    for (const id of [...AGENT_FILE_STEMS, "Agent"]) {
      const r = decideRulesAdd(
        { id, roll: "2d6", bands: [], tie: null, text: null },
        { exists: false },
        ctx,
      ) as Refusal;
      expect(isRefusal(r), id).toBe(true);
      expect(r.code, id).toBe("BAD_ID");
    }
    expect(
      isRefusal(
        decideRulesAdd(
          { id: "sneak", roll: "2d6", bands: [], tie: null, text: null },
          { exists: false },
          ctx,
        ),
      ),
    ).toBe(false);
  });
});

describe("the write gate", () => {
  it("refuses an agent file name in every folder, whatever the case", () => {
    for (const p of [
      "npcs/claude.md",
      "npcs/Claude.md",
      "npcs/CLAUDE.md",
      "npcs/Agents.md",
      "npcs/agents.md",
      "npcs/agent.md",
      "npcs/qwen.md",
      "characters/gemini.md",
      "places/GEMINI.md",
      "things/Gemini.md",
      "rules/gemini.md",
      "rules/Claude.md",
      "knowledge/agents.md",
      "sessions/claude.md",
      "rules/world/gemini.md",
      "rules/world/AGENTS.md",
      "npcs/agentſ.md",
    ])
      expect(isWritablePath(p), p).toBe(false);
  });

  it("still accepts the near misses", () => {
    for (const p of [
      "npcs/claude-2.md",
      "npcs/claudia.md",
      "rules/agents-2.md",
      "knowledge/gemini-2.md",
    ])
      expect(isWritablePath(p), p).toBe(true);
  });

  it("refuses with its own code, naming the file and the fix", () => {
    const r = refuseAgentFile("npcs/claude.md");
    expect(r.code).toBe("AGENT_FILE_NAME");
    expect(r.message).toContain("npcs/claude.md");
    expect(`${r.message} ${r.hint}`).toMatch(/[Rr]ename/);
    expect(ERROR_CODES.AGENT_FILE_NAME[0]).toBe("refusal");
  });
});

describe("undo of an event that touched such a file", () => {
  const before = '---\nbardo: npc\nid: agents\nname: "Hollis"\n---\n';
  const image = (path: string) => ({
    v: 1,
    seq: 5,
    files: [{ path, before, after: sha256Hex("now") }],
  });
  const event = (path: string): EventLine =>
    ({
      v: 1,
      seq: 5,
      id: "ev-5",
      ts: "",
      minute: 0,
      command: "counter",
      summary: "hp",
      data: {},
      files: [{ path, before: sha256Hex(before), after: sha256Hex("now") }],
      rolls: [],
      undoes: null,
      undoable: true,
    }) as unknown as EventLine;

  it("keeps its image readable", () => {
    expect(checkUndoBlob(image("npcs/agents.md"))).not.toBeNull();
  });

  it("is refused with the specific code, not NOTHING_TO_UNDO", () => {
    const blob = checkUndoBlob(image("npcs/agents.md"));
    const r = decideUndo(
      {
        events: [event("npcs/agents.md")],
        blob: () => blob,
        currentHash: () => sha256Hex("now"),
        shows: () => true,
      },
      ctx,
    );
    expect(isRefusal(r)).toBe(true);
    const refusal = r as Refusal;
    expect(refusal.code).toBe("AGENT_FILE_NAME");
    expect(refusal.message).toContain("npcs/agents.md");
  });
});

describe("a campaign that already holds such files", () => {
  const config = JSON.stringify({
    bardo: 1,
    name: "T",
    party: ["hero"],
    dice: null,
    style: { tone: null, narration: null },
  });
  const file = (path: string, text: string) => ({
    path,
    text,
    hash: sha256Hex(text),
  });
  const noLogs = {
    events: parseLog<EventLine>("", () => null),
    dice: parseLog<DiceLine>("", () => null),
  };
  const place = '---\nbardo: place\nid: claude\nname: "The Keep"\n---\n';
  const hero =
    '---\nbardo: character\nid: hero\nname: "Hero"\nat: claude\n---\n';
  const lord =
    '---\nbardo: npc\nid: gemini\nname: "Lord Vex"\nat: claude\n---\n';
  const rule =
    "---\nbardo: rule\nid: gemini\nstatus: draft\nroll: 2d6\n---\nSneak.\n";
  const files = [
    file("places/claude.md", place),
    file("characters/hero.md", hero),
    file("npcs/gemini.md", lord),
    file("rules/gemini.md", rule),
  ];

  it("loads them: references to them resolve and nothing is an error", () => {
    const r = checkCampaign({ configText: config, files, ...noLogs });
    expect(r.errors).toEqual([]);
    expect(r.counts.entities).toBe(3);
  });

  it("warns once per file with the fix, naming no hidden text", () => {
    const secret =
      '---\nbardo: npc\nid: agents\nname: "Quillon Marsh"\nshown_as: "a hooded pilgrim"\nsecret:\n  carries: "the cellar key"\n---\nA pilgrim.\n';
    const r = checkCampaign({
      configText: config,
      files: [...files, file("npcs/agents.md", secret)],
      ...noLogs,
    });
    const agent = r.warnings.filter((w) => w.code === "AGENT_FILE_NAME");
    expect(agent.map((w) => w.path).sort()).toEqual([
      "npcs/agents.md",
      "npcs/gemini.md",
      "places/claude.md",
      "rules/gemini.md",
    ]);
    for (const w of agent) expect(w.message).toMatch(/[Rr]ename/);
    const said = JSON.stringify(r);
    for (const hidden of ["Quillon", "Marsh", "cellar key", "hooded pilgrim"])
      expect(said).not.toContain(hidden);
  });

  it("is no hand edit and no deletion when an event wrote the file", () => {
    const event = (path: string, text: string) =>
      JSON.stringify({
        v: 1,
        seq: 1,
        id: "ev-1",
        ts: "",
        minute: 0,
        command: "add",
        summary: "",
        data: {},
        files: [{ path, before: null, after: sha256Hex(text) }],
        rolls: [],
        undoes: null,
        undoable: true,
      });
    const r = checkCampaign({
      configText: config,
      files: [file("rules/gemini.md", rule)],
      events: parseLog(
        event("rules/gemini.md", rule),
        (l) => JSON.parse(l) as EventLine,
      ),
      dice: noLogs.dice,
    });
    expect(r.handEdits).toEqual([]);
    expect(r.warnings.map((w) => w.code)).not.toContain("HAND_EDIT");
  });
});

describe("derived ids, for any spelling of the reserved words", () => {
  const word = fc.constantFrom(...AGENT_FILE_STEMS);
  const cased = word.chain((w) =>
    fc
      .array(fc.boolean(), { minLength: w.length, maxLength: w.length })
      .map((flags) =>
        [...w].map((c, i) => (flags[i] ? c.toUpperCase() : c)).join(""),
      ),
  );
  const article = fc.constantFrom(
    "",
    "a ",
    "an ",
    "the ",
    "The ",
    "A ",
    "THE ",
  );
  const pad = fc.constantFrom("", " ", "  ", "-", "_", ".", "!", "'", "“");
  const names = fc
    .tuple(article, pad, cased, pad, fc.constantFrom("", "s", " 2", "-x", "."))
    .map(([a, p, w, q, tail]) => `${a}${p}${w}${q}${tail}`.trim());

  const reservedStem = (id: string) =>
    AGENT_FILE_STEMS.some((s) => s === id.toLowerCase());
  const kinds = fc.constantFrom("character", "npc", "place", "thing");

  it("neutralId yields a valid new id that is not a reserved stem", () => {
    fc.assert(
      fc.property(names, kinds, (name, kind) => {
        const id = neutralId(name, kind, world());
        return isNewId(id) && !reservedStem(id);
      }),
      { numRuns: 500 },
    );
  });

  it("add never refuses such a name, stores a new id and keeps the name as typed", () => {
    fc.assert(
      fc.property(names, fc.boolean(), kinds, (name, hidden, kind) => {
        const input: AddInput = hidden
          ? { kind, name: "Vexa Roth", shownAs: name }
          : { kind, name };
        const p = add(input);
        if (isRefusal(p)) return p.code === "BAD_ID" && slugify(name) === null;
        const w = p.changes[0];
        if (w === undefined) return false;
        const { header } = parseEntityFile(written(w));
        return (
          header !== null &&
          isNewId(header.id) &&
          !reservedStem(header.id) &&
          isWritablePath(w.path) &&
          (hidden ? header.shownAs === name : header.name === name)
        );
      }),
      { numRuns: 500 },
    );
  });
});
