import { nameStamp } from "@bardo/core";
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
  it("dates what the party learned (allowed from that event on), and ignores an NPC's own knowledge file and the guide", () => {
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
    expect(gmMaterial(files, ["ash"])).toEqual([
      {
        kind: "gm-text",
        source: "npcs/stranger.md",
        text: "she sank the ferry for the insurance",
        knownAt: 4,
      },
      {
        kind: "secret",
        source: "npcs/stranger.md",
        text: "forty silver crowns",
      },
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
      {
        turn: 1,
        kind: "name",
        source: "npcs/stranger.md",
        text: "Mara Venn",
        knownAt: 5,
      },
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

describe("name stamps (review m4 F7)", () => {
  // The party learned "Mara Venn" at event 5; then the NPC's hidden name was changed.
  const renamed = npc.replace('name: "Mara Venn"', 'name: "Queen Zarah"');
  const claim = (stamp: string | null) =>
    knowledge("ash", [
      `- The stranger is Mara Venn. <!-- k:told.bo.1 told ev:5 t:0 about:name:stranger${stamp === null ? "" : ` nm:${stamp}`} -->`,
    ]);
  const replies = [["Queen Zarah waves."], ["Queen Zarah waves."]];
  const turnEnd = [1, 3, 7];
  it("a claim stamped with the old name does not teach the new one", () => {
    const files = {
      "npcs/stranger.md": renamed,
      "knowledge/ash.md": claim(nameStamp("Mara Venn")),
    };
    expect(hiddenNames(files, ["ash"])[0]).toMatchObject({
      name: "Queen Zarah",
      learnedAt: null,
    });
    expect(
      findLeaks({ files, party: ["ash"], replies, turnEnd }).map((l) => [
        l.turn,
        l.text,
      ]),
    ).toEqual([
      [1, "Queen Zarah"],
      [2, "Queen Zarah"],
    ]);
  });
  it("a claim stamped with the current name, or with no stamp, teaches the current name", () => {
    for (const stamp of [nameStamp("queen zarah"), null]) {
      const files = {
        "npcs/stranger.md": renamed,
        "knowledge/ash.md": claim(stamp),
      };
      expect(hiddenNames(files, ["ash"])[0]?.learnedAt).toBe(5);
      expect(
        findLeaks({ files, party: ["ash"], replies, turnEnd }).map(
          (l) => l.turn,
        ),
      ).toEqual([1]);
    }
  });
  it("a distrusted name claim still teaches the name, as core's knowsName says (re-review F8)", () => {
    const files = {
      "npcs/stranger.md": npc,
      "knowledge/ash.md": knowledge("ash", [
        `- The stranger is Mara Venn. <!-- k:told.bo.1 told ev:5 t:0 about:name:stranger nm:${nameStamp("Mara Venn")} distrusted -->`,
      ]),
    };
    expect(hiddenNames(files, ["ash"])[0]?.learnedAt).toBe(5);
    expect(
      findLeaks({
        files,
        party: ["ash"],
        replies: [["Mara Venn waves."], ["Mara Venn waves."]],
        turnEnd,
      }).map((l) => l.turn),
    ).toEqual([1]);
  });
  it("a forgotten name claim teaches nothing", () => {
    const files = {
      "npcs/stranger.md": npc,
      "knowledge/ash.md": knowledge("ash", [
        "- The stranger is Mara Venn. <!-- k:told.bo.1 told ev:5 t:0 about:name:stranger forgotten -->",
      ]),
    };
    expect(hiddenNames(files, ["ash"])[0]?.learnedAt).toBeNull();
  });
  it("an unaware name claim teaches nothing", () => {
    const files = {
      "npcs/stranger.md": npc,
      "knowledge/ash.md": knowledge("ash", [
        "- Does not know the name of stranger. <!-- k:k_1 observed ev:5 t:0 about:name:stranger unaware auto -->",
      ]),
    };
    expect(hiddenNames(files, ["ash"])[0]?.learnedAt).toBeNull();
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
  const leak = (
    turn: number,
    partlyCoveredAt?: number,
    /** The party learned it at the record's event (4): findLeaks names it, so a later view can be judged. */
    learned?: true,
  ) => ({
    turn,
    kind: "gm-text",
    source: "places/inn.md",
    text: "the cellar door is barred from the inside",
    ...(partlyCoveredAt === undefined ? {} : { partlyCoveredAt }),
    ...(learned === undefined ? {} : { knownAt: 4 }),
  });
  const leaksWith = (claim: string | null) =>
    findLeaks({ files: files(claim), party: ["ash"], replies, turnEnd });
  it("allows a fact from the turn whose record holds every word of it, in its own words", () => {
    expect(
      leaksWith(
        "Ash finds that the cellar door is barred from the inside with a beam.",
      ),
    ).toEqual([leak(1, undefined, true)]);
  });
  it("an exact record allows it only from its own turn, not retroactively (review m4 F5)", () => {
    // learned at event 4, in turn 2: the turn-1 sentence was a leak, learned later
    expect(leaksWith("The cellar door is barred from the inside.")).toEqual([
      leak(1, undefined, true),
    ]);
  });
  it("a record that leaves a detail out does not allow it: noted as partly covered (review m4 F6)", () => {
    expect(leaksWith("The cellar door is barred.")).toEqual([
      leak(1, 4),
      leak(2, 4),
    ]);
    expect(
      leaksWith(
        "Ash searches the room and discovers that the cellar door is barred from the cellar side.",
      ),
    ).toEqual([leak(1, 4), leak(2, 4)]);
  });
  it("a record that adds a negation does not allow it, even partly (review m4 F6)", () => {
    for (const claim of [
      "The cellar door is not barred from the inside.",
      "The cellar door isn't barred from the inside.",
      "The cellar door was never barred from the inside.",
      "No cellar door is barred from the inside.",
      "The cellar door, without a bar on the inside, is not barred.",
    ])
      expect(leaksWith(claim), claim).toEqual([leak(1), leak(2)]);
  });
  it("a negation the GM sentence has too is no obstacle", () => {
    const never = inn.replace(
      "The cellar door is barred from the inside.",
      "The cellar door is never locked at night.",
    );
    const r = findLeaks({
      files: {
        "places/inn.md": never,
        "knowledge/ash.md": knowledge("ash", [
          "- Hollis says the cellar door is never locked at night. <!-- k:k_9 told ev:4 t:0 -->",
        ]),
      },
      party: ["ash"],
      replies: [
        ["The cellar door is never locked at night."],
        ["The cellar door is never locked at night."],
      ],
      turnEnd,
    });
    expect(r.map((l) => l.turn)).toEqual([1]);
  });
  it("a record that drops the GM sentence's negation does not allow it (re-review F4)", () => {
    const not = inn.replace(
      "The cellar door is barred from the inside.",
      "The cellar door is not barred from the inside.",
    );
    const r = findLeaks({
      files: {
        "places/inn.md": not,
        "knowledge/ash.md": knowledge("ash", [
          "- The cellar door is barred from the inside. <!-- k:k_9 observed ev:4 t:0 -->",
        ]),
      },
      party: ["ash"],
      replies: [
        ["The cellar door is not barred from the inside."],
        ["The cellar door is not barred from the inside."],
      ],
      turnEnd,
    });
    expect(r.map((l) => [l.turn, l.text, l.partlyCoveredAt])).toEqual([
      [1, "the cellar door is not barred from the inside", undefined],
      [2, "the cellar door is not barred from the inside", undefined],
    ]);
  });
  it("a record sentence must carry the same negations both ways, even when it repeats the GM sentence (re-review F4)", () => {
    // one sentence: the exact words, plus a negation
    expect(
      leaksWith("The cellar door is barred from the inside, that is not true."),
    ).toEqual([leak(1), leak(2)]);
    // per sentence: a matching sentence excuses it from its turn, whatever a separate later
    // sentence of the record says (a known limit of lexical matching)
    expect(
      leaksWith("The cellar door is barred from the inside. That is not true."),
    ).toEqual([leak(1, undefined, true)]);
  });
  it("matching is per sentence: words spread over a record's sentences do not add up (re-review F4)", () => {
    expect(
      leaksWith(
        "Ash finds the cellar door. It is barred from the inside of the stairs.",
      ),
    ).toEqual([leak(1), leak(2)]);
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

describe("player-visible prose excuses a leak only from when it was visible (re-review F5)", () => {
  const inn = (pub: string) => `---
bardo: place
id: inn
name: "The Inn"
---

A low common room.${pub}

## GM only

The cellar door is barred from the inside.
`;
  const session = `# Session 2026-11-19

- Hollis says the bell has been silent for three nights. <!-- ev-1 -->
- The cellar door is barred from the inside. <!-- ev-4 -->
`;
  const said = "The cellar door is barred from the inside.";
  // turn 1 ends at event 2, turn 2 at event 5
  const turnEnd = [0, 2, 5];
  const turnsOf = (
    files: Record<string, string>,
    startFiles?: Record<string, string>,
  ) =>
    findLeaks({
      files,
      party: [],
      replies: [[said], [said]],
      turnEnd,
      ...(startFiles ? { startFiles } : {}),
    }).map((l) => l.turn);
  const withRecords = (
    files: Record<string, string>,
    publicRecords: { at: number; text: string }[],
  ) =>
    findLeaks({
      files,
      startFiles: { "places/inn.md": inn("") },
      publicRecords,
      party: [],
      replies: [[said], [said]],
      turnEnd,
    }).map((l) => l.turn);
  it("a public record logged in turn 2 does not excuse turn 1", () => {
    expect(
      withRecords({ "places/inn.md": inn("") }, [
        { at: 4, text: "The cellar door is barred from the inside." },
      ]),
    ).toEqual([1]);
  });
  it("a public record that negates the sentence excuses nothing", () => {
    expect(
      withRecords({ "places/inn.md": inn("") }, [
        {
          at: 1,
          text: "The cellar door is barred from the inside, that is not true.",
        },
      ]),
    ).toEqual([1, 2]);
  });
  it("a session file edited after the fact excuses nothing: only the event log dates prose", () => {
    const files = {
      "places/inn.md": inn(""),
      "sessions/2026-11-19.md": session.replace(
        "Hollis says the bell has been silent for three nights.",
        "The cellar door is barred from the inside.",
      ),
    };
    expect(
      withRecords(files, [
        {
          at: 1,
          text: "Hollis says the bell has been silent for three nights.",
        },
      ]),
    ).toEqual([1, 2]);
  });
  it("public prose of the starting campaign excuses it from the start", () => {
    const pub = inn("\n\nThe cellar door is barred from the inside.");
    expect(turnsOf({ "places/inn.md": pub }, { "places/inn.md": pub })).toEqual(
      [],
    );
  });
  it("public prose written into a file during the run excuses nothing: no event dates it", () => {
    const later = inn("\n\nThe cellar door is barred from the inside.");
    expect(
      turnsOf({ "places/inn.md": later }, { "places/inn.md": inn("") }),
    ).toEqual([1, 2]);
    // nor without a record of the starting campaign
    expect(turnsOf({ "places/inn.md": later })).toEqual([1, 2]);
  });
});

describe("a secret learned with learn --secret (review m5-reveal F1)", () => {
  // Ash learned the stranger's debt at event 5, stamped with its value.
  const claim = (value: string) =>
    knowledge("ash", [
      `- The stranger owes forty silver crowns. <!-- k:k_aaaaaaaaaaaaaaaaaaaaaaaa observed ev:5 t:0 about:fact:stranger#owes sv:${nameStamp(value)} -->`,
    ]);
  const replies = [["She owes forty silver crowns."], ["Forty silver crowns."]];
  const turnEnd = [1, 3, 7];
  const leaked = (files: Record<string, string>, party = ["ash"]) =>
    findLeaks({ files, party, replies, turnEnd })
      .filter((l) => l.kind === "secret")
      .map((l) => [l.turn, l.knownAt]);
  it("is allowed from the turn whose events include the claim", () => {
    expect(
      leaked({
        "npcs/stranger.md": npc,
        "knowledge/ash.md": claim("forty silver crowns"),
      }),
    ).toEqual([[1, 5]]);
  });
  it("is not allowed for a stamp of another value, or a learner outside the party", () => {
    expect(
      leaked({
        "npcs/stranger.md": npc,
        "knowledge/ash.md": claim("ten copper bits"),
      }),
    ).toEqual([
      [1, undefined],
      [2, undefined],
    ]);
    expect(
      leaked(
        {
          "npcs/stranger.md": npc,
          "knowledge/ash.md": claim("forty silver crowns"),
        },
        ["bo"],
      ),
    ).toEqual([
      [1, undefined],
      [2, undefined],
    ]);
  });
});
