// M11 part 3: factions (a module), membership, reputation and bonds between factions.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  bardoIn,
  cleanup,
  copyExample,
  copyShippedExample,
} from "./helpers.ts";
import { SLOW } from "./slow.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
const ok = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r;
};
const code = async (dir: string, ...args: string[]) =>
  (
    (await bardoIn(dir, ...args, "--json")).json?.error as
      | { code?: string }
      | undefined
  )?.code;
const campaign = async (on = true) => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  if (on) await ok(dir, "module", "on", "factions");
  return dir;
};

const PLAYER_VIEWS = [
  ["scene"],
  ["scene", "--as", "wren"],
  ["scene", "--as", "tamsin"],
  ["history", "-n", "100"],
  ["brief", "--long"],
  ["brief", "--for", "wren"],
  ["search", "hand"],
  ["search", "pilgrim"],
  ["faction"],
  ["faction", "show", "red-hand"],
  ["faction", "show", "red-hand", "--as", "tamsin"],
  ["bond", "hooded-pilgrim"],
  ["session", "draft"],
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

describe("factions", () => {
  it(
    "are a module, off by default: its commands refuse until it is on",
    async () => {
      const dir = await campaign(false);
      expect(await code(dir, "faction")).toBe("MODULE_OFF");
      expect(await code(dir, "add", "faction", "The Red Hand")).toBe(
        "MODULE_OFF",
      );
      expect((await ok(dir, "module")).stdout).toMatch(/factions/i);
    },
    60_000 * SLOW,
  );

  it(
    "a faction stands nowhere; one added --gm is no player view's until it is learned",
    async () => {
      const dir = await campaign();
      await ok(
        dir,
        "add",
        "faction",
        "The Red Hand",
        "--text",
        "Thieves of the docks.",
      );
      const file = readFileSync(join(dir, "factions/the-red-hand.md"), "utf8");
      expect(file).toContain("bardo: faction");
      expect(file).not.toContain("at:");
      expect(await code(dir, "add", "faction", "X", "--at", "square")).toBe(
        "BAD_LOCATION",
      );
      expect(await code(dir, "add", "npc", "Y", "--gm")).toBe("USAGE");
      await ok(
        dir,
        "add",
        "faction",
        "The Pale Court",
        "--id",
        "court",
        "--gm",
      );
      expect((await ok(dir, "history")).stdout).toContain(
        "faction: The Red Hand is a faction the party has heard of",
      );
      const list = (await ok(dir, "faction")).stdout;
      expect(list).toContain("The Red Hand");
      expect(list).not.toContain("Pale");
      expect(await code(dir, "faction", "show", "court")).toBe(
        "UNKNOWN_FACTION",
      );
      expect((await ok(dir, "search", "pale")).stdout).not.toContain("Pale");
      expect((await ok(dir, "faction", "--gm")).stdout).toContain(
        "The Pale Court",
      );
      await ok(
        dir,
        "learn",
        "wren",
        "The Pale Court rules the hills.",
        "--name",
        "court",
      );
      expect((await ok(dir, "faction")).stdout).toContain("The Pale Court");
    },
    60_000 * SLOW,
  );

  it(
    "bond reads a --gm faction as a view that never heard of it reads a missing one (review m11 P2-1)",
    async () => {
      const twin = async (gm: boolean) => {
        const dir = await campaign();
        await ok(dir, "setup", "done");
        if (gm) {
          await ok(
            dir,
            "add",
            "faction",
            "The Pale Court",
            "--id",
            "pale",
            "--gm",
          );
          await ok(dir, "bond", "pale", "party", "hostile", "--gm");
          await ok(dir, "bond", "pale", "hollis", "loyal", "--gm");
          await ok(dir, "bond", "hollis", "pale", "devoted", "--gm");
          await ok(dir, "faction", "join", "pale", "hollis", "--gm");
        }
        const out: string[] = [];
        for (const v of [
          ["bond", "pale"],
          ["bond", "pale", "--as", "wren"],
          ["bond", "pale", "hollis"],
          ["bond", "wren", "pale"],
          ["bond", "hollis", "pale"],
          ["bond", "hollis"],
        ])
          for (const json of [[], ["--json"]]) {
            const r = await bardoIn(dir, ...v, ...json);
            out.push(
              `$ ${v.join(" ")} ${json.join("")}\n${r.code}\n${(r.stdout + r.stderr).replace(/"revision":\d+/g, "")}`,
            );
          }
        await ok(dir, "module", "off", "factions");
        for (const v of [
          ["bond", "pale"],
          ["bond", "wren", "pale"],
        ]) {
          const r = await bardoIn(dir, ...v, "--json");
          out.push(
            `$ off ${v.join(" ")}\n${r.code}\n${r.stdout.replace(/"revision":\d+/g, "")}`,
          );
        }
        return out;
      };
      const [a, b] = [await twin(true), await twin(false)];
      for (const [i, v] of b.entries()) expect(a[i]).toBe(v);
      expect(a.join("\n")).not.toContain("Pale Court");
    },
    90_000 * SLOW,
  );

  it(
    "a member who joins in front of the party; a spy reads as no member until revealed",
    async () => {
      const dir = await campaign();
      await ok(dir, "add", "faction", "The Red Hand", "--id", "red-hand");
      expect(
        (
          await ok(
            dir,
            "faction",
            "join",
            "red-hand",
            "wren",
            "--rank",
            "scout",
          )
        ).stdout,
      ).toBe("Wren joins The Red Hand (as scout)\n");
      expect((await ok(dir, "scene", "--as", "wren")).stdout).toContain(
        "Member of: The Red Hand (scout)",
      );
      expect((await ok(dir, "faction", "show", "red-hand")).stdout).toContain(
        "Members: Wren (scout)",
      );
      const before = await views(dir);
      const spy = await ok(
        dir,
        "faction",
        "join",
        "red-hand",
        "hooded-pilgrim",
        "--gm",
      );
      expect(spy.stdout).toMatch(/^GM VIEW/);
      expect(await views(dir)).toEqual(before);
      expect(
        (await ok(dir, "faction", "show", "red-hand", "--gm")).stdout,
      ).toContain("Members: Sister Ide, Wren (scout)");
      await ok(
        dir,
        "learn",
        "tamsin",
        "The pilgrim wears the red hand's ring.",
        "--secret",
        "hooded-pilgrim:relationship.red-hand.member",
      );
      expect(
        (await ok(dir, "faction", "show", "red-hand", "--as", "tamsin")).stdout,
      ).toContain("Members: a hooded pilgrim, Wren (scout)");
      expect(
        (await ok(dir, "faction", "show", "red-hand", "--as", "wren")).stdout,
      ).toContain("Members: Wren (scout)");
      // leaving
      expect(
        (await ok(dir, "faction", "leave", "red-hand", "wren")).stdout,
      ).toBe("Wren leaves The Red Hand\n");
      expect(await code(dir, "faction", "leave", "red-hand", "wren")).toBe(
        "NOT_A_MEMBER",
      );
      await ok(dir, "undo");
      expect((await ok(dir, "scene", "--as", "wren")).stdout).toContain(
        "Member of: The Red Hand (scout)",
      );
    },
    90_000 * SLOW,
  );

  it(
    "reputation: word gets around, unless --gm; bonds between factions",
    async () => {
      const dir = await campaign();
      await ok(dir, "add", "faction", "The Red Hand", "--id", "red-hand");
      await ok(dir, "add", "faction", "The Guild", "--id", "guild");
      expect(
        (
          await ok(
            dir,
            "bond",
            "red-hand",
            "party",
            "hostile",
            "--reason",
            "the raid",
          )
        ).stdout,
      ).toBe("The Red Hand is now hostile to the party (the raid)\n");
      await ok(dir, "bond", "red-hand", "tamsin", "friendly");
      await ok(dir, "bond", "red-hand", "guild", "unfriendly");
      const before = await views(dir);
      await ok(dir, "bond", "red-hand", "wren", "devoted", "--gm");
      expect(await views(dir)).toEqual(before);
      expect((await ok(dir, "scene", "--as", "tamsin")).stdout).toContain(
        "Reputation: The Red Hand is hostile to the party; friendly to Tamsin",
      );
      expect((await ok(dir, "brief")).stdout).toContain(
        "Reputation: The Red Hand is hostile to the party; friendly to Tamsin",
      );
      const show = (await ok(dir, "faction", "show", "red-hand")).stdout;
      expect(show).toContain(
        "Reputation: hostile to the party; friendly to Tamsin",
      );
      expect(show).toContain("Bonds: unfriendly to The Guild");
      expect(
        (await ok(dir, "faction", "show", "red-hand", "--gm")).stdout,
      ).toContain("devoted to Wren");
      await ok(
        dir,
        "profile",
        "red-hand",
        "--goal",
        "Own the docks",
        "--methods",
        "Bribes",
      );
      expect(
        (await ok(dir, "faction", "show", "red-hand")).stdout,
      ).not.toContain("docks");
      expect(
        (await ok(dir, "faction", "show", "red-hand", "--gm")).stdout,
      ).toContain("Profile (GM only): goal: Own the docks; methods: Bribes");
    },
    90_000 * SLOW,
  );

  it(
    "switched off, factions and their bonds hide and come back; undo of both",
    async () => {
      const dir = await campaign();
      await ok(dir, "add", "faction", "The Red Hand", "--id", "red-hand");
      await ok(dir, "bond", "wren", "red-hand", "wary");
      await ok(dir, "bond", "red-hand", "wren", "hostile");
      await ok(dir, "faction", "join", "red-hand", "tamsin");
      const on = (await ok(dir, "scene", "--as", "wren")).stdout;
      expect(on).toContain("Bonds: wary of The Red Hand");
      expect(on).toContain("Reputation: The Red Hand is hostile to Wren");
      await ok(dir, "module", "off", "factions");
      const off = (await ok(dir, "scene", "--as", "wren")).stdout;
      expect(off).not.toContain("Red Hand");
      expect((await ok(dir, "scene", "--as", "tamsin")).stdout).not.toContain(
        "Member of",
      );
      expect((await ok(dir, "bond", "wren")).stdout).not.toContain("Red Hand");
      expect((await ok(dir, "search", "hand")).stdout).not.toMatch(
        /entity red-hand/,
      );
      expect(await code(dir, "faction")).toBe("MODULE_OFF");
      expect(await code(dir, "bond", "wren", "red-hand", "friendly")).toBe(
        "MODULE_OFF",
      );
      expect(existsSync(join(dir, "factions/red-hand.md"))).toBe(true);
      await ok(dir, "undo");
      expect((await ok(dir, "scene", "--as", "wren")).stdout).toBe(on);
      await ok(dir, "module", "off", "factions");
      await ok(dir, "module", "on", "factions");
      expect((await ok(dir, "scene", "--as", "wren")).stdout).toBe(on);
      await ok(dir, "undo");
      expect((await ok(dir, "scene", "--as", "wren")).stdout).toBe(off);
    },
    90_000 * SLOW,
  );

  it(
    "an older campaign's own factions/ folder keeps working, with a notice",
    async () => {
      const dir = await campaign(false);
      mkdirSync(join(dir, "factions"));
      writeFileSync(
        join(dir, "factions/notes.md"),
        "# Our factions\n\nThe guild.\n",
      );
      writeFileSync(
        join(dir, "factions/orla.md"),
        '---\nbardo: npc\nid: orla\nname: "Orla"\nat: square\n---\nA guild woman.\n',
      );
      await ok(dir, "check", "--accept");
      const check = await bardoIn(dir, "check");
      expect(check.code, check.stdout).toBe(0);
      expect(check.stdout).toContain("warning NOT_AN_ENTITY");
      expect(check.stdout).toContain("warning FACTIONS_FOLDER");
      expect((await ok(dir, "scene", "--gm")).stdout).toBeTruthy();
      await ok(dir, "time", "advance", "1m");
    },
    60_000 * SLOW,
  );

  it(
    "an older campaign's factions/ folder never fails a command: only a faction's file there reads (review m11 P3-1)",
    async () => {
      const dir = copyShippedExample();
      made.push(join(dir, ".."));
      mkdirSync(join(dir, "factions"));
      // an old copy of an NPC's file, an NPC kept there, and a file that does not parse
      writeFileSync(
        join(dir, "factions/hollis.md"),
        readFileSync(join(dir, "npcs/hollis.md"), "utf8"),
      );
      writeFileSync(
        join(dir, "factions/orla.md"),
        '---\nbardo: npc\nid: orla\nname: "Orla"\nat: lantern-inn\n---\nA guild woman.\n',
      );
      writeFileSync(
        join(dir, "factions/broken.md"),
        "---\nbardo: npc\nid: broken\nat: [\n---\n",
      );
      const check = await bardoIn(dir, "check");
      expect(check.code, check.stdout).toBe(0);
      expect(check.stdout).not.toContain("DUPLICATE_ID");
      expect(check.stdout).not.toContain("BAD_FILE");
      for (const f of ["hollis", "orla", "broken"])
        expect(check.stdout).toMatch(
          new RegExp(
            `warning FACTIONS_FOLDER.*factions/${f}\\.md|factions/${f}\\.md.*\\n?.*FACTIONS_FOLDER`,
          ),
        );
      for (const args of [
        ["scene"],
        ["scene", "--gm"],
        ["setup", "done"],
        ["roll", "1d6", "--reason", "x"],
      ])
        await ok(dir, ...args);
      // what main read is all that is read: Orla is nobody, and Hollis is the one in npcs/
      expect((await ok(dir, "scene", "--gm")).stdout).not.toContain("Orla");
      expect(await code(dir, "bond", "orla", "--gm")).toBe("UNKNOWN_ENTITY");
      await ok(dir, "module", "on", "factions");
      await ok(dir, "add", "faction", "The Red Hand", "--id", "red-hand");
      expect((await ok(dir, "faction", "--gm")).stdout).toContain(
        "The Red Hand",
      );
      expect((await ok(dir, "scene", "--gm")).stdout).not.toContain("Orla");
      await ok(dir, "set", "hollis", "mood=calm");
      expect(readFileSync(join(dir, "npcs/hollis.md"), "utf8")).toContain(
        'mood: "calm"',
      );
    },
    90_000 * SLOW,
  );
});
