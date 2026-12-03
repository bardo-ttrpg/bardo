// M11 part 1: NPC profiles are the GM's; a party character's is the party's to read.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";
import { SLOW } from "./slow.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
const campaign = async () => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  return dir;
};
const SECRET_WORDS = "smuggles nightshade through the cellar";

const PLAYER_VIEWS = [
  ["scene"],
  ["scene", "--as", "wren"],
  ["history", "-n", "100"],
  ["history", "-n", "100", "--as", "tamsin"],
  ["brief", "--long"],
  ["search", "nightshade"],
  ["search", "smuggles"],
  ["session", "draft"],
];

describe("bardo profile", () => {
  it(
    "an NPC's profile is the GM's: set, shown with --gm, and in no player view",
    async () => {
      const dir = await campaign();
      const set = await bardoIn(
        dir,
        "profile",
        "hollis",
        "--motive",
        `He ${SECRET_WORDS}.`,
        "--voice",
        "Short words, a cough",
        "--json",
      );
      expect(set.code, set.stdout).toBe(0);
      expect(set.stdout).not.toContain("nightshade");
      // the reply says what changed, never the text, nor a field's name
      expect(set.json?.data).toEqual({
        id: "hollis",
        name: "Hollis",
        party: false,
      });
      const read = await bardoIn(dir, "profile", "hollis");
      expect(read.code).not.toBe(0);
      expect(read.stdout + read.stderr).toContain("PROFILE_GM_ONLY");
      expect(read.stdout + read.stderr).not.toContain("nightshade");
      const gm = await bardoIn(dir, "profile", "hollis", "--gm");
      expect(gm.stdout).toMatch(/^GM VIEW \(spoilers\)/);
      expect(gm.stdout).toContain(`motive: He ${SECRET_WORDS}.`);
      for (const v of PLAYER_VIEWS)
        for (const json of [false, true]) {
          const r = await bardoIn(dir, ...v, ...(json ? ["--json"] : []));
          expect(r.stdout, v.join(" ")).not.toContain("nightshade");
          expect(r.stdout, v.join(" ")).not.toContain("Short words");
          expect(r.stdout, v.join(" ")).not.toMatch(/profile/i);
        }
      expect((await bardoIn(dir, "scene", "--gm")).stdout).toContain(
        `  Profile: motive: He ${SECRET_WORDS}.; voice: Short words, a cough`,
      );
      expect(
        (await bardoIn(dir, "scene", "--gm", "--as", "hollis")).stdout,
      ).toContain("Profile: motive:");
      expect((await bardoIn(dir, "brief", "--gm")).stdout).toMatch(
        /- Hollis: .*\. Profile: motive: He smuggles nightshade through the cellar\./,
      );
      expect((await bardoIn(dir, "history", "--gm")).stdout).toContain(
        "profile: Hollis's profile: motive set, voice set",
      );
      // the recap's leak check counts it as the GM's words
      expect((await bardoIn(dir, "session", "start")).code).toBe(0);
      const recap = await bardoIn(
        dir,
        "session",
        "end",
        "--recap",
        `We learned that he ${SECRET_WORDS}.`,
      );
      expect(recap.code).not.toBe(0);
    },
    60_000 * SLOW,
  );

  it(
    "--clear removes a field, undo takes a change back, and a place has none",
    async () => {
      const dir = await campaign();
      await bardoIn(dir, "profile", "hollis", "--goal", "Keep the inn");
      await bardoIn(dir, "profile", "hollis", "--fear", "Fire");
      const file = () => readFileSync(join(dir, "npcs/hollis.md"), "utf8");
      expect(file()).toContain(
        'profile:\n  goal: "Keep the inn"\n  fear: "Fire"',
      );
      expect((await bardoIn(dir, "undo")).code).toBe(0);
      expect(file()).not.toContain("fear");
      expect(
        (await bardoIn(dir, "profile", "hollis", "--clear", "goal")).code,
      ).toBe(0);
      expect(file()).not.toContain("profile:");
      const same = await bardoIn(dir, "profile", "hollis", "--clear", "goal");
      expect(same.stdout).toContain("Unchanged");
      const place = await bardoIn(dir, "profile", "square", "--goal", "x");
      expect(place.stdout + place.stderr).toContain("NOT_A_CHARACTER");
      const long = await bardoIn(
        dir,
        "profile",
        "hollis",
        "--goal",
        "x".repeat(301),
      );
      expect(long.stdout + long.stderr).toContain("BAD_TEXT");
    },
    60_000 * SLOW,
  );

  it(
    "a faction's refusal names a faction, and one the party never heard of reads as a missing id (review m11 P3-3)",
    async () => {
      const twin = async (gm: boolean) => {
        const dir = await campaign();
        await bardoIn(dir, "module", "on", "factions");
        expect(
          (
            await bardoIn(
              dir,
              "add",
              "faction",
              "The Red Hand",
              "--id",
              "red-hand",
            )
          ).code,
        ).toBe(0);
        if (gm) {
          await bardoIn(
            dir,
            "add",
            "faction",
            "The Pale Court",
            "--id",
            "pale",
            "--gm",
          );
          await bardoIn(dir, "profile", "pale", "--goal", "Rule the hills");
        }
        return dir;
      };
      const [a, b] = [await twin(true), await twin(false)];
      const red = await bardoIn(a, "profile", "red-hand");
      expect(red.stderr).toContain("A faction's profile is the GM's.");
      for (const json of [[], ["--json"]]) {
        const [ra, rb] = [
          await bardoIn(a, "profile", "pale", ...json),
          await bardoIn(b, "profile", "pale", ...json),
        ];
        expect(ra.code).toBe(rb.code);
        expect(ra.stdout + ra.stderr).toBe(rb.stdout + rb.stderr);
      }
      expect((await bardoIn(a, "profile", "pale", "--gm")).stdout).toContain(
        "Rule the hills",
      );
    },
    60_000 * SLOW,
  );

  it(
    "a change to a faction the party never heard of names it by its id, in text and --json (review m11-fixes-1 P2-1)",
    async () => {
      const dir = await campaign();
      await bardoIn(dir, "module", "on", "factions");
      await bardoIn(
        dir,
        "add",
        "faction",
        "The Pale Court",
        "--id",
        "pale",
        "--gm",
      );
      const changes = [
        ["--goal", "Rule the hills"],
        ["--goal", "Rule the hills"],
        ["--clear", "goal"],
        ["--clear", "goal"],
      ];
      for (const change of changes) {
        const text = await bardoIn(dir, "profile", "pale", ...change);
        expect(text.code, text.stderr).toBe(0);
        expect(text.stdout).not.toContain("Pale Court");
        expect(text.stdout).toMatch(/pale's profile/);
        const json = await bardoIn(dir, "profile", "pale", ...change, "--json");
        expect(json.stdout).not.toContain("Pale Court");
        expect(json.json?.data).toMatchObject({ id: "pale", name: "pale" });
      }
      const gm = await bardoIn(
        dir,
        "profile",
        "pale",
        "--goal",
        "Hold the ford",
        "--gm-reply",
      );
      expect(gm.stdout).toContain("The Pale Court's profile: goal changed.");
      // once the party has heard of it, the reply names it as the party knows it
      await bardoIn(dir, "faction", "join", "pale", "hollis");
      const known = await bardoIn(dir, "profile", "pale", "--fear", "Light");
      expect(known.stdout).toContain("The Pale Court's profile changed.");
    },
    60_000 * SLOW,
  );

  it(
    "a party character's profile is the party's to read",
    async () => {
      const dir = await campaign();
      expect(
        (await bardoIn(dir, "profile", "wren", "--goal", "Find her brother"))
          .code,
      ).toBe(0);
      // a player view prints the text alone: a field's name is no word it prints
      const own = await bardoIn(dir, "profile", "wren", "--json");
      expect(own.json?.data).toEqual({
        id: "wren",
        name: "Wren",
        party: true,
        profileNotes: ["Find her brother"],
      });
      expect((await bardoIn(dir, "profile", "wren")).stdout).toContain(
        "\n  Find her brother",
      );
      expect((await bardoIn(dir, "profile", "wren", "--gm")).stdout).toContain(
        "goal: Find her brother",
      );
      expect((await bardoIn(dir, "scene", "--as", "wren")).stdout).toContain(
        "Profile: Find her brother",
      );
      expect((await bardoIn(dir, "history")).stdout).toContain(
        "profile: Wren's profile changed",
      );
      // Tamsin's own sheet shows Tamsin's, not Wren's
      expect(
        (await bardoIn(dir, "scene", "--as", "tamsin")).stdout,
      ).not.toContain("brother");
    },
    60_000 * SLOW,
  );

  it(
    "check --gm asks for a profile once an NPC is in many events; the player's check does not",
    async () => {
      const dir = await campaign();
      for (let i = 0; i < 10; i++)
        expect(
          (
            await bardoIn(
              dir,
              "roll",
              "1d6",
              "--who",
              "hollis",
              "--reason",
              `r${i}`,
            )
          ).code,
        ).toBe(0);
      expect((await bardoIn(dir, "check", "--gm")).stdout).toContain(
        "warning NO_PROFILE: hollis is in 10 events but has no profile",
      );
      expect((await bardoIn(dir, "check")).stdout).not.toContain("NO_PROFILE");
      await bardoIn(dir, "profile", "hollis", "--voice", "Low");
      expect((await bardoIn(dir, "check", "--gm")).stdout).not.toContain(
        "NO_PROFILE",
      );
    },
    60_000 * SLOW,
  );

  it(
    "an older campaign's own profile: line keeps working, and Bardo will not write over it",
    async () => {
      const dir = await campaign();
      const path = join(dir, "npcs/hollis.md");
      writeFileSync(
        path,
        readFileSync(path, "utf8").replace(
          "at: lantern-inn\n",
          'at: lantern-inn\nprofile:\n  hobby: "fishing"\n',
        ),
      );
      expect((await bardoIn(dir, "check", "--accept")).code).toBe(0);
      expect((await bardoIn(dir, "scene")).code).toBe(0);
      const r = await bardoIn(dir, "profile", "hollis", "--goal", "x");
      expect(r.stdout + r.stderr).toContain("BAD_PROFILE");
      expect(readFileSync(path, "utf8")).toContain(
        'profile:\n  hobby: "fishing"',
      );
      expect((await bardoIn(dir, "check", "--gm")).stdout).toContain(
        "warning PROFILE_UNREAD",
      );
    },
    60_000 * SLOW,
  );
});
