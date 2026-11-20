// The gate for every file a command, a journal replay or an undo writes (review m5-store #1, #2).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { isAgentFileName } from "../src/campaign/path.ts";
import { isTrackedPath } from "../src/commands/check.ts";
import { isWritablePath } from "../src/commands/undo.ts";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import { knowledgePath } from "../src/knowledge/knowledge.ts";
import { PACK_PATH } from "../src/world/pack.ts";

describe("isWritablePath", () => {
  it("accepts the files Bardo manages", () => {
    for (const p of [
      "bardo.json",
      "characters/wren.md",
      "npcs/hollis.md",
      "places/square.md",
      "things/brass-key.md",
      "knowledge/wren.md",
      "sessions/2026-11-20.md",
      "rules/notice.md",
      "rules/world/calendar.md",
      "rules/world/geography.md",
      PACK_PATH,
    ])
      expect(isWritablePath(p), p).toBe(true);
  });

  it("refuses agent and editor configuration, the guides and anything else", () => {
    for (const p of [
      ".claude/settings.json",
      ".mcp.json",
      "CLAUDE.md",
      "AGENTS.md",
      "README.md",
      ".vscode/tasks.json",
      "notes.txt",
      "npcs/x.json",
      "npcs/sub/x.md",
      "rules/world/x.json",
      "skills/x/SKILL.md",
    ])
      expect(isWritablePath(p), p).toBe(false);
  });

  it("refuses any name in a tracked folder that Bardo never writes (re-review P1-1)", () => {
    for (const p of [
      "sessions/CLAUDE.md",
      "sessions/AGENTS.md",
      "sessions/claude.md",
      "sessions/notes.md",
      "sessions/2026-1-1.md",
      "rules/world/CLAUDE.md",
      "rules/world/notes.md",
      "rules/CLAUDE.md",
      "rules/AGENTS.md",
      "knowledge/CLAUDE.md",
      "npcs/CLAUDE.md",
      "npcs/con.md",
      "npcs/a.b.md",
      "knowledge/x..y.md",
    ])
      expect(isWritablePath(p), p).toBe(false);
  });

  it("refuses .bardo/ under any case or Unicode form, which a case-insensitive file system aliases", () => {
    for (const p of [
      ".bardo/state.json",
      ".BARDO/state.json",
      ".Bardo/events.jsonl",
      ".bArDo/lock",
      ".BARDO/undo/1.json",
      "NPCS/hollis.md",
      "Npcs/hollis.md",
      "BARDO.JSON",
      "Bardo.json",
      "RULES/world/pack.json",
    ])
      expect(isWritablePath(p), p).toBe(false);
  });

  it("every id the entity parser accepts names files the gate accepts (review m5-store #9)", () => {
    const idChars = fc.constantFrom(
      ..."abcdefghijklmnopqrstuvwxyz0123456789_-.".split(""),
    );
    const ids = fc.oneof(
      fc.string({ unit: idChars, minLength: 1, maxLength: 90 }),
      fc.constantFrom(
        "con",
        "nul",
        "aux",
        "prn",
        "com1",
        "lpt9",
        "com1.x",
        "a.",
        "x..y",
        "claude",
        "agents",
        "qwen",
      ),
    );
    fc.assert(
      fc.property(ids, (id) => {
        let accepted: boolean;
        try {
          accepted =
            parseEntityFile(`---\nbardo: npc\nid: ${id}\nname: "X"\n---\n`)
              .header?.id === id;
        } catch {
          accepted = false;
        }
        if (!accepted) return true;
        if (isAgentFileName(id)) return !isWritablePath(`npcs/${id}.md`);
        return (
          isWritablePath(knowledgePath(id)) && isWritablePath(`npcs/${id}.md`)
        );
      }),
      { numRuns: 500 },
    );
  });

  it("accepts only paths whose folder is spelled exactly as Bardo spells it", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 40 }), (p) => {
        if (!isWritablePath(p)) return true;
        const top = p.split("/")[0] ?? "";
        return (
          (p === "bardo.json" || isTrackedPath(p) || p === PACK_PATH) &&
          top === top.toLowerCase() &&
          !top.startsWith(".")
        );
      }),
    );
  });
});
