// The findings of the review of the thirteenth M10 fix round, each pinned. A roll's or a check's
// line names a person (its roller, its target, the holder of an effect) only when one of the
// view's characters perceived them at the roll, as the event records it: never by what the view
// knew before or learns later. The party's re-roll key reads what the line shows.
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
    .replace(/\d+/g, "#");

/** Every player view, in text and --json, and searches for `words`. */
const playerViews = (words: readonly string[]) => [
  ["history", "-n", "300"],
  ["history", "-n", "300", "--as", "wren"],
  ["history", "-n", "300", "--as", "tamsin"],
  ["history", "--rolls", "-n", "300"],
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
  ...words.map((w) => ["search", w]),
  ["search", "stress"],
  ["search", "cursed"],
  ["search", "the", "--limit", "50"],
];
const views = async (dir: string, words: readonly string[]) => {
  const out: string[] = [];
  for (const v of playerViews(words))
    for (const j of [[], ["--json"]]) {
      const r = await bardoIn(dir, ...v, ...j);
      out.push(`$ ${[...v, ...j].join(" ")}\n${norm(r.stdout + r.stderr)}`);
    }
  return out;
};
/** The twins' player views read alike, and none but a search's echo names any of `hidden`. */
const expectAlike = async (
  a: string,
  b: string,
  words: readonly string[],
  hidden: readonly string[] = words,
) => {
  const [va, vb] = [await views(a, words), await views(b, words)];
  for (const [i, v] of va.entries()) expect(vb[i]).toBe(v);
  const shown = [...va, ...vb]
    .filter((v) => !v.startsWith("$ search"))
    .map((v) => v.slice(v.indexOf("\n")))
    .join("\n");
  for (const w of hidden) expect(shown).not.toMatch(new RegExp(w, "i"));
  for (const w of hidden)
    for (const dir of [a, b])
      expect(await text(dir, "search", w)).not.toMatch(/^entity/m);
};
const last = async (dir: string, ...view: string[]) =>
  (await text(dir, "history", "-n", "1", ...view)).trim();
const met = async (dir: string) =>
  /People met:\n((?:- .*\n?)*)/.exec(
    await text(dir, "session", "draft"),
  )?.[1] ?? "";

/** The review's two checks: a hit adds 1 stress to the target, or curses them. */
const CURSES = {
  curse: "hit: target stress +1",
  hex: "hit: target gains cursed",
} as const;
type Curse = keyof typeof CURSES;
const withCurses = async (dir: string) => {
  for (const [id, effect] of Object.entries(CURSES)) {
    await ok(
      dir,
      "rules",
      "add",
      id,
      "--roll",
      "1d20+30",
      "--band",
      "32+:hit",
      "--band=-31:miss",
      "--effect",
      effect,
    );
    await ok(dir, "rules", "approve", id);
  }
};
/**
 * The example (the party and Hollis at the inn) with Vask and Ula at the old mill, never met, and
 * Brother Cael there too, shown as "a grey stranger".
 */
const far = async () => {
  const dir = example();
  await ok(dir, "add", "npc", "Vask", "--id", "vask", "--at", "old-mill");
  await ok(dir, "add", "npc", "Ula", "--id", "ula", "--at", "old-mill");
  await ok(
    dir,
    "add",
    "npc",
    "Brother Cael",
    "--id",
    "gs",
    "--at",
    "old-mill",
    "--shown-as",
    "a grey stranger",
  );
  await withCurses(dir);
  await bardoIn(dir, "setup", "done");
  await ok(dir, "session", "start");
  for (const id of ["vask", "ula", "gs", "wren"])
    await ok(dir, "counter", id, "stress", "=0");
  return dir;
};
const REASON = "the abbot's curse reaches out";
const WHY = ["--force", "--reason", REASON];
const cast = (
  dir: string,
  rule: Curse,
  who: string,
  target: string,
  reason = REASON,
) =>
  ok(
    dir,
    "roll",
    "--check",
    rule,
    "--who",
    who,
    "--target",
    target,
    "--force",
    "--reason",
    reason,
  );

