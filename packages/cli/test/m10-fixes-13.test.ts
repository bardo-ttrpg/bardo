// The findings of the review of the twelfth M10 fix round, each pinned. A roll names whom it is
// about in every line that shows it, as the view knows them, and never someone the view did not
// know; the party's re-roll key reads that name and nothing else of the target; the put-back rule
// reads a thing a party character carries by the value the party believed.
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";
import { SLOW } from "./slow.ts";

// fixed dice, started anew with each campaign, so that twins roll alike
const dice = vi.hoisted(() => ({ n: 1 }));
vi.mock("node:crypto", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:crypto")>();
  return {
    ...real,
    randomInt: (max: number) => {
      dice.n = (dice.n * 48271) % 2147483647;
      return dice.n % max;
    },
  };
});

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
const example = () => {
  dice.n = 7;
  const dir = copyExample();
  made.push(join(dir, ".."));
  return dir;
};

const ok = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args, "--json");
  expect(r.json?.ok, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(true);
  return r.json as unknown as {
    data: Record<string, unknown>;
    warnings: { code: string; message: string }[];
  };
};
const text = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r.stdout + r.stderr;
};
/** Only what must differ between twins: event and roll numbers, and the dice. */
const norm = (s: string) =>
  s
    .replace(/"revision":\d+/g, '"revision":#')
    .replace(/"ts":"[^"]*"/g, '"ts":"#"')
    .replace(/"(undid|seq|undoes|sinceEvent|started)":\d+/g, '"$1":#')
    .replace(/\b(ev|r)-\d+/g, "$1-#")
    .replace(/\b(event|Undid event) \d+/g, "$1 #")
    .replace(/^(- )?\d+ /gm, "$1# ")
    .replace(/\bk_[0-9a-f]+/g, "k_#")
    .replace(/"events":\d+,"rolls":\d+,"voided":\d+/g, '"events":#')
    .replace(/\bevents \d+, rolls \d+, voided \d+/g, "events #")
    .replace(/= \d+/g, "= #")
    .replace(/"total":\d+/g, '"total":#');

/** The two far NPCs no party member has met, and the words searched for. */
const FAR = ["vask", "orla"] as const;
const WORDS = ["vask", "orla"];

/** Every player view, in text and --json, and searches for the far NPCs' names. */
const PLAYER_VIEWS = [
  ["history", "-n", "300"],
  ["history", "-n", "300", "--as", "wren"],
  ["history", "-n", "300", "--as", "tamsin"],
  ["history", "--rolls", "-n", "300"],
  ["history", "--rolls", "-n", "300", "--as", "wren"],
  ["history", "--rolls", "-n", "300", "--as", "tamsin"],
  ["scene"],
  ["scene", "--as", "wren"],
  ["scene", "--as", "tamsin"],
  ["check"],
  ["brief"],
  ["brief", "--long"],
  ["brief", "--for", "wren", "--long"],
  ["brief", "--for", "tamsin", "--long"],
  ["session", "draft"],
  ...WORDS.map((w) => ["search", w]),
  ["search", "about"],
  ["search", "the", "--limit", "50"],
];
const views = async (dir: string) => {
  const out: string[] = [];
  for (const v of PLAYER_VIEWS)
    for (const j of [[], ["--json"]]) {
      const r = await bardoIn(dir, ...v, ...j);
      out.push(`$ ${[...v, ...j].join(" ")}\n${norm(r.stdout + r.stderr)}`);
    }
  return out;
};
const expectAlike = async (a: string, b: string) => {
  const [va, vb] = [await views(a), await views(b)];
  for (const [i, v] of va.entries()) expect(vb[i]).toBe(v);
  // and no view but a search's echo of its own query names either far NPC
  const shown = va
    .filter((v) => !v.startsWith("$ search"))
    .map((v) => v.slice(v.indexOf("\n")))
    .join("\n");
  for (const w of WORDS) expect(shown).not.toMatch(new RegExp(w, "i"));
};
const last = async (dir: string, ...view: string[]) =>
  (await text(dir, "history", "-n", "1", ...view)).trim();

