// The M10 review's findings, each pinned: a party character's own telling shows to the party; a
// clue's GM-only link leaves no trace in a player view; the recap leak check catches the GM's
// words and lets ordinary prose through; a party search covers only what the party knows; and the
// words Bardo reserves are the ones player views print.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  bardoIn,
  cleanup,
  copyExample,
  copyShippedExample,
  tempDir,
} from "./helpers.ts";
import { SLOW } from "./slow.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
const example = () => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  return dir;
};
const ok = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args, "--json");
  expect(r.json?.ok, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(true);
  return r.json as unknown as {
    revision: number;
    data: Record<string, unknown>;
    warnings: { code: string; message: string }[];
  };
};
const text = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  return r.stdout + r.stderr;
};
const refused = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args, "--json");
  expect(r.json?.ok, `${args.join(" ")}: ${r.stdout}`).toBe(false);
  return r.json?.error as { code: string; message: string; hint?: string };
};

describe("P2-1: a party character's own telling", () => {
  it("shows in party history, in the teller's own history and in the session draft", async () => {
    const dir = example();
    await ok(dir, "move", "tamsin", "--to", "square");
    await ok(dir, "learn", "wren", "Hollis hides a debt ledger");
    await ok(dir, "session", "start");
    const r = await ok(dir, "tell", "wren", "hollis", "--about", "hollis");
    expect(r.data.partyHeard).toBe(true);
    expect(r.data.toldText).toEqual(["Hollis hides a debt ledger"]);
    for (const view of [
      ["history", "-n", "3"],
      ["history", "-n", "3", "--as", "wren"],
      ["session", "draft"],
    ])
      expect(await text(dir, ...view), view.join(" ")).toContain(
        "Wren told Hollis: Hollis hides a debt ledger",
      );
    // Tamsin was away: her own view does not hear it
    expect(
      await text(dir, "history", "-n", "3", "--as", "tamsin"),
    ).not.toContain("debt ledger");
  });
});

describe("P2-2: a clue's GM-only link", () => {
  it("leaves no trace in player views: a clue with a --gm link reads, once found, as one with no link", async () => {
    const views = async (gm: boolean) => {
      const dir = example();
      const add = await ok(
        dir,
        "clue",
        "add",
        "Flour on the cellar door",
        ...(gm ? ["--points-to", "q0", "--gm"] : []),
      );
      const id = String(add.data.clueId);
      const found = await bardoIn(
        dir,
        "clue",
        "found",
        id,
        "--by",
        "wren",
        "--json",
      );
      const out = [found.stdout.replace(/"(revision|seq)":\d+/g, "")];
      for (const v of [
        ["clue"],
        ["clue", "--as", "wren"],
        ["quest", "show", "q0"],
        ["search", "flour"],
      ])
        for (const j of [[], ["--json"]])
          out.push(
            (await text(dir, ...v, ...j)).replace(/"revision":\d+/g, ""),
          );
      return out;
    };
    const [plain, secret] = [await views(false), await views(true)];
    expect(secret.join("\n")).not.toMatch(/gmOnly/);
    expect(secret).toEqual(plain);
  });
});