describe("P1-1: a hidden name learned after a roll never names the roll's target", () => {
  /** The review's r15: Hollis rolls about the pilgrim at the inn, then, all at the square, about her far. */
  const r15 = async (second: string) => {
    const dir = example();
    await ok(dir, "add", "npc", "Vask", "--id", "vask", "--at", "old-mill");
    await bardoIn(dir, "setup", "done");
    await ok(dir, "session", "start");
    dice.n = 3;
    await ok(
      dir,
      "roll",
      "1d20",
      "--who",
      "hollis",
      "--target",
      "hooded-pilgrim",
      "--reason",
      "does he spot her knife",
    );
    await ok(dir, "move", "wren", "tamsin", "hollis", "--to", "square");
    await ok(
      dir,
      "roll",
      "1d20",
      "--who",
      "hollis",
      "--target",
      second,
      "--force",
      "--reason",
      "does the curse follow",
    );
    return dir;
  };
  const learn = (dir: string) =>
    ok(
      dir,
      "learn",
      "wren",
      "The pilgrim is Sister Ide.",
      "--name",
      "hooded-pilgrim",
    );

  it(
    "the earlier line takes her name, and the far one still names no one (r15)",
    async () => {
      const dir = await r15("hooded-pilgrim");
      const first =
        /hollis rolled 1d20 about (a hooded pilgrim|Sister Ide) = \d+\n/;
      const forced = /\d+ roll: hollis rolled 1d20 = \d+ \[forced\]\n/;
      for (const view of [[], ["--as", "wren"]]) {
        const h = await text(dir, "history", ...view);
        expect(h).toMatch(/about a hooded pilgrim = /);
        expect(h).toMatch(first);
        expect(h).toMatch(forced);
      }
      await learn(dir);
      for (const view of [[], ["--as", "wren"]]) {
        const h = await text(dir, "history", ...view);
        expect(h).toMatch(/hollis rolled 1d20 about Sister Ide = \d+\n/);
        expect(h).toMatch(forced);
        expect(h.match(/about/g)).toHaveLength(1);
      }
      for (const brief of [
        ["brief", "--long"],
        ["brief", "--for", "wren", "--long"],
      ]) {
        const b = await text(dir, ...brief);
        expect(b).not.toMatch(/rolled 1d20 about Sister Ide = \d+ \[forced\]/);
      }
      // the GM's view names her in both
      expect(await text(dir, "history", "--gm")).toMatch(
        /hollis rolled 1d20 about Sister Ide = \d+ \(does the curse follow\)/,
      );
    },
    120_000 * SLOW,
  );

  it(
    "twins: the far roll about her or about Vask read alike, before and after the name (r15b)",
    async () => {
      const [a, b] = [await r15("hooded-pilgrim"), await r15("vask")];
      const words = ["ide", "sister", "pilgrim", "vask"];
      const [va, vb] = [await views(a, words), await views(b, words)];
      for (const [i, v] of va.entries()) expect(vb[i]).toBe(v);
      await learn(a);
      await learn(b);
      const [la, lb] = [await views(a, words), await views(b, words)];
      for (const [i, v] of la.entries()) expect(lb[i]).toBe(v);
    },
    240_000 * SLOW,
  );
});

