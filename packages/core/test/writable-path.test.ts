// The gate for every file a command, a journal replay or an undo writes (review m5-store #1, #2).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { isTrackedPath } from "../src/commands/check.ts";
import { isWritablePath } from "../src/commands/undo.ts";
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