/** Wren at the square; Tamsin and Hollis at the inn; Vask and Orla at the old mill, unmet. */
const apart = async () => {
  const dir = example();
  for (const [name, id] of [
    ["Vask", "vask"],
    ["Orla", "orla"],
  ] as const)
    await ok(dir, "add", "npc", name, "--id", id, "--at", "old-mill");
  // a check without effects
  await ok(
    dir,
    "rules",
    "add",
    "spot",
    "--roll",
    "1d20",
    "--band",
    "11+:seen",
    "--band=-10:missed",
  );
  await ok(dir, "rules", "approve", "spot");
  await bardoIn(dir, "setup", "done");
  await ok(dir, "session", "start");
  await ok(dir, "move", "wren", "--to", "square", "--force", "--reason", "cut");
  return dir;
};

/** The review's r3b-forced-party-target.sh, r3-target-key.sh and r2b-far-target-met.sh rolls. */
const ROLLS = {
  hollis: ["1d20", "--who", "hollis"],
  tamsin: ["1d20", "--who", "tamsin"],
  gm: ["1d20"],
  check: ["--check", "spot", "--who", "hollis"],
} as const;

describe("P2-1: a roll names whom it is about, as the view knows them", () => {
  it(
    "forced rolls about two party characters name each, and the party's mark follows the names (r3b)",
    async () => {
      // A: about Wren twice; B: about Wren, then Tamsin; the same reason in both
      const [a, b] = [await apart(), await apart()];
      const warned: string[][] = [];
      for (const [dir, second] of [
        [a, "wren"],
        [b, "tamsin"],
      ] as const) {
        dice.n = 3;
        const why = ["--force", "--reason", "does the curse find her"];
        await ok(dir, "roll", ...ROLLS.hollis, "--target", "wren", ...why);
        const r = await ok(
          dir,
          "roll",
          ...ROLLS.hollis,
          "--target",
          second,
          ...why,
        );
        warned.push(r.warnings.map((w) => w.code));
        expect(r.data.target).toBe(second === "wren" ? "Wren" : "Tamsin");
      }
      const ha = await text(a, "history", "-n", "2");
      const hb = await text(b, "history", "-n", "2");
      expect(ha).toMatch(
        /hollis rolled 1d20 about Wren = \d+ \[forced\]\n.*hollis rolled 1d20 about Wren = \d+ \[forced\] \[REROLL of r-\d+\]/,
      );
      expect(hb).toMatch(
        /hollis rolled 1d20 about Wren = \d+ \[forced\]\n.*hollis rolled 1d20 about Tamsin = \d+ \[forced\]\n/,
      );
      expect(hb).not.toMatch(/REROLL/);
      // Tamsin, at the inn, does not perceive Wren at the square (m10-fixes-14)
      const ta = await text(a, "history", "-n", "2", "--as", "tamsin");
      const tb = await text(b, "history", "-n", "2", "--as", "tamsin");
      expect(ta).toMatch(
        /hollis rolled 1d20 = \d+ \[forced\]\n.*hollis rolled 1d20 = \d+ \[forced\] \[REROLL of r-\d+\]/,
      );
      expect(tb).toMatch(
        /hollis rolled 1d20 = \d+ \[forced\]\n.*hollis rolled 1d20 about Tamsin = \d+ \[forced\]\n/,
      );
      expect(tb).not.toMatch(/REROLL/);
      expect(warned[0]).toContain("REROLL");
      expect(warned[1]).not.toContain("REROLL");
      expect(await text(a, "check")).toMatch(/REROLL/);
      expect(await text(b, "check")).not.toMatch(/REROLL/);
    },
    180_000 * SLOW,
  );

  for (const force of [false, true])
    it(
      `rolls about two NPCs the party ${force ? "met, forced and far, name neither" : "perceives name each"} (r3${force ? ", MODE=force" : ""})`,
      async () => {
        // Orla and Vask drink at the inn in front of the party; with `force` they walk to the
        // square in front of it first, so they are met but far
        const twin = async () => {
          const dir = example();
          for (const [name, id] of [
            ["Orla", "orla"],
            ["Vask", "vask"],
          ] as const)
            await ok(
              dir,
              "add",
              "npc",
              name,
              "--id",
              id,
              "--at",
              "lantern-inn",
            );
          await bardoIn(dir, "setup", "done");
          await ok(dir, "session", "start");
          if (force) await ok(dir, "move", "orla", "vask", "--to", "square");
          return dir;
        };
        const [a, b] = [await twin(), await twin()];
        const f = force ? ["--force"] : [];
        for (const [dir, second] of [
          [a, "orla"],
          [b, "vask"],
        ] as const) {
          dice.n = 3;
          const why = [...f, "--reason", "does he notice them"];
          await ok(dir, "roll", ...ROLLS.hollis, "--target", "orla", ...why);
          await ok(dir, "roll", ...ROLLS.hollis, "--target", second, ...why);
        }
        if (force) {
          // met, but far as the rolls are made: no line names them, and the two read alike
          // (m10-fixes-14)
          for (const dir of [a, b]) {
            expect(await last(dir)).toMatch(
              /hollis rolled 1d20 = \d+ \[forced\] \[REROLL of r-\d+\]/,
            );
            expect(await text(dir, "check")).toMatch(/REROLL/);
          }
          return;
        }
        expect(await last(a)).toMatch(
          /hollis rolled 1d20 about Orla = \d+ \[REROLL of r-\d+\]/,
        );
        expect(await last(b)).toMatch(/hollis rolled 1d20 about Vask = \d+$/m);
        expect(await text(a, "check")).toMatch(/REROLL/);
        expect(await text(b, "check")).not.toMatch(/REROLL/);
      },
      120_000 * SLOW,
    );

  for (const [name, args] of Object.entries(ROLLS))
    it(
      `a far target no party member has met is not named and does not become known (r2b, ${name})`,
      async () => {
        // A: about Vask twice; B: about Vask, then Orla; neither is ever named to the party
        const [a, b] = [await apart(), await apart()];
        for (const [dir, second] of [
          [a, FAR[0]],
          [b, FAR[1]],
        ] as const) {
          dice.n = 3;
          const why = ["--force", "--reason", "does the curse reach him"];
          await ok(dir, "roll", ...args, "--target", FAR[0], ...why);
          const r = await ok(dir, "roll", ...args, "--target", second, ...why);
          expect(r.data.target).toBeUndefined();
        }
        await expectAlike(a, b);
        expect(await last(a)).not.toMatch(/about/);
        const draft = await text(a, "session", "draft");
        expect(draft).not.toMatch(/Vask|Orla/);
        // the GM's view names them
        expect(await last(b, "--gm")).toMatch(/ about Orla = /);
      },
      240_000 * SLOW,
    );

  it(
    "a hidden target reads as its shown-as, and the party keys on that alone",
    async () => {
      // two hidden NPCs shown alike at the inn: A rolls about one twice, B about one, then the other
      const twin = async () => {
        const dir = example();
        await ok(
          dir,
          "add",
          "npc",
          "Brother Cael",
          "--id",
          "monk",
          "--at",
          "lantern-inn",
          "--shown-as",
          "a hooded pilgrim",
        );
        await bardoIn(dir, "setup", "done");
        await ok(dir, "session", "start");
        return dir;
      };
      const [a, b] = [await twin(), await twin()];
      for (const [dir, second] of [
        [a, "hooded-pilgrim"],
        [b, "monk"],
      ] as const) {
        dice.n = 3;
        const why = ["--force", "--reason", "is she followed"];
        await ok(
          dir,
          "roll",
          ...ROLLS.hollis,
          "--target",
          "hooded-pilgrim",
          ...why,
        );
        const r = await ok(
          dir,
          "roll",
          ...ROLLS.hollis,
          "--target",
          second,
          ...why,
        );
        expect(r.data.target).toBe("a hooded pilgrim");
      }
      for (const dir of [a, b]) {
        expect(await last(dir)).toMatch(
          /hollis rolled 1d20 about a hooded pilgrim = \d+ \[forced\] \[REROLL of r-\d+\]/,
        );
        expect(await text(dir, "history")).not.toMatch(/Cael|Ide/);
      }
      // nor does the draft's People met tell the two apart: the shown-as names neither of them
      expect(norm(await text(b, "session", "draft"))).toBe(
        norm(await text(a, "session", "draft")),
      );
      expect(await last(b, "--gm")).toMatch(/about Brother Cael = /);
    },
    120_000 * SLOW,
  );

  it(
    "history --rolls, the draft and every --json name the target as the line does",
    async () => {
      const dir = await apart();
      const r = await ok(
        dir,
        "roll",
        ...ROLLS.tamsin,
        "--target",
        "wren",
        "--force",
        "--reason",
        "a prayer for her",
      );
      expect(r.data.target).toBe("Wren");
      expect(
        await text(
          dir,
          "roll",
          ...ROLLS.tamsin,
          "--target",
          "vask",
          "--force",
          "--reason",
          "x",
        ),
      ).not.toMatch(/about/);
      const reply = await text(
        dir,
        "roll",
        ...ROLLS.tamsin,
        "--target",
        "wren",
        "--force",
        "--reason",
        "another prayer",
        "--label",
        "second prayer",
      );
      expect(reply).toMatch(
        /^r-\d+: tamsin rolls 1d20\[\d+\] about Wren = \d+/m,
      );
      const rolls = await text(dir, "history", "--rolls");
      expect(rolls).toMatch(/^r-\d+ tamsin 1d20 about Wren = \d+ \[forced\]$/m);
      expect(rolls).toMatch(/^r-\d+ tamsin 1d20 = \d+ \[forced\]$/m);
      expect(rolls).toMatch(
        /^r-\d+ tamsin 1d20 about Wren = \d+ — second prayer \[forced\]$/m,
      );
      const json = (await ok(dir, "history", "--rolls")).data.rolls as {
        target?: string;
      }[];
      expect(json.map((x) => x.target)).toEqual(["Wren", undefined, "Wren"]);
      const draft = await text(dir, "session", "draft");
      expect(draft).toMatch(/tamsin 1d20 about Wren = \d+ \[forced\]/);
      expect(draft).not.toMatch(/Vask/);
      const events = (await ok(dir, "history")).data.events as {
        summary: string;
      }[];
      expect(events.at(-3)?.summary).toMatch(
        /^tamsin rolled 1d20 about Wren = /,
      );
      expect(events.at(-2)?.summary).toMatch(/^tamsin rolled 1d20 = /);
      // the GM's lists name every target
      expect(await text(dir, "history", "--rolls", "--gm")).toMatch(
        /tamsin 1d20 about Vask = /,
      );
    },
    120_000 * SLOW,
  );

  it(
    "a far target is named by no roll, met before it or after it (m10-fixes-14)",
    async () => {
      const dir = await apart();
      const why = ["--force", "--reason", "x"];
      // Vask is unmet at the first roll; the party meets him at the inn after it
      await ok(dir, "roll", ...ROLLS.hollis, "--target", "vask", ...why);
      await ok(
        dir,
        "move",
        "vask",
        "--to",
        "lantern-inn",
        "--force",
        "--reason",
        "y",
      );
      await ok(
        dir,
        "move",
        "vask",
        "--to",
        "old-mill",
        "--force",
        "--reason",
        "z",
      );
      await ok(dir, "roll", ...ROLLS.hollis, "--target", "vask", ...why);
      const h = await text(dir, "history", "-n", "4");
      expect(h).toMatch(
        /hollis rolled 1d20 = \d+ \[forced\]\n(.*\n){2}.*hollis rolled 1d20 = \d+ \[forced\]\n/,
      );
      expect(h).not.toMatch(/about/);
    },
    120_000 * SLOW,
  );
});

