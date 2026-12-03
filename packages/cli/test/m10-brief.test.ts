// M10 part 4: the brief and search. Both are read-only and capped, built only from what the view
// sees: a party search neither matches nor ranks by hidden text.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample, snapshot } from "./helpers.ts";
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
  return r.json as unknown as { data: Record<string, unknown> };
};
const text = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  return r.stdout + r.stderr;
};
const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

/** A campaign with a session, a recap, a thread, a clue, a fight and some GM-only material. */
const played = async () => {
  const dir = example();
  await ok(dir, "session", "start", "--title", "The bell");
  await ok(dir, "record", "Hollis pours the ale.");
  await ok(
    dir,
    "session",
    "end",
    "--recap",
    "The party met Hollis at the inn.",
  );
  await ok(dir, "session", "start");
  await ok(dir, "thread", "add", "Hollis promised a free room.");
  await ok(dir, "thread", "add", "The smugglers use the crypt.", "--gm");
  await ok(
    dir,
    "clue",
    "add",
    "Wet sand on the cellar steps.",
    "--at",
    "lantern-inn",
  );
  await ok(dir, "set", "hollis", "wants=a quiet night", "--gm");
  await ok(dir, "time", "schedule", "The abbot arrives.", "--in", "2h", "--gm");
  await ok(dir, "record", "Tamsin asks about the bell.");
  return dir;
};

describe("bardo brief", () => {
  it("leads with what matters now, and the player view holds nothing hidden", async () => {
    const dir = await played();
    const b = await text(dir, "brief");
    expect(b).toContain("## Now");
    expect(b).toContain("Play session 2 is running.");
    expect(b).toContain("Wren at The Lantern Inn: hp 8, stress 0");
    expect(b).toContain("Here: Hollis");
    expect(b).toContain(
      "## Last recap (session 1)\n- The party met Hollis at the inn.",
    );
    expect(b).toContain("Main quest q0: The silent bell");
    expect(b).toContain(": Hollis promised a free room.");
    expect(b).toContain("record: Tamsin asks about the bell.");
    expect(b).not.toContain("Hollis pours the ale.");
    expect(b).toContain("## Modules\n- On: world, calendar, combat");
    for (const hidden of [
      "smugglers",
      "abbot",
      "Wet sand",
      "Sister Ide",
      "a quiet night",
      "clapper",
    ])
      expect(b, hidden).not.toContain(hidden);
    expect(words(b)).toBeLessThan(480);
  });

  it("--gm adds the people's profiles, what lies hidden here and what comes next", async () => {
    const dir = await played();
    const b = await text(dir, "brief", "--gm");
    expect(b).toContain("GM VIEW (spoilers)");
    expect(b).toContain("The smugglers use the crypt.");
    expect(b).toContain("wants a quiet night");
    expect(b).toContain("Unfound clue");
    expect(b).toContain("Wet sand on the cellar steps.");
    expect(b).toContain("[GM]: The abbot arrives.");
    expect(b).toContain("Sister Ide");
  });

  it(
    "puts the limits first, keeps them whole, and cuts the rest by priority, never mid-line (property)",
    async () => {
      const dir = await played();
      for (let i = 0; i < 40; i++)
        await ok(
          dir,
          "record",
          `The party talks at length about the bell, item ${i}.`,
        );
      const short = await text(dir, "brief");
      const long = await text(dir, "brief", "--long");
      expect(words(short)).toBeLessThan(480);
      expect(short).toContain("left out to keep it near 400 words");
      expect(words(long)).toBeGreaterThan(words(short));
      expect(words(long)).toBeLessThan(1600);
      expect(short.indexOf("## Now")).toBeLessThan(short.indexOf("## Since"));
      const before = snapshot(dir, false);
      await text(dir, "brief", "--gm", "--json");
      expect(snapshot(dir, false)).toEqual(before);
      // 44 commands: a two-core CI runner needs more than the default 5 s
    },
    30_000 * SLOW,
  );

  it("--for shows one character's view", async () => {
    const dir = await played();
    await ok(dir, "learn", "wren", "Hollis hides something.");
    expect(await text(dir, "brief", "--for", "wren")).toContain(
      "Wren at The Lantern Inn",
    );
    const bad = await bardoIn(dir, "brief", "--for", "hollis", "--json");
    expect(bad.json).toMatchObject({ error: { code: "USAGE" } });
  });
});

