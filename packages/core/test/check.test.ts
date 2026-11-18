import { describe, expect, it } from "vitest";
import { checkCampaign, isTrackedPath } from "../src/commands/check.ts";
import { sha256Hex } from "../src/hash.ts";
import { type DiceLine, type EventLine, parseLog } from "../src/log/events.ts";

const file = (path: string, text: string) => ({
  path,
  text,
  hash: sha256Hex(text),
});
const config = JSON.stringify({
  bardo: 1,
  name: "T",
  party: ["wren"],
  dice: null,
  style: { tone: null, narration: null },
});
const wren = '---\nbardo: character\nid: wren\nname: "Wren"\nat: inn\n---\n';
const inn = '---\nbardo: place\nid: inn\nname: "Inn"\nexits:\n  - road\n---\n';
const noLogs = {
  events: parseLog<EventLine>("", () => null),
  dice: parseLog<DiceLine>("", () => null),
};
const codes = (
  r: ReturnType<typeof checkCampaign>,
  kind: "errors" | "warnings",
) => r[kind].map((i) => i.code).sort();

describe("check", () => {
  it("passes a sound campaign; before any event its files are the baseline, not hand edits", () => {
    const files = [
      file("characters/wren.md", wren),
      file("places/inn.md", inn),
    ];
    const r = checkCampaign({ configText: config, files, ...noLogs });
    expect(r.errors).toEqual([]);
    expect(codes(r, "warnings")).toEqual(["DANGLING_EXIT"]);
    expect(r.counts.entities).toBe(2);
    // once an event exists, a file no event wrote or adopted is a hand edit
    const event = JSON.stringify({
      v: 1,
      seq: 1,
      id: "ev-1",
      ts: "",
      minute: 0,
      command: "roll",
      summary: "",
      data: {},
      files: [{ path: "places/inn.md", before: null, after: sha256Hex(inn) }],
      rolls: [],
      undoes: null,
      undoable: true,
    });
    const later = checkCampaign({
      configText: config,
      files,
      events: parseLog(event, (l) => JSON.parse(l) as EventLine),
      dice: noLogs.dice,
    });
    expect(later.handEdits.map((h) => h.path)).toEqual(["characters/wren.md"]);
  });
  it("finds broken files, references, duplicates, party members and leaked secrets", () => {
    const ide =
      '---\nbardo: npc\nid: ide\nname: "Ide"\nshown_as: "a pilgrim"\nat: nowhere\nsecret:\n  carries: "the cellar key"\n---\nIde holds the cellar key.\n';
    const r = checkCampaign({
      configText: config.replace('"wren"', '"ghost"'),
      files: [
        file("characters/wren.md", wren),
        file("characters/wren-copy.md", wren),
        file("npcs/ide.md", ide),
        file(
          "places/inn.md",
          "---\nbardo: place\nid: inn\nfacts:\n  x: bad\n---\n",
        ),
        file("things/note.md", "# Just a note\n"),
        file("knowledge/wren.md", "garbage"),
      ],
      ...noLogs,
    });
    expect(codes(r, "errors")).toEqual([
      "BAD_FILE",
      "BAD_FILE",
      "BAD_PARTY",
      "DUPLICATE_ID",
      "UNKNOWN_REFERENCE",
      "UNKNOWN_REFERENCE",
    ]);
    expect(codes(r, "warnings")).toEqual(
      expect.arrayContaining([
        "NAME_IN_PROSE",
        "NOT_AN_ENTITY",
        "SECRET_IN_PROSE",
        "ID_MISMATCH",
      ]),
    );
  });
  it("flags a file changed or deleted after Bardo wrote it", () => {
    const event: EventLine = {
      v: 1,
      seq: 1,
      id: "ev-1",
      ts: "",
      minute: 0,
      command: "add",
      summary: "",
      data: {},
      files: [
        { path: "characters/wren.md", before: null, after: sha256Hex(wren) },
        { path: "places/inn.md", before: null, after: sha256Hex(inn) },
      ],
      rolls: [],
      undoes: null,
      undoable: true,
    };
    const events = parseLog(
      JSON.stringify(event),
      (l) => JSON.parse(l) as EventLine,
    );
    const r = checkCampaign({
      configText: config,
      files: [file("characters/wren.md", `${wren}edited\n`)],
      events,
      dice: noLogs.dice,
    });
    expect(r.handEdits.map((h) => [h.path, h.hash === null])).toEqual([
      ["characters/wren.md", false],
      ["places/inn.md", true],
    ]);
  });
  it("tracks game-state files only", () => {
    for (const p of [
      "bardo.json",
      "npcs/a.md",
      "knowledge/a.md",
      "sessions/2026-01-01.md",
      "rules/world/cal.md",
    ])
      expect(isTrackedPath(p)).toBe(true);
    for (const p of [
      "AGENTS.md",
      "README.md",
      ".bardo/state.json",
      "npcs/sub/a.md",
    ])
      expect(isTrackedPath(p)).toBe(false);
  });
  // Review item 6: an event's rolls and the dice log must agree.
  it("reports a roll event with no dice record, and a dice record with no event", () => {
    const ev = (seq: number, rolls: string[]): EventLine => ({
      v: 1,
      seq,
      id: `ev-${seq}`,
      ts: "",
      minute: 0,
      command: "roll",
      summary: "",
      data: {},
      files: [],
      rolls,
      undoes: null,
      undoable: true,
    });
    const roll = (id: string, seq: number): DiceLine => ({
      v: 1,
      type: "roll",
      id,
      seq,
      ts: "",
      minute: 0,
      expr: "1d6",
      who: null,
      reason: "x",
      check: null,
      terms: [],
      total: 3,
    });
    const log = <T>(items: T[]) =>
      parseLog<T>(
        items.map((i) => JSON.stringify(i)).join("\n"),
        (l) => JSON.parse(l) as T,
      );
    const r = checkCampaign({
      configText: config.replace('["wren"]', "[]"),
      files: [],
      events: log([ev(1, ["r-1"]), ev(2, ["r-2"])]),
      dice: log([roll("r-1", 1), roll("r-3", 3)]),
    });
    expect(r.errors.map((e) => [e.code, e.message.match(/r-\d/)?.[0]])).toEqual(
      [
        ["ROLL_NOT_LOGGED", "r-2"],
        ["ROLL_WITHOUT_EVENT", "r-3"],
      ],
    );
  });
});