describe("P3-1: the put-back rule reads a thing a party character carries as the party believed it", () => {
  /** Wren carries a lamp with oil 5; a GM-only drain takes it to 4, then a drain the party sees. */
  const drained = async () => {
    const dir = example();
    await ok(dir, "add", "thing", "Lamp", "--id", "lamp", "--at", "wren");
    await ok(
      dir,
      "rules",
      "add",
      "drain",
      "--roll",
      "1d20+10",
      "--band",
      "12+:hit",
      "--band=-11:miss",
      "--effect",
      "hit: target oil -1",
    );
    await ok(dir, "rules", "approve", "drain");
    await bardoIn(dir, "setup", "done");
    await ok(dir, "session", "start");
    await ok(dir, "counter", "lamp", "oil", "=5");
    dice.n = 3;
    await ok(dir, "roll", ...DRAIN, "--gm", "--reason", "the dark drinks it");
    await ok(dir, "roll", ...DRAIN, "--reason", "the wind");
    expect(await last(dir)).toMatch(/Lamp oil 5 to 3/);
    return dir;
  };
  const DRAIN = ["--check", "drain", "--who", "hollis", "--target", "lamp"];
  const again = async (dir: string) => {
    dice.n = 5;
    await ok(dir, "roll", ...DRAIN, "--reason", "the wind");
  };
  it(
    "set back to the truth's value, it puts back nothing the party saw (r4, TO=4)",
    async () => {
      const dir = await drained();
      await ok(dir, "counter", "lamp", "oil", "=4", "--reason", "refilled");
      expect(await last(dir)).toMatch(/Lamp: oil 3 to 4/);
      await again(dir);
      expect(await last(dir)).not.toMatch(/REROLL/);
      expect(await text(dir, "check")).not.toMatch(/REROLL/);
      // the GM's view: 3 to 4 put back what the drain did in the truth
      expect(await last(dir, "--gm")).toMatch(/\[REROLL of r-\d+\]$/m);
    },
    60_000 * SLOW,
  );
  it(
    "set back to what the party believed, it puts back what the party saw (r4, TO=5)",
    async () => {
      const dir = await drained();
      await ok(dir, "counter", "lamp", "oil", "=5", "--reason", "refilled");
      await again(dir);
      expect(await last(dir)).toMatch(/\[REROLL of r-\d+\]$/m);
      expect(await text(dir, "history")).toMatch(
        /repeats r-\d+ after only putting back what the first roll did/,
      );
      // the GM's view: 3 to 5 put back what the GM-only drain did, not the seen one
      expect(await text(dir, "history", "--gm")).toMatch(
        /after only putting back what another check did/,
      );
    },
    60_000 * SLOW,
  );
});

