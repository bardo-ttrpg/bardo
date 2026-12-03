// M11 part 2: bonds are facts of their holder, under the belief rule every fact follows.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";
import { SLOW } from "./slow.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
const campaign = () => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  return dir;
};
const ok = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r;
};

/** Every player view the tests compare, text and --json. */
const PLAYER_VIEWS = [
  ["scene"],
  ["scene", "--as", "wren"],
  ["scene", "--as", "tamsin"],
  ["history", "-n", "100"],
  ["history", "-n", "100", "--as", "wren"],
  ["brief", "--long"],
  ["brief", "--for", "tamsin"],
  ["search", "hostile"],
  ["search", "pilgrim"],
  ["bond", "hollis"],
  ["bond", "hooded-pilgrim"],
  ["bond", "hollis", "--as", "tamsin"],
  ["session", "draft"],
  ["check"],
];
const views = async (dir: string) => {
  const out: string[] = [];
  for (const v of PLAYER_VIEWS)
    for (const json of [[], ["--json"]])
      out.push(
        (await bardoIn(dir, ...v, ...json)).stdout.replace(
          /"revision":\d+/g,
          "",
        ),
      );
  return out;
};

describe("bardo bond", () => {
  it(
    "in front of the party: the line, the sheet, the scene and the brief show it",
    async () => {
      const dir = campaign();
      const r = await ok(
        dir,
        "bond",
        "wren",
        "hollis",
        "wary",
        "--reason",
        "an old debt",
        "--note",
        "owes him 30 coins",
      );
      expect(r.stdout).toBe(
        "Wren is now wary of Hollis; Wren's note on Hollis: owes him 30 coins (an old debt)\n",
      );
      await ok(dir, "bond", "hollis", "wren", "friendly");
      expect((await ok(dir, "history")).stdout).toContain(
        "bond: Wren is now wary of Hollis; Wren's note on Hollis: owes him 30 coins (an old debt)",
      );
      const sheet = (await ok(dir, "scene", "--as", "wren")).stdout;
      expect(sheet).toContain("Bonds: wary of Hollis (owes him 30 coins)");
      expect(sheet).not.toContain("relationship");
      expect(sheet).toContain("Here: Hollis [hollis] (npc)");
      expect(sheet).toContain("  Bonds: friendly to Wren");
      expect((await ok(dir, "brief")).stdout).toContain(
        "Here: Hollis, friendly to Wren",
      );
      expect((await ok(dir, "bond", "wren", "hollis")).stdout).toBe(
        "Wren: wary of Hollis (owes him 30 coins).\n",
      );
      expect((await ok(dir, "search", "coins")).stdout).toContain(
        "entity wren",
      );
      // a step moves the true attitude, and the scale ends at devoted: a step is the GM's alone
      // (review m11 P2-2), so the party keeps what it saw
      await ok(dir, "bond", "hollis", "wren", "+2", "--gm");
      expect(
        (await ok(dir, "bond", "hollis", "wren", "--gm")).stdout,
      ).toContain("devoted to Wren");
      expect((await ok(dir, "bond", "hollis", "wren")).stdout).toContain(
        "friendly to Wren",
      );
      expect(
        (await ok(dir, "bond", "hollis", "wren", "+1", "--gm")).stdout,
      ).toContain("Unchanged");
      await ok(dir, "undo");
      expect(
        (await ok(dir, "bond", "hollis", "wren", "--gm")).stdout,
      ).toContain("friendly to Wren");
    },
    60_000 * SLOW,
  );

  it(
    "a step is the GM's alone: a public one is refused whatever the truth, and the party reads a named attitude (review m11 P2-2)",
    async () => {
      const twin = async (secret: boolean) => {
        const dir = campaign();
        await ok(dir, "module", "on", "factions");
        await ok(dir, "add", "faction", "The Red Hand", "--id", "red-hand");
        if (secret) {
          await ok(dir, "bond", "hollis", "wren", "hostile", "--gm");
          await ok(dir, "bond", "red-hand", "party", "devoted", "--gm");
          await ok(dir, "bond", "wren", "hollis", "devoted", "--gm");
        }
        const out: string[] = [];
        for (const args of [
          ["bond", "hollis", "wren", "+1", "--reason", "he warms"],
          ["bond", "red-hand", "party", "+1"],
          ["bond", "wren", "hollis", "+1"],
          ["bond", "wren", "hollis", "-1", "--note", "owes him"],
        ])
          for (const json of [[], ["--json"]]) {
            const r = await bardoIn(dir, ...args, ...json);
            out.push(`$ ${args.join(" ")}\n${r.code}\n${r.stdout}${r.stderr}`);
          }
        for (const args of [
          ["bond", "hollis", "wren", "friendly", "--reason", "he warms"],
          ["bond", "red-hand", "party", "neutral"],
        ]) {
          const r = await bardoIn(dir, ...args, "--json");
          out.push(
            `$ ${args.join(" ")}\n${r.code}\n${r.stdout.replace(/"revision":\d+/g, "")}`,
          );
        }
        return [...out, ...(await views(dir))].map((x) =>
          x
            .replace(/ev-\d+/g, "ev-#")
            .replace(/"seq":\d+/g, "")
            .replace(/"ts":"[^"]*"/g, "")
            // check counts every event, as the noninterference test's normalization reads it
            .replace(/"events":\d+/g, "")
            .replace(/events \d+/g, "events #")
            .replace(/^\d+ /gm, "# "),
        );
      };
      const [a, b] = [await twin(true), await twin(false)];
      for (const [i, v] of b.entries()) expect(a[i]).toBe(v);
      const r = await bardoIn(
        campaign(),
        "bond",
        "hollis",
        "wren",
        "+1",
        "--json",
      );
      expect(r.code).not.toBe(0);
      expect(r.json?.error).toMatchObject({ code: "BAD_ATTITUDE" });
      expect(
        String((r.json?.error as { hint?: unknown } | undefined)?.hint),
      ).toContain("bardo bond hollis wren friendly");
    },
    90_000 * SLOW,
  );

  it(
    "a --gm step past the scale's end records nothing and says so (review m11 P2-2)",
    async () => {
      const dir = campaign();
      await ok(dir, "bond", "hollis", "wren", "hostile", "--gm");
      const events = () =>
        readFileSync(join(dir, ".bardo/events.jsonl"), "utf8").split("\n")
          .length;
      const n = events();
      const r = await ok(dir, "bond", "hollis", "wren", "-1", "--gm");
      expect(r.stdout).toContain("end of the scale");
      expect(r.stdout).toContain("records nothing");
      expect(events()).toBe(n);
      // a step that stops at the end changes what it can, and says where it stopped
      await ok(dir, "bond", "hollis", "wren", "wary", "--gm");
      const past = await ok(dir, "bond", "hollis", "wren", "-3", "--gm");
      expect(past.stdout).toContain("hostile");
      expect(past.stdout).toContain("end of the scale");
    },
    60_000 * SLOW,
  );

  it(
    "an NPC's reason is the GM's, and toward the party is named the party",
    async () => {
      const dir = campaign();
      const r = await ok(
        dir,
        "bond",
        "hollis",
        "hooded-pilgrim",
        "unfriendly",
        "--reason",
        "she stole the clapper",
      );
      expect(r.stdout).toBe("Hollis is now unfriendly to a hooded pilgrim\n");
      expect((await ok(dir, "history")).stdout).not.toContain("clapper");
      expect((await ok(dir, "history", "--gm")).stdout).toContain(
        "Hollis is now unfriendly to Sister Ide (she stole the clapper)",
      );
      expect(
        (
          await ok(
            dir,
            "bond",
            "hollis",
            "party",
            "loyal",
            "--reason",
            "they paid",
          )
        ).stdout,
      ).toBe("Hollis is now loyal to the party (they paid)\n");
      expect(readFileSync(join(dir, "npcs/hollis.md"), "utf8")).toContain(
        'relationship._party: "loyal"',
      );
    },
    60_000 * SLOW,
  );

  it(
    "a --gm bond and one far from the party change no player view",
    async () => {
      const dir = campaign();
      await ok(dir, "bond", "hollis", "wren", "friendly");
      const before = await views(dir);
      const gm = await ok(
        dir,
        "bond",
        "hollis",
        "hooded-pilgrim",
        "hostile",
        "--gm",
      );
      expect(gm.stdout).toMatch(/^GM VIEW \(spoilers\)/);
      await ok(
        dir,
        "bond",
        "hollis",
        "wren",
        "hostile",
        "--gm",
        "--note",
        "she lied",
      );
      await ok(dir, "add", "npc", "Orla", "--at", "old-mill");
      await ok(dir, "bond", "orla", "wren", "hostile", "--reason", "far");
      const far = await ok(dir, "bond", "orla", "hollis", "loyal", "--json");
      expect(far.json?.data).toMatchObject({ seen: false });
      const after = await views(dir);
      // adding Orla is no secret: compare the views that do not list entities' events
      for (const [i, v] of before.entries())
        if (
          !PLAYER_VIEWS[Math.floor(i / 2)]?.includes("history") &&
          !PLAYER_VIEWS[Math.floor(i / 2)]?.includes("check") &&
          !PLAYER_VIEWS[Math.floor(i / 2)]?.includes("draft")
        )
          expect(after[i], PLAYER_VIEWS[Math.floor(i / 2)]?.join(" ")).toBe(v);
      expect((await ok(dir, "history")).stdout).not.toMatch(
        /hostile|Orla is now/,
      );
      expect((await ok(dir, "bond", "hollis", "--gm")).stdout).toContain(
        "hostile to Wren (she lied); hostile to Sister Ide",
      );
      expect((await ok(dir, "scene", "--gm")).stdout).toContain(
        "  Bonds: hostile to Wren (she lied); hostile to Sister Ide",
      );
      // a later open change shows from the value the party believed
      expect((await ok(dir, "bond", "hollis", "wren", "wary")).stdout).toBe(
        "Hollis is now wary of Wren\n",
      );
      expect((await ok(dir, "bond", "hollis", "wren")).stdout).toBe(
        "Hollis: wary of Wren.\n",
      );
    },
    90_000 * SLOW,
  );

  it(
    "learn passes a bond on, and a false belief about one is the GM's misconception",
    async () => {
      const dir = campaign();
      await ok(dir, "bond", "hollis", "hooded-pilgrim", "hostile", "--gm");
      const told = await ok(
        dir,
        "learn",
        "tamsin",
        "Hollis hates the pilgrim.",
        "--secret",
        "hollis:relationship.hooded-pilgrim",
        "--json",
      );
      const claim = String(
        (told.json?.data as { claim?: string } | undefined)?.claim,
      );
      expect(
        (await ok(dir, "bond", "hollis", "--as", "tamsin")).stdout,
      ).toContain("hostile to a hooded pilgrim");
      expect(
        (await ok(dir, "bond", "hollis", "--as", "wren")).stdout,
      ).not.toContain("hostile");
      const lie = await ok(
        dir,
        "learn",
        "wren",
        "Hollis adores the pilgrim.",
        "--believes",
        "hollis:relationship.hooded-pilgrim=devoted",
      );
      expect(lie.stdout).toContain(
        "bardo bond hollis hooded-pilgrim <the truth> --gm",
      );
      expect((await ok(dir, "scene", "--gm", "--as", "wren")).stdout).toContain(
        "Hollis adores the pilgrim.",
      );
      expect((await ok(dir, "scene", "--as", "wren")).stdout).not.toContain(
        "Misconceptions",
      );
      // forgetting takes Tamsin's news back
      await ok(dir, "learn", "tamsin", "--forget", claim);
      expect(
        (await ok(dir, "bond", "hollis", "--as", "tamsin")).stdout,
      ).not.toContain("hostile");
    },
    60_000 * SLOW,
  );

  it(
    "refuses what is no bond, and set will not touch one",
    async () => {
      const dir = campaign();
      const code = async (...args: string[]) => {
        const r = await bardoIn(dir, ...args, "--json");
        return (r.json?.error as { code?: string } | undefined)?.code;
      };
      expect(await code("bond", "wren", "hollis", "angry")).toBe(
        "BAD_ATTITUDE",
      );
      expect(await code("bond", "wren", "square", "wary")).toBe(
        "NOT_A_CHARACTER",
      );
      expect(await code("bond", "wren", "wren", "wary")).toBe("USAGE");
      expect(await code("bond", "wren", "nobody", "wary")).toBe(
        "UNKNOWN_ENTITY",
      );
      expect(await code("set", "wren", "relationship.hollis=wary")).toBe(
        "USAGE",
      );
      expect(await code("set", "wren", "--unset", "relationship.hollis")).toBe(
        "USAGE",
      );
      // a hand-written bond must be on the scale
      const path = join(dir, "characters/wren.md");
      writeFileSync(
        path,
        readFileSync(path, "utf8").replace(
          "facts:\n",
          'facts:\n  relationship.hollis: "angry"\n',
        ),
      );
      expect((await bardoIn(dir, "check")).stdout).toContain("BAD_VALUE");
    },
    60_000 * SLOW,
  );

  it(
    "check names a secret that is an attitude word as newly unhideable",
    async () => {
      const dir = campaign();
      await ok(
        dir,
        "add",
        "npc",
        "Spy",
        "--at",
        "square",
        "--text",
        "x",
        "--secret",
        "s=wary",
      );
      const w = (
        ((await ok(dir, "check", "--json")).json?.data ?? { warnings: [] }) as {
          warnings: { code: string; path?: string }[];
        }
      ).warnings.filter((x) => x.path?.includes("spy"));
      expect(w.map((x) => x.code)).toContain("SECRET_NOW_UNHIDEABLE");
    },
    60_000 * SLOW,
  );
});
