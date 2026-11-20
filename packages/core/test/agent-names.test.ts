// An entity's file is named after its id, and a coding agent loads CLAUDE.md, AGENTS.md and
// GEMINI.md as instructions (case-insensitively on macOS and Windows). So those words are never an
// id, and an id Bardo derives from a name steers around them. The character keeps its name.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import {
  AGENT_FILE_STEMS,
  isAgentFileName,
  isValidId,
  slugify,
} from "../src/campaign/path.ts";
import { type AddInput, decideAdd, neutralId } from "../src/commands/add.ts";
import { checkCampaign } from "../src/commands/check.ts";
import { isWritablePath } from "../src/commands/undo.ts";
import { EntityFileError, parseEntityFile } from "../src/entity/entityFile.ts";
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
  it("are one list, compared without regard to case", () => {
    expect([...AGENT_FILE_STEMS]).toEqual(["claude", "agents", "gemini"]);
    for (const n of [
      "claude",
      "CLAUDE.md",
      "Agents.md",
      "gemini.MD",
      "GeMiNi.md",
      "claude.local.md",
    ])
      expect(isAgentFileName(n), n).toBe(true);
    for (const n of [
      "claudia.md",
      "claude-2.md",
      "agent.md",
      "the-agents.md",
      "geminid.md",
      "xclaude.md",
    ])
      expect(isAgentFileName(n), n).toBe(false);
  });

  it("are not ids, and near misses are", () => {
    for (const id of AGENT_FILE_STEMS) expect(isValidId(id), id).toBe(false);
    for (const id of ["claude-2", "claudia", "agent", "the-agents", "gemini2"])
      expect(isValidId(id), id).toBe(true);
  });

  it("are refused as an id in an entity file, with the reason", () => {
    for (const id of AGENT_FILE_STEMS) {
      let error: unknown;
      try {
        parseEntityFile(`---\nbardo: npc\nid: ${id}\nname: "X"\n---\n`);
      } catch (e) {
        error = e;
      }
      expect(error, id).toBeInstanceOf(EntityFileError);
      const e = error as EntityFileError;
      expect(e.code).toBe("BAD_ID");
      expect(e.message).toMatch(/agent instruction file name/);
      expect(e.message).toMatch(/claude, agents or gemini/);
    }
  });

  it("are named in the BAD_ID error text", () => {
    expect(ERROR_CODES.BAD_ID[1]).toMatch(
      /reserved device name or an agent instruction file name such as claude, agents or gemini/,
    );
  });
});

describe("an id Bardo derives from a name", () => {
  it("steers around the reserved stems and never errors", () => {
    expect(slugify("Claude")).toBe("claude-2");
    expect(slugify("GEMINI")).toBe("gemini-2");
    expect(slugify("Sister Ide")).toBe("sister-ide");
    expect(slugify("Con")).toBe("con-x");
  });

  it("numbers a neutral id with the existing collision scheme", () => {
    const w = world();
    expect(neutralId("The Agents", "npc", w)).toBe("agents-2");
    expect(neutralId("a Claude", "npc", w)).toBe("claude-2");
    expect(neutralId("a hooded pilgrim", "npc", w)).toBe("hooded-pilgrim");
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
  it("claude, agents or gemini is refused with the reason", () => {
    for (const id of AGENT_FILE_STEMS) {
      const r = add({ kind: "npc", name: "Claude", id }) as Refusal;
      expect(isRefusal(r), id).toBe(true);
      expect(r.code).toBe("BAD_ID");
      expect(`${r.message} ${r.hint ?? ""}`).toMatch(
        /agent instruction file name such as claude, agents or gemini/,
      );
    }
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
      "characters/gemini.md",
      "places/GEMINI.md",
      "things/Gemini.md",
      "rules/gemini.md",
      "rules/Claude.md",
      "knowledge/agents.md",
      "sessions/claude.md",
      "rules/world/gemini.md",
      "rules/world/AGENTS.md",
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
});

describe("a campaign that already holds such a file", () => {
  const config = JSON.stringify({
    bardo: 1,
    name: "T",
    party: [],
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
  const secretText =
    '---\nbardo: npc\nid: claude\nname: "Quillon Marsh"\nshown_as: "a hooded pilgrim"\nsecret:\n  carries: "the cellar key"\n---\nQuillon Marsh holds the cellar key.\n';

  it("is reported as a warning with a fix, not an error and not a crash", () => {
    const r = checkCampaign({
      configText: config,
      files: [
        file("npcs/claude.md", secretText),
        file("npcs/Agents.md", secretText),
        file("rules/gemini.md", "x"),
      ],
      ...noLogs,
    });
    expect(r.errors).toEqual([]);
    expect(r.warnings.map((w) => w.code)).toEqual([
      "AGENT_FILE_NAME",
      "AGENT_FILE_NAME",
      "AGENT_FILE_NAME",
    ]);
    expect(r.warnings.map((w) => w.path)).toEqual([
      "npcs/claude.md",
      "npcs/Agents.md",
      "rules/gemini.md",
    ]);
    for (const w of r.warnings) expect(w.message).toMatch(/[Rr]ename/);
    expect(r.counts.entities).toBe(0);
  });

  it("shows no hidden name, no secret and no text of the file", () => {
    const r = checkCampaign({
      configText: config,
      files: [file("npcs/claude.md", secretText)],
      ...noLogs,
    });
    const said = JSON.stringify(r);
    for (const hidden of ["Quillon", "Marsh", "cellar key", "hooded pilgrim"])
      expect(said).not.toContain(hidden);
  });

  it("is not a hand edit to adopt", () => {
    const event = JSON.stringify({
      v: 1,
      seq: 1,
      id: "ev-1",
      ts: "",
      minute: 0,
      command: "roll",
      summary: "",
      data: {},
      files: [],
      rolls: [],
      undoes: null,
      undoable: true,
    });
    const r = checkCampaign({
      configText: config,
      files: [file("npcs/claude.md", secretText)],
      events: parseLog(event, (l) => JSON.parse(l) as EventLine),
      dice: noLogs.dice,
    });
    expect(r.handEdits).toEqual([]);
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

  it("slugify yields a valid id that is not a reserved stem", () => {
    fc.assert(
      fc.property(names, (name) => {
        const id = slugify(name);
        return id === null || (isValidId(id) && !reservedStem(id));
      }),
      { numRuns: 500 },
    );
  });

  it("neutralId yields a valid id that is not a reserved stem", () => {
    fc.assert(
      fc.property(
        names,
        fc.constantFrom("character", "npc", "place", "thing"),
        (name, kind) => {
          const id = neutralId(name, kind, world());
          return isValidId(id) && !reservedStem(id);
        },
      ),
      { numRuns: 500 },
    );
  });

  it("add never refuses such a name, stores a valid id and keeps the name as typed", () => {
    fc.assert(
      fc.property(
        names,
        fc.boolean(),
        fc.constantFrom("character", "npc", "place", "thing"),
        (name, hidden, kind) => {
          const input: AddInput = hidden
            ? { kind, name: "Vexa Roth", shownAs: name }
            : { kind, name };
          const p = add(input);
          if (isRefusal(p))
            return p.code === "BAD_ID" && slugify(name) === null;
          const w = p.changes[0];
          if (w === undefined) return false;
          const { header } = parseEntityFile(written(w));
          return (
            header !== null &&
            isValidId(header.id) &&
            !reservedStem(header.id) &&
            isWritablePath(w.path) &&
            (hidden
              ? header.shownAs === name.trim()
              : header.name === name.trim())
          );
        },
      ),
      { numRuns: 500 },
    );
  });
});