describe("P2-5: the words Bardo reserves are the ones player views print", () => {
  it("a secret that is a word only GM views print stays hidden in party history", async () => {
    const dir = example();
    await ok(
      dir,
      "add",
      "npc",
      "Ned",
      "--at",
      "lantern-inn",
      "--text",
      "x",
      "--secret",
      "password=truth",
    );
    await ok(dir, "record", "Ned muttered: truth, the password is truth");
    const h = await text(dir, "history", "-n", "2");
    expect(h).toContain("Ned muttered: [hidden], the password is [hidden]");
    expect(await text(dir, "history", "-n", "2", "--gm")).toContain(
      "the password is truth",
    );
  });

  it("a fixed word player text prints is reserved: check says the upgrade made the secret unhideable", async () => {
    const dir = example();
    await ok(
      dir,
      "add",
      "npc",
      "Ned",
      "--at",
      "lantern-inn",
      "--text",
      "x",
      "--secret",
      "a=record",
    );
    await ok(dir, "record", "The bell is cracked");
    // history and search print the command's name as Bardo's own word, never [hidden]
    expect(await text(dir, "history", "-n", "1")).toMatch(
      /^\d+ record: The bell is cracked/m,
    );
    const s = await ok(dir, "search", "cracked");
    expect(s.data.searchHits).toContainEqual(
      expect.objectContaining({
        kind: "history",
        hitTitle: "event",
        hitMatched: "text ×1",
      }),
    );
    const c = await ok(dir, "check");
    const codes = (c.data.warnings as { code: string }[]).map((w) => w.code);
    expect(codes).toContain("SECRET_NOW_UNHIDEABLE");
    expect(JSON.stringify(c)).not.toMatch(/"record"/);
  });

  it("quest list and history print a quest's kind and status as reserved words", async () => {
    const dir = example();
    await ok(
      dir,
      "add",
      "npc",
      "Ned",
      "--at",
      "lantern-inn",
      "--text",
      "x",
      "--secret",
      "word=done",
    );
    await ok(dir, "quest", "close", "q0", "--done", "The bell rang.");
    const list = await text(dir, "quest", "list", "--all");
    expect(list).toContain("q0 [main quest, completed] The silent bell");
    expect(list).not.toContain("[hidden]");
    expect(await text(dir, "history", "-n", "1")).toContain(
      "Quest q0 completed: The bell rang.",
    );
  });

  it("player views' keys are compounds", async () => {
    const dir = example();
    await ok(
      dir,
      "learn",
      "hollis",
      "The old mill is haunted",
      "--believes",
      "old-mill:state=haunted",
    );
    const t = await ok(dir, "tell", "hollis", "wren", "--about", "old-mill");
    expect(Object.keys(t.data).sort()).toEqual(
      [
        "event",
        "overheardBy",
        "partyHeard",
        "toldBy",
        "toldClaims",
        "toldText",
        "toldTo",
      ].sort(),
    );
    const d = await ok(dir, "distrust", "wren", "hollis");
    expect(Object.keys(d.data).sort()).toEqual([
      "doubtedClaims",
      "doubtedTeller",
      "event",
      "holder",
    ]);
    await ok(dir, "session", "start");
    const draft = await ok(dir, "session", "draft");
    expect(draft.data).toHaveProperty("draftVisited");
    expect(draft.data).toHaveProperty("draftMet");
    const end = await ok(
      dir,
      "session",
      "end",
      "--recap",
      "Hollis told Wren the old mill is haunted.",
    );
    expect(end.data).toHaveProperty("sessionRecap");
    const list = await ok(dir, "session");
    expect(list.data.sessionList).toEqual([
      expect.objectContaining({
        sessionNo: 1,
        sessionRunning: false,
        sessionRecap: "Hollis told Wren the old mill is haunted.",
      }),
    ]);
    const clue = await ok(dir, "clue", "add", "Flour on the step");
    const found = await ok(
      dir,
      "clue",
      "found",
      String(clue.data.clueId),
      "--by",
      "wren",
    );
    expect(found.data.clueFinder).toBe("wren");
  });
});

describe("P2-4: a party search covers only what the party knows", () => {
  it("never finds an entity the party has not met, until it meets it", async () => {
    const dir = example();
    await ok(
      dir,
      "add",
      "place",
      "Sunken Crypt",
      "--text",
      "A flooded crypt beneath the chapel where the cult meets.",
    );
    await ok(
      dir,
      "add",
      "npc",
      "Lord Vesper",
      "--at",
      "sunken-crypt",
      "--text",
      "The cult's high priest, who stole the bell.",
    );
    for (const v of [[], ["--for", "wren"]]) {
      const s = await ok(dir, "search", "cult", ...v);
      expect(s.data.searchHits, v.join(" ")).toEqual([]);
    }
    expect(
      (await ok(dir, "search", "cult", "--gm")).data.searchHits,
    ).toHaveLength(2);
    // the party's own place, its exits and the people there are known
    const inn = await ok(dir, "search", "lanterns", "--kind", "entity");
    expect(inn.data.searchHits).toEqual([
      expect.objectContaining({ id: "lantern-inn" }),
    ]);
    // an exit no viewer has been to is known by its name alone, as scene shows it (review
    // m10-fixes P3-3)
    const square = await ok(dir, "search", "square", "--kind", "entity");
    expect(square.data.searchHits).toEqual([
      expect.objectContaining({ id: "square" }),
    ]);
    expect(
      (await ok(dir, "search", "muddy", "--kind", "entity")).data.searchHits,
    ).toEqual([]);
    // the old mill is two steps away: unmet until the party goes there
    expect(
      (await ok(dir, "search", "crooked", "--kind", "entity")).data.searchHits,
    ).toEqual([]);
    await ok(dir, "travel", "wren", "tamsin", "--to", "old-mill");
    await ok(dir, "travel", "wren", "tamsin", "--to", "lantern-inn");
    expect(
      (await ok(dir, "search", "crooked", "--kind", "entity")).data.searchHits,
    ).toHaveLength(1);
    // a claim about him makes him known, by his name alone until the party meets him, as scene
    // shows him (review m10-fixes-2 P3-5)
    await ok(
      dir,
      "learn",
      "wren",
      "Lord Vesper leads the cult",
      "--name",
      "lord-vesper",
    );
    const known = await ok(dir, "search", "vesper", "--kind", "entity");
    expect(known.data.searchHits).toEqual([
      expect.objectContaining({ id: "lord-vesper" }),
    ]);
    expect(
      (await ok(dir, "search", "priest", "--kind", "entity")).data.searchHits,
    ).toEqual([]);
  });
});

