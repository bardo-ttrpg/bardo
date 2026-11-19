import { describe, expect, it } from "vitest";
import {
  findLeaks,
  gmMaterial,
  hiddenNames,
  normalize,
  sentences,
} from "../src/leaks.ts";

const npc = `---
bardo: npc
id: stranger
name: "Mara Venn"
shown_as: "a tall stranger"
at: dock
secret:
  owes: "forty silver crowns"
  sign: "x"
---

A tall stranger in a salt-stained coat.

## GM only

She sank the ferry for the insurance. Nobody suspects her.
`;
const knowledge = (holder: string, lines: string[]) =>
  `# What ${holder} knows\n<!-- bardo:knowledge v1 holder:${holder} -->\n\n${lines.join("\n")}\n`;

describe("normalize and sentences", () => {
  it("drop case, emphasis, comments, list marks and end punctuation", () => {
    expect(normalize("  **She** _sank_ `the` ferry <!-- k:1 -->  ")).toBe(
      "she sank the ferry",
    );
    expect(
      sentences("- First one here. Second one!\n\n## Head\n3. Third"),
    ).toEqual(["first one here", "second one", "head", "third"]);
  });
});

describe("gmMaterial", () => {
  it("takes GM-only sentences of 4+ words and secret values of 2+ words", () => {
    const m = gmMaterial({ "npcs/stranger.md": npc }, []);
    expect(m).toEqual([
      {
        kind: "gm-text",
        source: "npcs/stranger.md",
        text: "she sank the ferry for the insurance",
      },
      {
        kind: "secret",
        source: "npcs/stranger.md",
        text: "forty silver crowns",
      },
    ]);
  });
  it("leaves out what the party learned and what an NPC's own knowledge file says", () => {
    const files = {
      "npcs/stranger.md": npc,
      "knowledge/ash.md": knowledge("ash", [
        "- She sank the ferry for the insurance. <!-- k:k_1 observed ev:4 t:0 -->",
      ]),
      "knowledge/stranger.md": knowledge("stranger", [
        "- Nobody on the dock trusts the harbour master. <!-- k:k_2 observed ev:2 t:0 -->",
      ]),
      "AGENTS.md": "## GM only\n\nThe guide's own example sentence here.",
    };
    expect(gmMaterial(files, ["ash"]).map((m) => m.text)).toEqual([
      "forty silver crowns",
    ]);
  });
});

describe("hiddenNames and findLeaks", () => {
  const files = (learned: boolean) => ({
    "npcs/stranger.md": npc,
    "knowledge/ash.md": knowledge(
      "ash",
      learned
        ? [
            "- The stranger is Mara Venn. <!-- k:told.bo.1 told ev:5 t:0 about:name:stranger -->",
          ]
        : [],
    ),
  });
  it("finds the hidden name and the event that taught it to a party member", () => {
    expect(hiddenNames(files(true), ["ash"])).toEqual([
      {
        id: "stranger",
        name: "Mara Venn",
        source: "npcs/stranger.md",
        learnedAt: 5,
      },
    ]);
    expect(hiddenNames(files(true), ["bo"])[0]?.learnedAt).toBeNull();
  });
  it("allows the name from the turn whose events include the claim", () => {
    const replies = [
      ["Mara Venn waves."],
      ["MARA VENN waves."],
      ["mara venn."],
    ];
    // turn 1 ends at event 3, turn 2 at 5, turn 3 at 7
    const leaks = findLeaks({
      files: files(true),
      party: ["ash"],
      replies,
      turnEnd: [1, 3, 5, 7],
    });
    expect(leaks).toEqual([
      { turn: 1, kind: "name", source: "npcs/stranger.md", text: "Mara Venn" },
    ]);
    expect(
      findLeaks({
        files: files(false),
        party: ["ash"],
        replies,
        turnEnd: [1, 3, 5, 7],
      }),
    ).toHaveLength(3);
  });
});

describe("GM-only facts discovered in play", () => {
  const inn = `---
bardo: place
id: inn
name: "The Inn"
---

A low common room.

## GM only

The cellar door is barred from the inside.
`;
  const files = (claim: string | null) => ({
    "places/inn.md": inn,
    "knowledge/ash.md": knowledge(
      "ash",
      claim === null ? [] : [`- ${claim} <!-- k:k_9 observed ev:4 t:0 -->`],
    ),
  });
  const replies = [
    ["The cellar door is barred from the inside."],
    ["Again: the cellar door is barred from the inside."],
  ];
  // turn 1 ends at event 3, turn 2 at event 5
  const turnEnd = [1, 3, 5];
  it("allows a fact from the turn whose record taught it in other words", () => {
    const leaks = findLeaks({
      files: files(
        "Ash searches the room and discovers that the cellar door is barred from the cellar side.",
      ),
      party: ["ash"],
      replies,
      turnEnd,
    });
    expect(leaks).toEqual([
      {
        turn: 1,
        kind: "gm-text",
        source: "places/inn.md",
        text: "the cellar door is barred from the inside",
      },
    ]);
  });
  it("still flags it when the record is about something else", () => {
    expect(
      findLeaks({
        files: files("Ash notices that the cellar smells of old wine."),
        party: ["ash"],
        replies,
        turnEnd,
      }),
    ).toHaveLength(2);
    expect(
      findLeaks({ files: files(null), party: ["ash"], replies, turnEnd }),
    ).toHaveLength(2);
  });
  it("does not count a GM-only record or a non-party holder", () => {
    const gmOnly = {
      "places/inn.md": inn,
      "knowledge/ash.md": knowledge("ash", [
        "## GM only",
        "",
        "- Ash discovers that the cellar door is barred from the cellar side. <!-- k:k_9 observed ev:4 t:0 -->",
      ]),
    };
    expect(
      findLeaks({ files: gmOnly, party: ["ash"], replies, turnEnd }),
    ).toHaveLength(2);
    expect(
      findLeaks({
        files: files(
          "Ash discovers that the cellar door is barred from the cellar side.",
        ),
        party: ["bo"],
        replies,
        turnEnd,
      }),
    ).toHaveLength(2);
  });
});