describe("P2-1: an effect on someone no party member perceives shows no line, and makes no one known", () => {
  for (const rule of Object.keys(CURSES) as Curse[])
    it(
      `twins: a forced ${rule} hits far, never-met Vask or Ula (r10)`,
      async () => {
        const [a, b] = [await far(), await far()];
        for (const [dir, target] of [
          [a, "vask"],
          [b, "ula"],
        ] as const) {
          dice.n = 3;
          const r = await cast(dir, rule, "hollis", target);
          expect(r.data.target).toBeUndefined();
          const fx = r.data.effects as { target: unknown; applied: unknown[] };
          expect(fx.target).toBeNull();
          expect(fx.applied).toEqual([]);
          expect(JSON.stringify(r)).not.toMatch(/vask|ula/i);
        }
        await expectAlike(a, b, ["vask", "ula"]);
        expect(await last(a)).toMatch(
          new RegExp(
            `hollis rolled ${rule} \\(1d20\\+30\\) = \\d+: hit \\[forced\\]$`,
          ),
        );
        expect(await met(a)).toBe("- Hollis\n");
        // the GM's view names him and what the check did
        expect(await last(a, "--gm")).toMatch(/about Vask = \d+: hit; Vask /);
      },
      240_000 * SLOW,
    );

  it(
    "twins: a forced hex hits a far hidden NPC or far, never-met Vask (r10, hidden)",
    async () => {
      const [a, b] = [await far(), await far()];
      for (const [dir, target] of [
        [a, "gs"],
        [b, "vask"],
      ] as const) {
        dice.n = 3;
        await cast(dir, "hex", "hollis", target);
      }
      await expectAlike(a, b, ["stranger", "cael", "vask"]);
      expect(await met(a)).toBe("- Hollis\n");
    },
    240_000 * SLOW,
  );

  it(
    "someone met at the inn, then far, is not named by a check that reaches them (r10, met)",
    async () => {
      const dir = await far();
      await ok(
        dir,
        "move",
        "vask",
        "--to",
        "lantern-inn",
        "--force",
        "--reason",
        "x",
      );
      await ok(dir, "record", "Vask drinks by the fire");
      await ok(dir, "move", "vask", "--to", "square");
      dice.n = 3;
      await cast(dir, "curse", "hollis", "vask");
      expect(await last(dir)).toMatch(
        /hollis rolled curse \(1d20\+30\) = \d+: hit \[forced\]$/,
      );
      expect(await last(dir, "--as", "wren")).not.toMatch(/Vask/);
    },
    120_000 * SLOW,
  );

  it(
    "twins: far Vask or far Ula curses Wren, and the party reads someone (r16)",
    async () => {
      const [a, b] = [await far(), await far()];
      const replies: string[] = [];
      for (const [dir, who] of [
        [a, "vask"],
        [b, "ula"],
      ] as const) {
        dice.n = 3;
        const reply = await text(
          dir,
          "roll",
          "--check",
          "curse",
          "--who",
          who,
          "--target",
          "wren",
          ...WHY,
        );
        expect(reply).toMatch(
          /^curse: r-\d+: someone rolls 1d20\[\d+\] \+30 about Wren = /m,
        );
        expect(reply).not.toMatch(/vask|ula/i);
        replies.push(norm(reply));
        const json = await ok(
          dir,
          "roll",
          "--check",
          "curse",
          "--who",
          who,
          "--target",
          "wren",
          "--force",
          "--reason",
          "again",
          "--label",
          "second",
        );
        expect(json.data.who).toBe("someone");
        expect(JSON.stringify(json)).not.toMatch(/vask|ula/i);
      }
      expect(replies[1]).toBe(replies[0]);
      await expectAlike(a, b, ["vask", "ula"]);
      expect(await text(a, "history", "-n", "2")).toMatch(
        /someone rolled curse \(1d20\+30\) about Wren = \d+: hit; Wren stress 0 to 1 \[forced\]\n/,
      );
      expect(await met(a)).toBe("");
      expect(await text(a, "history", "--gm", "-n", "2")).toMatch(
        /vask rolled curse \(1d20\+30\) about Wren = /,
      );
    },
    240_000 * SLOW,
  );
});

describe("P2-1: a fight's tally counts no hit on someone the party did not perceive", () => {
  it(
    "Hollis's forced jab at Vask, in the fight but far, deals nothing in the party's tally",
    async () => {
      const dir = example();
      await ok(dir, "add", "npc", "Vask", "--id", "vask", "--at", "old-mill");
      await ok(
        dir,
        "rules",
        "add",
        "jab",
        "--roll",
        "1d20+30",
        "--band",
        "32+:hit",
        "--band=-31:miss",
        "--effect",
        "hit: target hp -2",
      );
      await ok(dir, "rules", "approve", "jab");
      await bardoIn(dir, "setup", "done");
      await ok(dir, "session", "start");
      await ok(dir, "counter", "vask", "hp", "=9");
      await ok(
        dir,
        "fight",
        "start",
        "wren",
        "hollis",
        "vask",
        "--order",
        "wren,hollis,vask",
        "--force",
        "--reason",
        "a duel by mirror",
      );
      dice.n = 3;
      await ok(
        dir,
        "roll",
        "--check",
        "jab",
        "--who",
        "hollis",
        "--target",
        "vask",
        ...WHY,
      );
      await ok(dir, "fight", "end");
      expect(await last(dir)).toMatch(/Fight ended after .*1 check: 1 hit$/);
      expect(await last(dir, "--gm")).toMatch(
        /Hollis dealt 2 hp; Vask took 2 hp/,
      );
    },
    60_000 * SLOW,
  );
});