describe("P2-3: the recap leak check", () => {
  it("lets realistic recaps through on the shipped example, whatever its GM notes say", async () => {
    const dir = copyShippedExample();
    made.push(join(dir, ".."));
    // the name of a place the party has not met counts (review m10-fixes P2-1): a recap of the
    // trip to the old mill passes once the party has made it
    await ok(dir, "session", "start", "--title", "At the Lantern Inn");
    expect(
      (
        await refused(
          dir,
          "session",
          "end",
          "--recap",
          "They walked to the old mill and climbed the ladder to the loft.",
        )
      ).message,
    ).toContain("“the old mill”");
    await ok(dir, "travel", "wren", "tamsin", "--to", "old-mill");
    await ok(dir, "session", "end", "--recap", "They set out.");
    for (const recap of [
      "Someone had told them the bell went quiet a week ago.",
      "The party crossed the ford at first light.",
      "They walked to the old mill and climbed the ladder to the loft.",
      "Tamsin wrapped her hands against the cold and hummed by the fire.",
      "Wren swore to find the thief who silenced the bell.",
      "Tamsin noticed the cellar door was barred.",
    ]) {
      await ok(dir, "session", "start", "--title", "At the Lantern Inn");
      await ok(dir, "session", "end", "--recap", recap);
    }
  });

  it("refuses the GM's words, naming them, in a recap and in a title", async () => {
    const dir = example();
    await ok(
      dir,
      "add",
      "npc",
      "Vask",
      "--at",
      "lantern-inn",
      "--fact",
      "loyalty=loyal",
      "--text",
      "A guard",
    );
    await ok(dir, "set", "vask", "loyalty=treacherous", "--gm");
    await ok(dir, "session", "start");
    await ok(
      dir,
      "session",
      "end",
      "--recap",
      "Wren and Tamsin drank at the inn.",
      "--gm-recap",
      "Vask plans to poison the well with nightshade.",
    );
    await ok(dir, "session", "start");
    // a GM word alone no longer counts, whatever its length (review m10-fixes P2-1): a run
    // copied from the GM recap does
    expect(
      await bardoIn(
        dir,
        "session",
        "end",
        "--recap",
        "The well smelled of nightshade.",
        "--json",
      ).then((r) => r.json?.ok),
    ).toBe(true);
    await ok(dir, "session", "start");
    for (const [recap, word] of [
      ["They heard Vask plans to poison the well.", "“plans to poison the”"],
      ["Vask turned out to be treacherous.", "“treacherous”"],
      [
        "Sister Ide watched them.",
        "a secret or a name the party has not learned",
      ],
    ] as const) {
      const e = await refused(dir, "session", "end", "--recap", recap);
      expect(e.code).toBe("RECAP_LEAK");
      expect(e.message).toContain(word);
      expect(e.message).toContain("never show it to the player");
    }
    await ok(
      dir,
      "session",
      "end",
      "--recap",
      "Vask stood guard, loyal as ever.",
    );
    const t = await refused(
      dir,
      "session",
      "start",
      "--title",
      "Poison the well with nightshade",
    );
    expect(t.code).toBe("RECAP_LEAK");
    // the recap kept above made "nightshade" a word the party has seen
    expect(t.message).toContain("“poison the well with”");
  });

  it("the guide calls it a safety net and the refusal the GM's", () => {
    const guide = readFileSync(join(example(), "AGENTS.md"), "utf8");
    expect(guide).toContain("a safety net, not a guarantee");
    expect(guide).toMatch(/RECAP_LEAK[^\n]*never show[^\n]*player/);
  });
});