describe("bardo search", () => {
  it("finds entities, history, knowledge, quests, threads, clues, tables and rules the view may see", async () => {
    const dir = await played();
    await ok(dir, "learn", "wren", "The bell was cast in the capital.");
    const r = await ok(dir, "search", "bell");
    const hits = r.data.searchHits as {
      kind: string;
      id?: string;
      hitMatched: string;
      hitSnippet: string;
    }[];
    const kinds = new Set(hits.map((h) => h.kind));
    for (const k of ["quest", "history", "knowledge"])
      expect(kinds, k).toContain(k);
    expect(hits.length).toBeLessThanOrEqual(10);
    expect(hits[0]?.hitMatched).toMatch(/title|text/);
    expect(
      (await ok(dir, "search", "bell", "--kind", "quest", "-n", "1")).data
        .searchHits,
    ).toHaveLength(1);
    expect(await text(dir, "search", "free room")).toContain("thread th");
    expect(await text(dir, "search", "notice", "--kind", "rule")).toContain(
      "rule notice",
    );
    const bad = await bardoIn(dir, "search", "x", "--kind", "spells", "--json");
    expect(bad.json).toMatchObject({ error: { code: "USAGE" } });
  });

  it("a party search neither matches nor ranks by hidden text; the GM's does match it", async () => {
    const dir = await played();
    for (const q of [
      "smugglers",
      "crypt",
      "abbot",
      "Sister Ide",
      "clapper",
      "cellar key",
      "Wet sand",
    ])
      expect(await text(dir, "search", q), q).toContain("Nothing found.");
    expect(await text(dir, "search", "smugglers", "--gm")).toContain(
      "thread th",
    );
    expect(await text(dir, "search", "Ide", "--gm")).toContain(
      "entity hooded-pilgrim",
    );
    expect(await text(dir, "search", "pilgrim")).toContain("a hooded pilgrim");
  });

  it("ranks alike whatever GM-only text holds the words (property)", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom("bell", "ale", "Hollis", "inn", "room"), {
          minLength: 1,
          maxLength: 3,
        }),
        async (gmWords) => {
          const a = example();
          const b = example();
          await ok(
            b,
            "thread",
            "add",
            `Hidden: ${gmWords.join(" ")} bell inn.`,
            "--gm",
          );
          await ok(
            b,
            "clue",
            "add",
            `Secret ${gmWords.join(" ")} Hollis room.`,
            "--gm",
          );
          await ok(a, "record", "x");
          await ok(b, "record", "x");
          for (const q of ["bell", "Hollis", "inn room", "ale"]) {
            const norm = (s: string) =>
              s.replace(/"revision":\d+/, "").replace(/ev-\d+/g, "ev");
            expect(norm(await text(b, "search", q, "--json")), q).toBe(
              norm(await text(a, "search", q, "--json")),
            );
          }
        },
      ),
      { numRuns: 4 },
    );
  });
});

describe("read-only", () => {
  it("brief, search and session draft write nothing", async () => {
    const dir = await played();
    const before = snapshot(dir, false);
    for (const args of [
      ["brief"],
      ["brief", "--gm", "--long"],
      ["search", "bell"],
      ["session", "draft", "--gm"],
      ["session"],
      ["thread"],
      ["clue", "--gm"],
    ])
      await text(dir, ...args);
    expect(snapshot(dir, false)).toEqual(before);
    expect(readFileSync(join(dir, "story/sessions/s1.md"), "utf8")).toContain(
      "## Recap",
    );
  });
});
