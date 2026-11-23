// Pins every file's read cap, so moving the caps into the file registry changes none of them.
import { describe, expect, it } from "vitest";
import { capOf } from "../src/files.ts";

const MB = 1024 * 1024;
const CAPS: readonly (readonly [string, number, boolean])[] = [
  ["bardo.json", 4 * MB, false],
  ["characters/wren.md", 64 * 1024, true],
  ["npcs/x.md", 64 * 1024, true],
  ["places/a.md", 64 * 1024, true],
  ["things/b.md", 64 * 1024, true],
  ["knowledge/wren.md", 48 * 1024, true],
  ["rules/notice.md", 64 * 1024, true],
  ["rules/world/calendar.md", 8 * 1024, true],
  ["rules/world/pack.json", 32 * 1024, true],
  ["rules/world/geography.md", MB, true],
  ["rules/world/history.md", MB, true],
  ["rules/world/markets.md", MB, true],
  ["rules/world/other.md", 16 * MB, false],
  ["story/session-zero.md", 16 * MB, false],
  ["story/quests.md", 16 * MB, false],
  ["sessions/2026-01-01.md", 16 * MB, false],
  [".bardo/events.jsonl", 256 * MB, false],
  [".bardo/dice.jsonl", 256 * MB, false],
  [".bardo/pending.json", 256 * MB, false],
  [".bardo/undo/3.json", 256 * MB, false],
  [".bardo/state.json", 4 * MB, false],
  [".bardo/lock", 4 * MB, false],
  ["AGENTS.md", 16 * MB, false],
  ["notes.txt", 16 * MB, false],
  ["npcs/sub/x.md", 16 * MB, false],
];

describe("capOf (pinned)", () => {
  it("keeps every file's cap", () => {
    for (const [rel, bytes, parsed] of CAPS)
      expect(capOf(rel), rel).toEqual({ bytes, parsed });
  });
});