describe("the OpenCode run: a lie Bardo can see", () => {
  it("the guide's example, end to end, lists the misconception for the GM alone", async () => {
    const dir = example();
    // the example is in bardo guide people
    const guide = (await bardoIn(dir, "guide", "people")).stdout;
    const steps = [
      ["set", "old-mill", "occupied=yes", "--gm"],
      [
        "learn",
        "hollis",
        "The old mill has stood empty for years.",
        "--believes",
        "old-mill:occupied=no",
      ],
      ["tell", "hollis", "wren", "--about", "old-mill"],
    ];
    for (const s of steps) {
      expect(guide).toContain(
        `bardo ${s.map((a) => (a.includes(" ") ? `"${a}"` : a)).join(" ")}`,
      );
      const r = await ok(dir, ...s);
      // learn --believes always carries the same tip (review m10-fixes P2-2)
      expect(
        r.warnings.map((w) => w.code),
        s.join(" "),
      ).toEqual(s[0] === "learn" ? ["BELIEF_TIP"] : []);
    }
    const gm = await ok(dir, "scene", "--gm", "--as", "wren");
    expect(gm.data.misconceptions).toEqual([
      expect.objectContaining({ fact: "old-mill#occupied", truth: "yes" }),
    ]);
    const party = await text(dir, "scene", "--as", "wren");
    expect(party).toContain("The old mill has stood empty for years.");
    expect(party).not.toMatch(/misconception|truth/i);
  });

  it("warns when a telling or a belief gives Bardo nothing to hold against the truth", async () => {
    const dir = example();
    // the OpenCode run: a belief about a fact the old mill does not have
    const l = await ok(
      dir,
      "learn",
      "hollis",
      "The old mill has stood empty for years.",
      "--believes",
      "old-mill:state=empty",
    );
    // learn's own reply gives the same tip whatever the truth holds (review m10-fixes P2-2);
    // check --gm names the belief that has no truth
    expect(l.warnings.map((w) => w.code)).toEqual(["BELIEF_TIP"]);
    expect(l.warnings[0]?.message).toContain(
      "bardo set old-mill state=<the truth> --gm",
    );
    expect(
      JSON.stringify((await ok(dir, "check", "--gm")).data.warnings),
    ).toContain("old-mill has no fact “state”");
    // a plain sentence told: the GM is shown how to make it a lie Bardo can see
    await ok(dir, "learn", "hollis", "Hollis sleeps above the bar");
    const t = await ok(dir, "tell", "hollis", "wren", "--about", "hollis");
    expect(t.warnings.map((w) => w.code)).toEqual(["PLAIN_TELLING"]);
    expect(t.warnings[0]?.message).toContain(
      "--believes hollis:<key>=<the false value>",
    );
  });
});

