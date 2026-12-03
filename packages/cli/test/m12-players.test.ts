// M12 part 4: the players module: players, the spotlight and handouts.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Player,
  parsePlayers,
  playerIdOf,
  serializePlayers,
  spotlightOf,
} from "@bardo/core";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import {
  answerIds,
  bardoIn,
  cleanup,
  copyExample,
  copyShippedExample,
  tempDir,
} from "./helpers.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});

/** The example with the players module on, and Ana playing Wren and Bo playing Tamsin. */
const seated = async () => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  expect((await bardoIn(dir, "module", "on", "players")).code).toBe(0);
  expect(
    (await bardoIn(dir, "player", "add", "Ana Lima", "--plays", "wren")).code,
  ).toBe(0);
  expect(
    (await bardoIn(dir, "player", "add", "Bo", "--plays", "tamsin")).code,
  ).toBe(0);
  return dir;
};

const FICTION = [
  ["history"],
  ["history", "--as", "wren"],
  ["history", "--as", "tamsin"],
  ["history", "--json"],
  ["scene"],
  ["scene", "--as", "wren"],
  ["scene", "--as", "tamsin"],
  ["search", "lima"],
  ["session", "draft"],
];

describe("the players module", () => {
  it("is off in older campaigns: its commands refuse MODULE_OFF, and its files are kept when switched off", async () => {
    const dir = copyShippedExample();
    made.push(join(dir, ".."));
    for (const args of [
      ["player"],
      ["player", "add", "Ana", "--plays", "wren"],
      ["spotlight"],
      ["handout", "ana", "x"],
    ]) {
      const r = await bardoIn(dir, ...args, "--json");
      expect(r.stdout, args.join(" ")).toContain("MODULE_OFF");
    }
    const on = await seated();
    await bardoIn(on, "handout", "bo", "A note.");
    expect((await bardoIn(on, "module", "off", "players")).code).toBe(0);
    expect(existsSync(join(on, "story/players.md"))).toBe(true);
    expect(existsSync(join(on, "handouts/bo/1.md"))).toBe(true);
    expect((await bardoIn(on, "player", "--json")).stdout).toContain(
      "MODULE_OFF",
    );
    expect((await bardoIn(on, "module", "on", "players")).code).toBe(0);
    expect((await bardoIn(on, "player")).stdout).toContain("Bo plays Tamsin");
  });

  it("comes on with the party answer when more than one person plays", async () => {
    const dir = tempDir();
    made.push(dir);
    await bardoIn(dir, "init", "--name", "Two");
    for (const id of ["game", "setting", "modules", "tone", "limits"])
      await bardoIn(
        dir,
        "setup",
        "answer",
        id,
        ...(answerIds(id).length ? answerIds(id) : ["x"]),
      );
    const one = await bardoIn(
      dir,
      "setup",
      "answer",
      "party",
      "Just me",
      "--players",
      "1",
    );
    expect(one.code, one.stdout).toBe(0);
    expect((await bardoIn(dir, "module", "--json")).stdout).toContain(
      '"moduleId":"players","moduleName":"Players","goodFor"',
    );
    expect(
      JSON.parse(readFileSync(join(dir, "bardo.json"), "utf8")).modules,
    ).not.toContain("players");
    const two = await bardoIn(
      dir,
      "setup",
      "answer",
      "party",
      "Ana and Bo, old friends",
      "--players",
      "2",
    );
    expect(two.code, two.stdout).toBe(0);
    expect(
      JSON.parse(readFileSync(join(dir, "bardo.json"), "utf8")).modules,
    ).toContain("players");
    // AGENTS.md lists the players topic, and bardo guide players prints it
    expect(readFileSync(join(dir, "AGENTS.md"), "utf8")).toContain(
      "| `players` |",
    );
    expect((await bardoIn(dir, "guide", "players")).stdout).toContain(
      "## Several players",
    );
    expect((await bardoIn(dir, "undo")).code).toBe(0);
    expect(
      JSON.parse(readFileSync(join(dir, "bardo.json"), "utf8")).modules,
    ).not.toContain("players");
    const wrong = await bardoIn(
      dir,
      "setup",
      "answer",
      "tone",
      "x",
      "--players",
      "2",
      "--json",
    );
    expect(wrong.stdout).toContain("--players goes with the party answer");
  });
});