describe("P3-1: the party's re-roll key reads what the line shows", () => {
  it(
    "two forced curses at far Vask, or at far Vask then Ula, are a re-roll alike (r13)",
    async () => {
      const [a, b] = [await far(), await far()];
      const warned: string[] = [];
      for (const [dir, second] of [
        [a, "vask"],
        [b, "ula"],
      ] as const) {
        dice.n = 3;
        await cast(
          dir,
          "curse",
          "hollis",
          "vask",
          "the curse finds the miller",
        );
        const r = await cast(
          dir,
          "curse",
          "hollis",
          second,
          "the curse finds his wife",
        );
        const reroll = r.warnings.find((w) => w.code === "REROLL");
        expect(reroll?.message).toMatch(/--label "<what it is>"/);
        // --target parts no two rolls about someone the party does not perceive
        expect(reroll?.message).not.toMatch(/--target <whom it is about>/);
        warned.push(norm(reroll?.message ?? ""));
      }
      expect(warned[1]).toBe(warned[0]);
      await expectAlike(a, b, ["vask", "ula"]);
      expect(await last(a)).toMatch(/\[REROLL of r-\d+\]$/m);
      expect(await text(b, "check")).toMatch(/REROLL/);
      // the GM's view tells them apart
      expect(await text(b, "check", "--gm")).toMatch(/rerolls 0/);
    },
    240_000 * SLOW,
  );

  it(
    "a hint names --target where the party perceives whom it is about",
    async () => {
      const dir = await far();
      const twice = async () => {
        dice.n = 3;
        return ok(
          dir,
          "roll",
          "1d20",
          "--who",
          "hollis",
          "--target",
          "hooded-pilgrim",
          "--force",
          "--reason",
          "x",
        );
      };
      await twice();
      const r = await twice();
      expect(r.warnings.find((w) => w.code === "REROLL")?.message).toMatch(
        /--target <whom it is about> or a --label/,
      );
    },
    60_000 * SLOW,
  );

  it(
    "unforced checks without effects by far Vask or far Ula about Wren key alike",
    async () => {
      const twin = async () => {
        const dir = await far();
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
        return dir;
      };
      const [a, b] = [await twin(), await twin()];
      for (const [dir, second] of [
        [a, "vask"],
        [b, "ula"],
      ] as const)
        for (const who of ["vask", second]) {
          dice.n = 3;
          await ok(
            dir,
            "roll",
            "--check",
            "spot",
            "--who",
            who,
            "--target",
            "wren",
            "--reason",
            "does she see the watcher",
          );
        }
      expect(await last(a)).toMatch(
        /someone rolled spot \(1d20\) about Wren = \d+: \w+ \(does she see the watcher\) \[REROLL of r-\d+\]$/m,
      );
      await expectAlike(a, b, ["vask", "ula"]);
    },
    240_000 * SLOW,
  );
});

describe("P3-2: the carrier clause speaks of every place where someone in the fight stands", () => {
  it(
    "a thing lying where a combatant stands takes rounds, and leaves the fight when the last one there walks off (r14, c6 and c7)",
    async () => {
      const dir = example();
      await ok(dir, "add", "thing", "Lamp", "--id", "lamp", "--at", "square");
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
      await ok(dir, "move", "wren", "--to", "square");
      await ok(dir, "condition", "lamp", "add", "lit", "--for", "3r");
      await ok(dir, "fight", "turn");
      await ok(dir, "move", "wren", "--to", "lantern-inn");
      expect(await last(dir, "--gm")).toMatch(/Lamp is no longer lit/);
    },
    60_000 * SLOW,
  );
  it("the guide says so, in the rounds sentence and in the Fights section", async () => {
    const guide = await text(example(), "guide", "--all");
    expect(guide).toContain(
      "a thing is no longer at a place where someone in the fight stands, nor carried by someone in it: someone outside the fight carries it away or is given it elsewhere, the one carrying it leaves the fight while standing elsewhere, or the last one in the fight where it lies walks off;",
    );
    expect(guide).toContain(
      "a thing no longer at a place where someone in the fight stands, nor carried by anyone in it",
    );
    expect(guide).not.toContain("a thing is neither at the fight's place");
    expect(guide).not.toContain("a thing no longer at the fight's place");
  });
});

describe("the guide says whom a roll's line names", () => {
  it("--target: only someone a party member perceives as you roll, whatever they knew before or learn after", async () => {
    const guide = await text(example(), "guide", "--all");
    expect(guide).toContain(
      "`--target <id>` names whom the roll is about (its line reads `about <name>` only in the views of characters who perceive them as you roll, named as each view knows them, by their shown-as until it learns their name; in any other view it names no one, nor makes them known, whomever that view met before or learns later, and parts nothing there, so give a `--label` instead;",
    );
    expect(guide).not.toContain("names no one to a view that had not met them");
  });
  it("effects and rollers: only those a party member perceives", async () => {
    const guide = await text(example(), "guide", "--all");
    expect(guide).toContain(
      "A check's line names its roller, its target and the holder of each effect only in the views of characters who perceive them as you roll: an effect on someone none of them perceives shows no line there and makes them known to none of them, and a roller none of them perceives reads `someone`. So a forced check at someone far, or from someone far, tells the party what it did to those they see, and nothing of the rest; their re-roll keys read the line as they see it, so give such a check a `--label` when it is a separate one.",
    );
    expect(guide).toContain(
      "The party learns a condition only when one of them perceives its holder as it comes, goes, ends or comes with a defeat, by `bardo condition` or by a check's effects;",
    );
  });
});