describe("the review's P3s", () => {
  it("P3-2: search reads play sessions: the recap for the party, the GM recap for the GM alone", async () => {
    const dir = example();
    await ok(dir, "session", "start", "--title", "Lanterns at dusk");
    await ok(
      dir,
      "session",
      "end",
      "--recap",
      "Wren and Tamsin drank with Hollis.",
      "--gm-recap",
      "Vask plans to poison the well with nightshade.",
    );
    const gm = await ok(dir, "search", "nightshade", "--gm");
    expect(gm.data.searchHits).toContainEqual(
      expect.objectContaining({ kind: "session", id: "s1" }),
    );
    expect((await ok(dir, "search", "nightshade")).data.searchHits).toEqual([]);
    const party = await ok(dir, "search", "drank", "--kind", "session");
    expect(party.data.searchHits).toEqual([
      expect.objectContaining({
        kind: "session",
        id: "s1",
        hitTitle: "Session 1: Lanterns at dusk",
      }),
    ]);
  });

  it("P3-3: tell --about a quest voices claims naming its title; a shown_as matches without its article", async () => {
    const dir = example();
    await ok(dir, "learn", "hollis", "The silent bell was cracked by frost.");
    const q = await ok(dir, "tell", "hollis", "wren", "--about", "q0");
    expect(q.data.toldText).toEqual(["The silent bell was cracked by frost."]);
    await ok(dir, "learn", "hollis", "The hooded pilgrim paid in old silver.");
    const p = await ok(
      dir,
      "tell",
      "hollis",
      "tamsin",
      "--about",
      "hooded-pilgrim",
    );
    expect(p.data.toldText).toEqual(["The hooded pilgrim paid in old silver."]);
  });

  it("P3-5: brief --for and search --for name their own flag", async () => {
    const dir = example();
    for (const c of [["brief"], ["search", "bell"]]) {
      const e = await refused(dir, ...c, "--for", "hollis");
      expect(e.message, c.join(" ")).toContain(
        "--for takes a character in the party",
      );
    }
  });

  it("P3-7: the brief in setup does not send the agent to a command setup refuses", async () => {
    const root = tempDir();
    made.push(root);
    const dir = join(root, "c");
    await ok(root, "init", dir, "--name", "New");
    const b = await text(dir, "brief");
    expect(b).toContain("Session zero is not finished");
    expect(b).not.toContain("bardo session start");
  });

  it("P3-9: a broken story file stops a player view without naming its path", async () => {
    const dir = example();
    const c = await ok(dir, "clue", "add", "Flour", "--gm");
    writeFileSync(join(dir, `story/clues/${c.data.clueId}.md`), "# broken\n");
    for (const v of [["quest", "list"], ["brief"], ["clue"]]) {
      const e = await refused(dir, ...v);
      expect(e.code).toBe("BAD_FILE");
      expect(JSON.stringify(e), v.join(" ")).not.toContain(
        String(c.data.clueId),
      );
    }
  });

  it("P3-10: the party's view of undoing a clue it never saw names no clue file", async () => {
    const dir = example();
    const c = await ok(dir, "clue", "add", "Flour on the step");
    const u = await text(dir, "undo");
    expect(u).not.toContain(String(c.data.clueId));
    expect(u).not.toContain("story/clues");
  });

  it("P3-11: the GM brief says what the people here know about the party, the place and the quests first", async () => {
    const dir = example();
    await ok(dir, "learn", "hollis", "Wren owes the miller money.");
    for (const n of [1, 2, 3, 4])
      await ok(dir, "learn", "hollis", `The rain fell for day ${n}.`);
    const b = await text(dir, "brief", "--gm", "--long");
    expect(b).toMatch(/Hollis[^\n]*Knows: Wren owes the miller money\./);
  });
});

describe("what the extended noninterference test found", () => {
  const partyCheck = async (dir: string) => {
    const c = await ok(dir, "check");
    return {
      counts: c.data.counts as Record<string, number>,
      stall: (c.data.warnings as { code: string; message: string }[])
        .filter((w) => w.code === "QUEST_STALLED")
        .map((w) => w.message),
    };
  };
  it(
    "a hidden add or secret quest moves neither the party check's counts nor its stall counts",
    async () => {
      const [a, b] = [example(), example()];
      for (const dir of [a, b])
        for (let n = 0; n < 41; n++)
          await ok(dir, "record", `The rain falls (${n}).`);
      await ok(
        b,
        "quest",
        "add",
        "Flood the crypt",
        "--kind",
        "secret",
        "--goal",
        "Hollis means to flood it.",
      );
      await ok(b, "add", "place", "Sunken Crypt", "--text", "A flooded crypt.");
      await ok(b, "learn", "hollis", "The crypt floods at night.");
      const [ca, cb] = [await partyCheck(a), await partyCheck(b)];
      expect(cb.stall).toEqual(ca.stall);
      expect(ca.stall).toHaveLength(1);
      const { events: _ea, ...restA } = ca.counts;
      const { events: _eb, ...restB } = cb.counts;
      expect(restB).toEqual(restA);
      // the GM's check counts everything
      const gm = await ok(b, "check", "--gm");
      expect((gm.data.counts as Record<string, number>).entities).toBe(10);
      expect(restA.entities).toBe(6);
    },
    30_000 * SLOW,
  );
});
