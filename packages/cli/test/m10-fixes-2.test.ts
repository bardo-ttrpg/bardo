// The second M10 fix review's findings, each pinned: a GM-only consequence that fires leaves no
// trace in the party's own replies, and the GM sees it with --gm and in brief --gm.
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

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
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r.stdout + r.stderr;
};
const norm = (s: string) =>
  s
    .replace(/"revision":\d+/g, '"revision":#')
    .replace(/"ts":"[^"]*"/g, '"ts":"#"')
    .replace(/\bev-\d+/g, "ev-#");

describe("P1-1: a GM-only consequence that fires", () => {
  // each clock-moving step, the party's way and the GM's way
  const STEPS: { name: string; args: string[] }[] = [
    { name: "time advance", args: ["time", "advance", "2h"] },
    { name: "move", args: ["move", "tamsin", "--to", "square"] },
    { name: "travel", args: ["travel", "wren", "tamsin", "--to", "old-mill"] },
    { name: "fight turn", args: ["fight", "turn"] },
  ];
  const twin = async (gm: boolean, step: string[], json: boolean) => {
    const dir = example();
    await ok(dir, "fight", "settings", "--round", "10m");
    await ok(dir, "fight", "start", "wren", "hollis", "--order", "wren,hollis");
    await ok(dir, "fight", "turn");
    if (gm)
      await ok(
        dir,
        "time",
        "schedule",
        "Smugglers raid the inn cellar",
        "--in",
        "1m",
        "--gm",
      );
    if (step[0] !== "fight") await ok(dir, "fight", "end");
    const r = await bardoIn(dir, ...step, ...(json ? ["--json"] : []));
    expect(r.code, `${step.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
    return { dir, out: norm(r.stdout + r.stderr) };
  };

  for (const { name, args } of STEPS)
    it(`leaves ${name}'s party reply, text and --json, as it would be without it`, async () => {
      for (const json of [false, true]) {
        const a = await twin(false, args, json);
        const b = await twin(true, args, json);
        expect(b.out, `${name}${json ? " --json" : ""}`).toBe(a.out);
        expect(b.out).not.toMatch(/gmFired|GM-only consequence|Smugglers/);
        // the GM's form of the same reply lists it
        if (!json) {
          const gm = await twin(true, [...args, "--gm"], false);
          expect(gm.out, name).toMatch(
            /Fired g1 \[GM only\]( at [^:]+)?: Smugglers raid the inn cellar/,
          );
          const brief = await text(gm.dir, "brief", "--gm", "--long");
          expect(brief).toContain(
            "Fired (GM only) g1: Smugglers raid the inn cellar",
          );
        }
      }
    });

  it("undo of a step in which one fired reads as it would without it (found by the property)", async () => {
    const undo = async (gm: boolean, json: boolean) => {
      const dir = example();
      if (gm)
        await ok(
          dir,
          "time",
          "schedule",
          "Smugglers raid",
          "--in",
          "20m",
          "--gm",
        );
      await ok(dir, "time", "advance", "40m");
      const r = await bardoIn(dir, "undo", ...(json ? ["--json"] : []));
      expect(r.code).toBe(0);
      return norm(r.stdout + r.stderr)
        .replace(/"(undid|seq)":\d+/g, '"$1":#')
        .replace(/event \d+/g, "event #");
    };
    for (const json of [false, true])
      expect(await undo(true, json)).toBe(await undo(false, json));
    // a public one that fired is named as before
    const dir = example();
    await ok(dir, "time", "schedule", "A bell rings", "--in", "20m");
    await ok(dir, "time", "advance", "40m");
    expect(await text(dir, "undo")).toMatch(/Restored: .*sessions\//);
  });

  it("brief --gm lists the GM-only consequences that fired this session, and the party brief none", async () => {
    const dir = example();
    await ok(dir, "session", "start");
    await ok(dir, "time", "schedule", "The ferry sinks", "--in", "1h", "--gm");
    await ok(dir, "time", "schedule", "A bell rings", "--in", "2h");
    await ok(dir, "time", "advance", "3h");
    const gm = await text(dir, "brief", "--gm");
    expect(gm).toContain("Fired (GM only) g1: The ferry sinks");
    expect(gm).not.toContain("Fired (GM only) c1");
    const party = await text(dir, "brief");
    expect(party).not.toContain("ferry");
    expect(party).not.toContain("GM only");
  });

  it("a GM-only schedule's reply tells the GM where its firing will show", async () => {
    const dir = example();
    const r = await text(
      dir,
      "time",
      "schedule",
      "The ferry sinks",
      "--in",
      "1h",
      "--gm",
    );
    expect(r).toContain("--gm");
    expect(r).toContain("bardo brief --gm");
  });

  it("a public schedule's and a cancel's pending count leave GM-only ones out", async () => {
    const counts = async (gm: boolean) => {
      const dir = example();
      if (gm)
        await ok(
          dir,
          "time",
          "schedule",
          "The ferry sinks",
          "--in",
          "5h",
          "--gm",
        );
      const s = await ok(dir, "time", "schedule", "A bell rings", "--in", "2h");
      const id = String(s.data.id);
      const c = await ok(dir, "time", "schedule", "--cancel", id);
      return [s.data.pending, c.data.pending];
    };
    expect(await counts(true)).toEqual(await counts(false));
  });
});

describe("P2-2: a belief with no truth to hold against", () => {
  const learnDebt = async (truth: boolean, json: boolean) => {
    const dir = example();
    if (truth) await ok(dir, "set", "hollis", "debt=forty", "--gm");
    const r = await bardoIn(
      dir,
      "learn",
      "wren",
      "Hollis owes nobody",
      "--believes",
      "hollis:debt=none",
      ...(json ? ["--json"] : []),
    );
    expect(r.code).toBe(0);
    return {
      dir,
      out: norm(r.stdout + r.stderr).replace(/\bk_[0-9a-f]+/g, "k_#"),
    };
  };

  it("learn's reply reads alike whatever the truth holds, and always carries the same tip", async () => {
    for (const json of [false, true]) {
      const a = await learnDebt(false, json);
      const b = await learnDebt(true, json);
      expect(b.out, json ? "--json" : "text").toBe(a.out);
      expect(a.out).toContain("BELIEF_TIP");
      expect(a.out).toContain("bardo set hollis debt=<the truth> --gm");
      expect(a.out).not.toMatch(
        /warning BELIEF_WITHOUT_TRUTH|"code":"BELIEF_WITHOUT_TRUTH"/,
      );
    }
  });

  it("check --gm and scene --gm --as name the belief that has no truth, and no player view does", async () => {
    const without = (await learnDebt(false, false)).dir;
    const withTruth = (await learnDebt(true, false)).dir;
    const gmCheck = await ok(without, "check", "--gm");
    const w = gmCheck.warnings.length
      ? gmCheck.warnings
      : ((gmCheck.data as { warnings?: { code: string; message: string }[] })
          .warnings ?? []);
    expect(w.map((x) => x.code)).toContain("BELIEF_WITHOUT_TRUTH");
    expect(w.find((x) => x.code === "BELIEF_WITHOUT_TRUTH")?.message).toContain(
      "Wren",
    );
    const gmTruth = await ok(withTruth, "check", "--gm");
    expect(JSON.stringify(gmTruth)).not.toContain("BELIEF_WITHOUT_TRUTH");
    expect(await text(without, "check")).not.toContain("BELIEF_WITHOUT_TRUTH");
    const scene = await text(without, "scene", "--gm", "--as", "wren");
    expect(scene).toMatch(/no truth to hold them against/);
    expect(scene).toContain("Hollis owes nobody");
    expect(await text(withTruth, "scene", "--gm", "--as", "wren")).not.toMatch(
      /no truth to hold them against/,
    );
    expect(await text(withTruth, "scene", "--gm", "--as", "wren")).toContain(
      "Misconceptions",
    );
    for (const d of [without, withTruth])
      expect(await text(d, "scene", "--as", "wren")).not.toMatch(
        /truth|misconception/i,
      );
  });
});

describe("P2-1: the recap check judges a word by its source", () => {
  const refusedRecap = async (dir: string, recap: string) => {
    const r = await bardoIn(dir, "session", "end", "--recap", recap, "--json");
    return r.json?.ok === false
      ? (r.json.error as { code: string; message: string })
      : null;
  };
  // the review's rc2: the example with GM notes in ordinary GM style, and GM story material
  const richNotes = async () => {
    const dir = example();
    await ok(
      dir,
      "add",
      "npc",
      "Mira",
      "--at",
      "old-mill",
      "--fact",
      "mood=nervous",
      "--fact",
      "loyalty=loyal",
      "--text",
      "The miller, a thin woman with flour on her sleeves.",
      "--gm-text",
      "Mira is the lookout for a band of smugglers. Every evening she carefully signals their boats with a green lantern from the mill loft. She is suspicious of strangers and dangerous when cornered. Yesterday afternoon she quarrelled with Hollis about the money she owes him; eventually she promised to pay after the next delivery.",
    );
    await ok(
      dir,
      "add",
      "place",
      "Chapel",
      "--text",
      "A small stone chapel with a tall bell tower.",
      "--gm-text",
      "The bell tower's trapdoor was forced open with a crowbar. The travellers who stayed at the inn last week were the smugglers' agents, and they wanted the bell metal. Nobody in the village remembers the merchant's real name.",
    );
    await ok(
      dir,
      "add",
      "npc",
      "Old Bram",
      "--at",
      "square",
      "--text",
      "A beggar who sleeps by the well.",
      "--gm-text",
      "Bram saw everything that night, but he is frightened and will only talk for a warm meal. He remembers a tall stranger carrying a heavy bundle toward the chapel.",
    );
    await ok(
      dir,
      "thread",
      "add",
      "The smugglers will melt the bell metal at the coast on the new moon.",
      "--gm",
    );
    await ok(
      dir,
      "clue",
      "add",
      "A green lantern hidden under the loft floorboards.",
      "--gm",
      "--at",
      "old-mill",
    );
    await ok(dir, "set", "mira", "loyalty=treacherous", "--gm");
    await ok(
      dir,
      "quest",
      "add",
      "Expose the smugglers",
      "--kind",
      "secret",
      "--goal",
      "Catch Mira signalling the boats from the loft.",
    );
    await ok(
      dir,
      "record",
      "Mira met the smugglers at the ford at midnight and handed over a sealed letter.",
      "--gm",
    );
    await ok(dir, "session", "start", "--title", "Arrival");
    await ok(
      dir,
      "record",
      "Hollis tells the party the chapel bell has not rung for a week.",
    );
    await ok(dir, "move", "wren", "tamsin", "--to", "square");
    await ok(
      dir,
      "record",
      "Old Bram asks the party for coin and mutters about strangers.",
    );
    await ok(
      dir,
      "session",
      "end",
      "--recap",
      "The party arrived in Millbrook and heard about the silent bell.",
      "--gm-recap",
      "Bram held back what he saw; Mira's signals went unnoticed.",
    );
    await ok(dir, "session", "start", "--title", "The mill");
    await ok(dir, "travel", "wren", "tamsin", "--to", "old-mill");
    await ok(
      dir,
      "record",
      "Mira greets the party at the mill, wiping flour from her hands.",
    );
    return dir;
  };
  const INNOCENT = [
    "The party grew suspicious of Mira, who seemed nervous when they asked about the bell.",
    "Mira carefully avoided their questions about the night the bell went quiet.",
    "Old Bram looked frightened and would not say much.",
    "Yesterday afternoon the party reached the mill and met Mira, the miller.",
    "They decided the mill was dangerous after dark and went back to the inn.",
    "Eventually Tamsin bought Bram a warm meal and they talked.",
    "Someone had told them the bell went quiet a week ago.",
    "The party crossed the ford at first light.",
    "They walked to the old mill and climbed the ladder to the loft.",
    "Tamsin wrapped her hands against the cold and hummed by the fire.",
    "Wren swore to find the thief who silenced the bell.",
    "Tamsin noticed the cellar door was barred.",
  ];

  it("lets the review's twelve innocent recaps through on a campaign rich in GM notes", async () => {
    const dir = await richNotes();
    for (const recap of INNOCENT) {
      expect(await refusedRecap(dir, recap), recap).toBeNull();
      await ok(dir, "session", "start");
    }
  });

  it("refuses the near-copies of GM prose, a GM fact value and an unmet entity's name", async () => {
    const dir = await richNotes();
    for (const [recap, named] of [
      ["The cellar door is barred from the inside.", "cellar door is barred"],
      [
        "The pilgrim took the bell's clapper so the bell could not ring the alarm.",
        "the bell s clapper",
      ],
      [
        "Someone will melt the bell metal at the coast on the new moon.",
        "melt the bell metal",
      ],
      ["A green lantern is hidden under the loft.", "hidden under the loft"],
      [
        "Mira signals the boats with a green lantern from the mill loft.",
        "boats with a green",
      ],
      ["Mira is the lookout for the thieves.", "is the lookout for"],
      ["Mira turned out to be treacherous.", "treacherous"],
    ] as const) {
      const e = await refusedRecap(dir, recap);
      expect(e?.code, recap).toBe("RECAP_LEAK");
      expect(e?.message, recap).toContain(`“${named}”`);
    }
    // an unmet NPC with a --gm fact (rc3)
    await ok(dir, "add", "place", "Sunken Crypt", "--text", "A flooded crypt.");
    await ok(
      dir,
      "add",
      "npc",
      "Lord Vesper",
      "--at",
      "sunken-crypt",
      "--text",
      "A pale noble.",
    );
    await ok(dir, "set", "lord-vesper", "allegiance=necromancer", "--gm");
    const e = await refusedRecap(
      dir,
      "Rumour says Lord Vesper is a necromancer.",
    );
    expect(e?.code).toBe("RECAP_LEAK");
    expect(e?.message).toContain("“lord vesper”");
    expect(e?.message).toContain("“necromancer”");
    expect(await refusedRecap(dir, "They walked past the crypt.")).toBeNull();
  });

  it("refuses a copied pair from a dense GM source, and the twelve innocent recaps still pass (review m10-fixes-2 P3-4)", async () => {
    const dir = await richNotes();
    for (const [recap, named] of [
      [
        "They never found the green lantern under the floorboards.",
        "green lantern",
      ],
      ["The bell metal is worth a fortune on the coast.", "bell metal"],
    ] as const) {
      const e = await refusedRecap(dir, recap);
      expect(e?.code, recap).toBe("RECAP_LEAK");
      expect(e?.message, recap).toContain(`“${named}”`);
    }
    // a pair from an entity's GM notes is not dense: the review's trades stand
    expect(
      await refusedRecap(dir, "Wren suspects smugglers took the bell."),
    ).toBeNull();
  });
});

describe("P3-1: session summaries print only reserved words", () => {
  it("a secret begins, ends or recap stays hidden where it was, and the summaries never show [hidden]", async () => {
    const dir = example();
    for (const [n, value] of ["begins", "ends", "recap"].entries())
      await ok(
        dir,
        "add",
        "npc",
        `Person ${n}`,
        "--at",
        "lantern-inn",
        "--text",
        "A face in the crowd.",
        "--secret",
        `word=${value}`,
      );
    const check = await ok(dir, "check");
    expect(JSON.stringify(check)).not.toMatch(
      /SECRET_NOT_HIDEABLE|SECRET_NOW_UNHIDEABLE/,
    );
    await ok(dir, "session", "start", "--title", "Night");
    await ok(dir, "session", "end", "--recap", "They talked.");
    const h = await text(dir, "history", "-n", "5");
    expect(h).toContain("Session 1 start: Night");
    expect(h).toContain("Session 1 end: They talked.");
    expect(h).not.toContain("[hidden]");
  });
});

describe("P3-2: SECRET_NOW_UNHIDEABLE only for words main could hide", () => {
  it("a secret side, which main could not hide either, is SECRET_NOT_HIDEABLE", async () => {
    const dir = example();
    for (const [id, value] of [
      ["p-side", "side"],
      ["p-thread", "thread"],
    ] as const)
      await ok(
        dir,
        "add",
        "npc",
        id,
        "--id",
        id,
        "--at",
        "square",
        "--text",
        "x",
        "--secret",
        `s=${value}`,
      );
    const w = (
      (await ok(dir, "check")).data.warnings as {
        code: string;
        path?: string;
      }[]
    ).filter((x) => x.code.startsWith("SECRET_"));
    expect(w.find((x) => x.path?.includes("p-side"))?.code).toBe(
      "SECRET_NOT_HIDEABLE",
    );
    expect(w.find((x) => x.path?.includes("p-thread"))?.code).toBe(
      "SECRET_NOW_UNHIDEABLE",
    );
  });
});

describe("P3-3: party search knows what scene and world know", () => {
  const hits = async (dir: string, words: string) =>
    (
      (await ok(dir, "search", words)).data.searchHits as {
        kind: string;
        hitTitle: string;
        hitSnippet: string;
      }[]
    ).filter((h) => h.kind === "entity");

  it("keeps the place the party left, as world's visited places do", async () => {
    const dir = example();
    await ok(dir, "move", "wren", "tamsin", "--to", "square");
    await ok(dir, "travel", "wren", "tamsin", "--to", "old-mill");
    expect((await hits(dir, "lanterns beams")).map((h) => h.hitTitle)).toEqual([
      "The Lantern Inn",
    ]);
  });

  it("shows a neighbouring place by name alone until a viewer has been there", async () => {
    const dir = example();
    // from the inn, the square is an exit: its name, never its description
    expect(await hits(dir, "muddy well")).toEqual([]);
    const byName = await hits(dir, "millbrook square");
    expect(byName.map((h) => h.hitTitle)).toEqual(["Millbrook Square"]);
    expect(byName[0]?.hitSnippet ?? "").not.toMatch(/muddy|well/);
    await ok(dir, "move", "wren", "tamsin", "--to", "square");
    await ok(dir, "move", "wren", "tamsin", "--to", "lantern-inn");
    expect((await hits(dir, "muddy well")).map((h) => h.hitTitle)).toEqual([
      "Millbrook Square",
    ]);
  });
});