describe("players", () => {
  it("seats players with their characters; a player's name never shows in the story's views", async () => {
    const dir = await seated();
    const list = await bardoIn(dir, "player");
    expect(list.stdout).toContain("Ana Lima plays Wren");
    expect(list.stdout).toContain("Bo plays Tamsin");
    const taken = await bardoIn(
      dir,
      "player",
      "add",
      "Cy",
      "--plays",
      "wren",
      "--json",
    );
    expect(taken.stdout).toContain("PLAYER_EXISTS");
    const npc = await bardoIn(
      dir,
      "player",
      "add",
      "Cy",
      "--plays",
      "hollis",
      "--json",
    );
    expect(npc.stdout).toContain("not a party character");
    expect((await bardoIn(dir, "history")).stdout).toContain(
      "A player joined the table, playing Wren.",
    );
    for (const v of FICTION) {
      const out = (await bardoIn(dir, ...v)).stdout;
      expect(out, v.join(" ")).not.toContain("Lima");
    }
    expect((await bardoIn(dir, "player", "remove", "ana lima")).code).toBe(0);
    expect((await bardoIn(dir, "player")).stdout).not.toContain("Ana");
    expect((await bardoIn(dir, "undo")).code).toBe(0);
    expect((await bardoIn(dir, "player")).stdout).toContain("Ana Lima");
  });

  it("the players file reads back", () => {
    const name = fc
      .stringMatching(/^[A-Z][a-z]{0,10}( [A-Z][a-z]{0,10})?$/)
      .filter((s) => s.length <= 40);
    fc.assert(
      fc.property(
        fc.uniqueArray(name, {
          minLength: 0,
          maxLength: 6,
          selector: playerIdOf,
        }),
        (names) => {
          const players: Player[] = names.map((n, i) => ({
            id: playerIdOf(n),
            name: n,
            plays: [`c${i}`],
          }));
          const p = parsePlayers(serializePlayers(players));
          expect(p.ok && p.players).toEqual(players);
        },
      ),
    );
  });
});

describe("the spotlight", () => {
  it("counts each player's characters' actions this session from the party's sights, names the quieter one, and no GM roll or undone roll counts", async () => {
    const dir = await seated();
    await bardoIn(dir, "session", "start", "--title", "One");
    await bardoIn(dir, "roll", "2d6", "--who", "wren", "--reason", "climb");
    await bardoIn(dir, "roll", "2d6", "--who", "wren", "--reason", "jump");
    await bardoIn(dir, "roll", "2d6", "--who", "tamsin", "--reason", "look");
    const s = await bardoIn(dir, "spotlight", "--json");
    expect(s.json?.data).toMatchObject({
      spotlightLines: [
        { playerName: "Ana Lima", spotlightCount: 2 },
        { playerName: "Bo", spotlightCount: 1 },
      ],
      spotlightLeast: ["Bo"],
    });
    expect((await bardoIn(dir, "spotlight")).stdout).toContain(
      "Bo has had the least",
    );
    expect((await bardoIn(dir, "brief")).stdout).toContain(
      "Bo has had the least",
    );
    // the GM's own rolls for Tamsin count for nothing
    for (let i = 0; i < 3; i++)
      await bardoIn(dir, "roll", "2d6", "--who", "tamsin", "--gm");
    expect((await bardoIn(dir, "spotlight")).stdout).toContain(
      "Bo has had the least",
    );
    await bardoIn(dir, "move", "tamsin", "--to", "square");
    expect((await bardoIn(dir, "spotlight")).stdout).toContain(
      "The spotlight is even.",
    );
    await bardoIn(dir, "undo");
    expect((await bardoIn(dir, "spotlight")).stdout).toContain(
      "Bo has had the least",
    );
  });

  it("is a function of the sight log alone", () => {
    const sight = (actors: string[], line: string | null = "x") => ({
      command: "roll",
      line,
      names: [],
      rolls: [],
      ...(actors.length ? { actors } : {}),
    });
    const log = [
      { seq: 1, id: "ev-1", ts: "", minute: 0, sight: sight(["wren"]) },
      { seq: 3, id: "ev-3", ts: "", minute: 0, sight: sight(["wren"]) },
      { seq: 4, id: "ev-4", ts: "", minute: 0, sight: sight(["tamsin"]) },
      { seq: 5, id: "ev-5", ts: "", minute: 0, sight: sight(["tamsin"], null) },
    ];
    const players = [
      { name: "A", plays: ["wren"] },
      { name: "B", plays: ["tamsin"] },
    ];
    expect(spotlightOf(log, players, 1)).toEqual({
      spotlightLines: [
        { playerName: "A", spotlightCount: 1 },
        { playerName: "B", spotlightCount: 1 },
      ],
      spotlightLeast: [],
      sinceEvent: 1,
    });
    expect(spotlightOf(log, players, 0).spotlightLeast).toEqual(["B"]);
  });
});

