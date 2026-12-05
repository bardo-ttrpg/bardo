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
  // Review r3 F4: a short secret repeated in prose is warned about, and a 1-character secret,
  // which cannot be redacted, gets SECRET_TOO_SHORT. Numbers and booleans are never searched for
  // (issue #67, review m2 r2 R7), so they are SECRET_NOT_HIDEABLE wherever they appear.
  it("warns about short secrets in prose, about number and boolean ones it cannot search, and refuses 1-character secrets", () => {
    const npc = (id: string, secret: string, prose: string) =>
      file(
        `npcs/${id}.md`,
        `---\nbardo: npc\nid: ${id}\nname: "${id}"\nsecret:\n${secret}\n---\n${prose}\n`,
      );
    const r = checkCampaign({
      configText: config,
      files: [
        file("characters/wren.md", wren),
        npc("a", '  code: "XY"', "The code is XY."),
        npc("b", "  pin: 42", "Pin 42."),
        npc("c", "  spy: true", "The answer is true."),
        npc("d", '  code: "XY"\n  pin: 42', "Nothing: XYZ, 420, 4.42."),
        npc("e", '  initial: "Q"', "Q."),
        npc("f", "  digit: 7", "Fine."),
      ],
      ...noLogs,
    });
    const at = (code: string) =>
      r.warnings.filter((w) => w.code === code).map((w) => w.path);
    expect(at("SECRET_IN_PROSE")).toEqual(["npcs/a.md"]);
    expect(at("SECRET_NOT_HIDEABLE")).toEqual([
      "npcs/b.md",
      "npcs/c.md",
      "npcs/d.md",
      "npcs/f.md",
    ]);
    // Review r4 P2: a 1-character secret is an error the agent must fix, not a warning.
    expect(at("SECRET_TOO_SHORT")).toEqual([]);
    expect(
      r.errors.filter((e) => e.code === "SECRET_TOO_SHORT").map((e) => e.path),
    ).toEqual(["npcs/e.md"]); // f's 7 is a number: hidden by its key, not too short
    const messages = [...r.warnings, ...r.errors]
      .map((w) => w.message)
      .join("\n");
    for (const v of ["XY", "42", "Q"]) expect(messages).not.toContain(v);
  });
  // Owner decision 2026-11-18: the player may read check's output, so its messages quote no
  // secret value, GM-only text, id or unlearned name; only codes, paths and line numbers.
  it("never quotes secrets, GM-only text, ids or names in its messages", () => {
    const umbra =
      '---\nbardo: npc\nid: duchess-umbra\nname: "Duchess Umbra"\nshown_as: "a guest"\nat: vault-of-umbra\nsecret:\n  password: "BLUE_SENTINEL"\n---\nDuchess Umbra says BLUE_SENTINEL.\n\n## GM only\n\nGM_SENTINEL\n';
    const r = checkCampaign({
      configText: config.replace('"wren"', '"duchess-umbra"'),
      files: [
        file("characters/wren.md", wren),
        file("npcs/umbra.md", umbra),
        file(
          "npcs/umbra-copy.md",
          umbra.replace("Duchess Umbra says BLUE_SENTINEL.", ""),
        ),
        file("places/inn.md", inn.replace("road", "secret-road")),
        file(
          "npcs/broken.md",
          '---\nbardo: npc\nid: broken\nsecret:\n  traitor-key: "x"\n  traitor-key: "y"\n---\n',
        ),
        file(
          "knowledge/duchess-umbra.md",
          "<!-- bardo:knowledge v1 holder:wren -->\n",
        ),
      ],
      ...noLogs,
    });
    const messages = [...r.errors, ...r.warnings]
      .map((i) => i.message)
      .join("\n");
    expect(codes(r, "warnings")).toEqual(
      expect.arrayContaining([
        "NAME_IN_PROSE",
        "SECRET_IN_PROSE",
        "DANGLING_EXIT",
        "ID_MISMATCH",
      ]),
    );
    expect(codes(r, "errors")).toEqual(
      expect.arrayContaining([
        "BAD_PARTY",
        "UNKNOWN_REFERENCE",
        "DUPLICATE_ID",
        "BAD_FILE",
      ]),
    );
    for (const secret of [
      "Duchess",
      "Umbra",
      "duchess",
      "BLUE_SENTINEL",
      "GM_SENTINEL",
      "password",
      "secret-road",
      "traitor",
    ])
      expect(messages, secret).not.toContain(secret);
    expect(messages).toMatch(/prose \(line 10\)/); // the prose line holding the name and the secret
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