describe("P3-2: the guide says what the round rule keeps, and when a carried thing leaves a fight", () => {
  it("the party's count follows what they saw, and can be a round off after leaves and joins they did not see", async () => {
    const guide = await text(example(), "guide", "--all");
    expect(guide).toContain(
      "their round goes up when what they saw tells them a new one began (they see the turn pass into a new round, or come back to find it with someone earlier in the order than the last turn they saw). After leaves and joins again that they did not see, their count can differ from the fight's own by a round, ahead or behind: that is what they saw, not a fault.",
    );
    expect(guide).not.toContain("so they never read one round twice");
    expect(guide).not.toContain("as they saw it then");
  });
  it("a carried thing leaves a fight when no one in it carries it and it is at no place where someone in it stands", async () => {
    const guide = await text(example(), "guide", "--all");
    expect(guide).toContain(
      "a thing is no longer at a place where someone in the fight stands, nor carried by someone in it: someone outside the fight carries it away or is given it elsewhere, the one carrying it leaves the fight while standing elsewhere, or the last one in the fight where it lies walks off;",
    );
    expect(guide).toContain(
      "or a thing at such a place, lying there or carried by someone there, or carried by someone in it)",
    );
  });
  it(
    "what the guide says of a carried thing is what happens (the four carriers)",
    async () => {
      // Wren carries the lamp in the fight at the inn, or Hollis, outside it, carries it there
      const lit = async (holder: string) => {
        const dir = example();
        await ok(dir, "module", "on", "combat");
        await ok(dir, "add", "thing", "Lamp", "--id", "lamp", "--at", holder);
        await bardoIn(dir, "setup", "done");
        await ok(dir, "session", "start");
        await ok(
          dir,
          "fight",
          "start",
          "wren",
          "tamsin",
          "--order",
          "wren,tamsin",
        );
        await ok(dir, "condition", "lamp", "add", "lit", "--for", "3r");
        return dir;
      };
      const endedNow = async (dir: string) =>
        /Lamp is no longer lit/.test(
          await text(dir, "history", "--gm", "-n", "2"),
        );
      // the one carrying it leaves the fight where it is held: still at the fight's place
      const stays = await lit("wren");
      await ok(stays, "fight", "leave", "wren");
      expect(await endedNow(stays)).toBe(false);
      // the one carrying it walks off, still in the fight
      const walks = await lit("wren");
      await ok(walks, "move", "wren", "--to", "square");
      expect(await endedNow(walks)).toBe(false);
      // and then leaves the fight while standing elsewhere
      await ok(walks, "fight", "leave", "wren");
      expect(await endedNow(walks)).toBe(true);
      // someone outside the fight carries it away
      const off = await lit("hollis");
      await ok(off, "move", "hollis", "--to", "square");
      expect(await endedNow(off)).toBe(true);
    },
    120_000 * SLOW,
  );
});

describe("P2-1: the guide says how a roll names its target", () => {
  it("about <name> only where they are perceived as the roll is made (m10-fixes-14)", async () => {
    const guide = await text(example(), "guide", "--all");
    expect(guide).toContain(
      "its line reads `about <name>` only in the views of characters who perceive them as you roll",
    );
    expect(guide).not.toContain("in every view that knew them when you rolled");
  });
});