describe("handouts", () => {
  it("writes the handout for one player and teaches their characters; no other character's view shows its text", async () => {
    const dir = await seated();
    const text = "The map shows a smugglers' passage under the mill.";
    const r = await bardoIn(dir, "handout", "bo", text, "--json");
    expect(r.json?.ok, r.stdout).toBe(true);
    const file = readFileSync(join(dir, "handouts/bo/1.md"), "utf8");
    expect(file).toContain(text);
    expect(file).toContain("Handout 1 for Bo");
    // Tamsin (Bo's) knows it; her own view reads it
    expect((await bardoIn(dir, "history", "--as", "tamsin")).stdout).toContain(
      `Tamsin got a handout: ${text}`,
    );
    expect(readFileSync(join(dir, "knowledge/tamsin.md"), "utf8")).toContain(
      "smugglers' passage",
    );
    // every other view reads that a handout was given, never its text
    for (const v of [
      ["history"],
      ["history", "--as", "wren"],
      ["history", "--as", "wren", "--json"],
      ["search", "smugglers", "--for", "wren"],
      ["scene", "--as", "wren"],
      ["brief", "--for", "wren"],
      // the party's view is the shared screen: a handout is one player's (review m12 P3-C)
      ["search", "smugglers"],
      ["search", "smugglers", "--json"],
      ["search", "passage", "--kind", "knowledge"],
      ["scene"],
      ["scene", "--json"],
      ["brief", "--long"],
    ]) {
      const out = (await bardoIn(dir, ...v)).stdout;
      expect(out, v.join(" ")).not.toContain("smugglers");
    }
    expect((await bardoIn(dir, "history", "--as", "wren")).stdout).toContain(
      "Tamsin got a handout.",
    );
    expect(
      (await bardoIn(dir, "search", "smugglers", "--for", "tamsin")).stdout,
    ).toContain("smugglers");
    // the stored sights hold the text only for Tamsin
    const last = readFileSync(join(dir, ".bardo/events.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
      .at(-1);
    expect(JSON.stringify(last.sights.by.wren)).not.toContain("smugglers");
    expect(JSON.stringify(last.sights.by[":party"])).not.toContain("smugglers");
    expect(JSON.stringify(last.sights.by.tamsin)).toContain("smugglers");
    // a second one is numbered on; --file reads one; undo takes one back, file and claim
    const f = join(made[made.length - 1] ?? dir, "note.txt");
    writeFileSync(f, "Meet me at the ford at dusk.\nTell no one.");
    expect((await bardoIn(dir, "handout", "Bo", "--file", f)).code).toBe(0);
    expect(readFileSync(join(dir, "handouts/bo/2.md"), "utf8")).toContain(
      "Tell no one.",
    );
    expect((await bardoIn(dir, "undo")).code).toBe(0);
    expect(existsSync(join(dir, "handouts/bo/2.md"))).toBe(false);
    expect(
      readFileSync(join(dir, "knowledge/tamsin.md"), "utf8"),
    ).not.toContain("dusk");
    expect(
      (await bardoIn(dir, "handout", "nobody", "x", "--json")).stdout,
    ).toContain("UNKNOWN_PLAYER");
    // a quest clue ties to a claim the party's view holds, never a handout's (review m12-fixes-1 P3-4)
    const claim = /k:(k_[0-9a-f]+)/.exec(
      readFileSync(join(dir, "knowledge/tamsin.md"), "utf8"),
    )?.[1];
    expect(claim).toBeDefined();
    const clue = await bardoIn(
      dir,
      "quest",
      "clue",
      "q0",
      claim ?? "",
      "--json",
    );
    expect(clue.code, clue.stdout).toBe(0);
    const ev = readFileSync(join(dir, ".bardo/events.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
      .at(-1);
    expect(ev.data.claim).toBe(false);
    expect((await bardoIn(dir, "undo")).code).toBe(0);
  });
});

describe("the sheet's knowledge order (found by the M12 noninterference run)", () => {
  it("lists what one event taught by its words, never by claim id, in a player view", async () => {
    const { playerClaimOrder } = await import("@bardo/core");
    const claim = (id: string, asserts: string, at: number) => ({
      claim: { id, asserts, at } as unknown as import("@bardo/core").Claim,
    });
    const a = [
      claim("k_aa", "The inn bell rings", 5),
      claim("k_bb", "The bell tolls.", 5),
      claim("k_00", "Earlier", 2),
    ];
    const b = [
      claim("k_bb", "The inn bell rings", 5),
      claim("k_aa", "The bell tolls.", 5),
      claim("k_00", "Earlier", 2),
    ];
    const words = (l: typeof a) =>
      playerClaimOrder(l, true).map((c) => c.claim.asserts);
    expect(words(a)).toEqual(words(b));
    expect(words(a)).toEqual([
      "Earlier",
      "The bell tolls.",
      "The inn bell rings",
    ]);
    expect(playerClaimOrder(a, false)).toEqual(a);
  });
});
