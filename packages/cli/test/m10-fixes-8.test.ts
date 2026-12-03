// The findings of the review of the seventh M10 fix round, each pinned. One rule says who perceives
// what (core world/perception.ts), and every path asks it: a meeting, a far fight, a re-roll's key,
// an NPC's roll in front of the party, a modifier's reason and time an unseen journey spent.
import { readFileSync, writeFileSync } from "node:fs";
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
/** Only what must differ between twins: event and roll numbers. */
const norm = (s: string) =>
  s
    .replace(/"revision":\d+/g, '"revision":#')
    .replace(/"ts":"[^"]*"/g, '"ts":"#"')
    .replace(/"(undid|seq|undoes|sinceEvent|started)":\d+/g, '"$1":#')
    .replace(/\b(ev|r)-\d+/g, "$1-#")
    .replace(/\bevent \d+/g, "event #")
    .replace(/^(- )?\d+ /gm, "$1# ")
    .replace(/\bk_[0-9a-f]+/g, "k_#")
    .replace(/"events":\d+,"rolls":\d+,"voided":\d+/g, '"events":#')
    .replace(/\bevents \d+, rolls \d+, voided \d+/g, "events #");

/** Every player view, in text and --json, and searches for the words the twins differ in. */
const PLAYER_VIEWS = [
  ["history", "-n", "300"],
  ["history", "-n", "300", "--as", "wren"],
  ["history", "-n", "300", "--as", "tamsin"],
  ["scene"],
  ["scene", "--as", "wren"],
  ["scene", "--as", "tamsin"],
  ["check"],
  ["fight"],
  ["brief"],
  ["brief", "--long"],
  ["brief", "--for", "tamsin", "--long"],
  ["session", "draft"],
  ["search", "glowing"],
  ["search", "amulet"],
  ["search", "charm"],
  ["search", "orla"],
  ["search", "grudge"],
  ["search", "insult"],
  ["search", "blessing"],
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
};

describe("P1-1: meeting someone never teaches the state of a thing they carry", () => {
  // the review's p1-metcarried.sh: the amulet in Hollis's pack glows for 30m in twin A alone; Wren
  // walks out and back in, Hollis hands her the amulet, and 30 minutes pass
  const walkIn = async (glow: boolean) => {
    const dir = example();
    await ok(
      dir,
      "add",
      "thing",
      "Cult Amulet",
      "--id",
      "amulet",
      "--at",
      "hollis",
    );
    await bardoIn(dir, "setup", "done");
    if (glow)
      await ok(dir, "condition", "amulet", "add", "glowing", "--for", "30m");
    await ok(dir, "travel", "wren", "--to", "square");
    await ok(dir, "travel", "wren", "--to", "lantern-inn");
    await ok(dir, "give", "amulet", "--to", "wren");
    return dir;
  };
  it("the walk-in twins: every player view reads alike, after the give and after the glow ends", async () => {
    const a = await walkIn(true);
    const b = await walkIn(false);
    await expectAlike(a, b);
    await ok(a, "time", "advance", "30m");
    await ok(b, "time", "advance", "30m");
    await expectAlike(a, b);
    expect(await text(a, "history", "-n", "1")).not.toContain("glowing");
  });
  it("after the give, a removal reads alike to Wren, who walked in, and to Tamsin, who stayed", async () => {
    const dir = await walkIn(true);
    await ok(dir, "condition", "amulet", "remove", "glowing");
    for (const view of [[], ["--as", "wren"], ["--as", "tamsin"]])
      expect(await text(dir, "history", "-n", "1", ...view)).toMatch(
        /Cult Amulet is not glowing/,
      );
  });
  // the review's p1-metcarried-arrive.sh: Orla, far off, carries a charm that glows in twin A alone;
  // she travels to the inn, hands it to Wren, and an hour passes
  const arrive = async (glow: boolean) => {
    const dir = example();
    await ok(dir, "add", "npc", "Orla", "--id", "orla", "--at", "old-mill");
    await ok(
      dir,
      "add",
      "thing",
      "Bone Charm",
      "--id",
      "charm",
      "--at",
      "orla",
    );
    await bardoIn(dir, "setup", "done");
    if (glow)
      await ok(dir, "condition", "charm", "add", "glowing", "--for", "60m");
    await ok(dir, "travel", "orla", "--to", "lantern-inn");
    await ok(dir, "give", "charm", "--to", "wren");
    await ok(dir, "time", "advance", "60m");
    return dir;
  };
  it("the arrival twins: every player view reads alike", async () => {
    await expectAlike(await arrive(true), await arrive(false));
  });
  it("what a party character carries is met as before: Wren, walking in, meets Tamsin's lit lantern", async () => {
    const dir = example();
    await ok(
      dir,
      "add",
      "thing",
      "Lantern",
      "--id",
      "lantern",
      "--at",
      "tamsin",
    );
    await bardoIn(dir, "setup", "done");
    await ok(dir, "travel", "wren", "--to", "square");
    await ok(dir, "condition", "lantern", "add", "lit");
    await ok(dir, "travel", "wren", "--to", "lantern-inn");
    await ok(dir, "condition", "lantern", "remove", "lit");
    expect(await text(dir, "history", "-n", "1", "--as", "wren")).toMatch(
      /Lantern is no longer lit/,
    );
  });
});

describe("P1-2: a fight no party member is in or stands at reads as no fight", () => {
  // the review's p1-farfight.sh: Orla and a scarred man fight at the old mill; the party is at the inn
  const far = async (fight: boolean) => {
    const dir = example();
    await ok(dir, "add", "npc", "Orla", "--id", "orla", "--at", "old-mill");
    await ok(
      dir,
      "add",
      "npc",
      "Vask",
      "--id",
      "scar",
      "--at",
      "old-mill",
      "--shown-as",
      "a scarred man",
    );
    await bardoIn(dir, "setup", "done");
    if (fight)
      await ok(dir, "fight", "start", "orla", "scar", "--order", "orla,scar");
    return dir;
  };
  it(
    "the review's repro: every player view, the fight's and the brief's too, reads as when none runs",
    async () => {
      const a = await far(true);
      const b = await far(false);
      await expectAlike(a, b);
      await ok(a, "fight", "turn");
      await expectAlike(a, b);
      await ok(a, "fight", "leave", "scar", "--reason", "fled to the cult");
      await expectAlike(a, b);
      await ok(a, "fight", "end");
      await expectAlike(a, b);
    },
    30_000 * SLOW,
  ); // four comparisons of every player view: about 100 commands
  it("the party's fight view is NO_FIGHT, its brief has no fight; the GM's shows it", async () => {
    const dir = await far(true);
    const r = await bardoIn(dir, "fight", "--json");
    expect(r.json?.ok).toBe(false);
    expect(JSON.stringify(r.json)).toContain("NO_FIGHT");
    expect(await text(dir, "brief", "--long")).not.toContain("The fight");
    expect(await text(dir, "fight", "--gm")).toContain("Order: Orla, Vask");
    expect(await text(dir, "brief", "--gm", "--long")).toContain("The fight");
  });
  it("a refusal the one-fight rule forces says a fight runs, and names no one, no place and no order", async () => {
    const dir = await far(true);
    const r = await bardoIn(dir, "fight", "start", "wren", "hollis", "--json");
    expect(r.code).not.toBe(0);
    const said = JSON.stringify(r.json);
    expect(said).toContain("FIGHT_ACTIVE");
    expect(said).not.toMatch(/orla|scar|Vask|mill|order|event \d/i);
  });
  it("a party member standing where the fight is sees it, and its start in history", async () => {
    const dir = example();
    await bardoIn(dir, "setup", "done");
    await ok(
      dir,
      "fight",
      "start",
      "hollis",
      "hooded-pilgrim",
      "--order",
      "hollis,hooded-pilgrim",
    );
    for (const view of [[], ["--as", "tamsin"]]) {
      expect(await text(dir, "history", "-n", "1", ...view)).toContain(
        "Fight started",
      );
    }
    expect(await text(dir, "fight")).toMatch(/^Round 1: Hollis's turn\./);
    await ok(dir, "travel", "wren", "tamsin", "--to", "square");
    const r = await bardoIn(dir, "fight");
    expect(r.stdout + r.stderr).toContain("No fight is running.");
  });
  it("the guide says never to show those refusals", async () => {
    const guide = await text(example(), "guide", "--all");
    expect(guide).toContain(
      "A fight none of the party is in or stands at is no fight in their views",
    );
    expect(guide).toMatch(/`FIGHT_ACTIVE`[^\n]*never show/);
  });
});

/** Whether a reply, or check's report, warns REROLL. */
const warned = (o: {
  data: Record<string, unknown>;
  warnings: { code: string }[];
}) =>
  [
    ...o.warnings,
    ...((o.data.warnings as { code: string }[] | undefined) ?? []),
  ].some((w) => w.code === "REROLL");

describe("P2-1: a player view keys a re-roll only on what it shows of the rolls", () => {
  // the review's p2-reasonkey.sh: Hollis and the pilgrim struggle twice in front of the party; the
  // GM's notes match in twin A and differ in twin B, and no player view shows either note
  const twin = async (second: string) => {
    const dir = example();
    await bardoIn(dir, "rules", "approve", "struggle");
    await bardoIn(dir, "setup", "done");
    await ok(
      dir,
      "roll",
      "--check",
      "struggle",
      "--who",
      "hollis",
      "--vs",
      "hooded-pilgrim",
      "--reason",
      "old grudge",
    );
    await ok(
      dir,
      "roll",
      "--check",
      "struggle",
      "--who",
      "hollis",
      "--vs",
      "hooded-pilgrim",
      "--reason",
      second,
    );
    return dir;
  };
  it("the review's twins read alike in every player view, the REROLL mark and check's count included", async () => {
    const a = await twin("old grudge");
    const b = await twin("a fresh insult");
    await expectAlike(a, b);
  });
  it("both are a re-roll to the party, whatever the notes; check --gm keeps the GM's full key", async () => {
    const a = await twin("old grudge");
    const b = await twin("a fresh insult");
    for (const dir of [a, b]) expect(warned(await ok(dir, "check"))).toBe(true);
    expect(warned(await ok(a, "check", "--gm"))).toBe(true);
    expect(warned(await ok(b, "check", "--gm"))).toBe(false);
  });
  it("the reason still keys a roll whose event is about a party character, which the party sees", async () => {
    const dir = example();
    await bardoIn(dir, "rules", "approve", "struggle");
    await bardoIn(dir, "setup", "done");
    await ok(
      dir,
      "roll",
      "--check",
      "struggle",
      "--who",
      "wren",
      "--vs",
      "hollis",
      "--reason",
      "shove past",
    );
    const second = await ok(
      dir,
      "roll",
      "--check",
      "struggle",
      "--who",
      "wren",
      "--vs",
      "hollis",
      "--reason",
      "trip him",
    );
    expect(warned(second)).toBe(false);
    expect(warned(await ok(dir, "check"))).toBe(false);
  });
});

describe("P2-2: an NPC's plain roll in front of the party is theirs to see, and its repeat is flagged", () => {
  // the review's p2-npcplainroll.sh: the pilgrim, with the party, rolls the same attack twice
  const twice = async (at: string | null) => {
    const dir = example();
    if (at)
      await ok(
        dir,
        "add",
        "npc",
        "Orla",
        "--id",
        "orla",
        "--at",
        at,
        "--counter",
        "GRIT=1",
      );
    await bardoIn(dir, "setup", "done");
    const who = at ? "orla" : "hooded-pilgrim";
    await ok(dir, "roll", "2d6+GRIT", "--who", who, "--reason", "stab Wren");
    const second = await ok(
      dir,
      "roll",
      "2d6+GRIT",
      "--who",
      who,
      "--reason",
      "stab Wren",
    );
    return { dir, second };
  };
  it("the second reply warns REROLL, and so does the party's check; history shows both rolls, not the reason", async () => {
    const { dir, second } = await twice(null);
    expect(warned(second)).toBe(true);
    expect(warned(await ok(dir, "check"))).toBe(true);
    const h = await text(dir, "history");
    expect(h.match(/hooded-pilgrim rolled 2d6\+GRIT/g)?.length).toBe(2);
    expect(h).not.toContain("stab");
  });
  it("far from the party, it stays unseen and unweighed: only check --gm flags it", async () => {
    const { dir, second } = await twice("old-mill");
    expect(warned(second)).toBe(false);
    expect(warned(await ok(dir, "check"))).toBe(false);
    expect(warned(await ok(dir, "check", "--gm"))).toBe(true);
    expect(await text(dir, "history")).toBe("No events yet.\n");
  });
});

describe("P2-2: an NPC's plain roll written before who saw it was recorded", () => {
  it("keeps last round's reading: unseen and unweighed in the party's views", async () => {
    const dir = example();
    for (let i = 0; i < 2; i++)
      await ok(
        dir,
        "roll",
        "2d6+GRIT",
        "--who",
        "hooded-pilgrim",
        "--reason",
        "stab Wren",
      );
    const file = join(dir, ".bardo/events.jsonl");
    writeFileSync(
      file,
      readFileSync(file, "utf8")
        .replace(/,"seen":\[[^\]]*\]/g, "")
        // and no sights, which that log never stored
        .split("\n")
        .map((l) => {
          if (!l.trim()) return l;
          const { sights: _, ...e } = JSON.parse(l);
          return JSON.stringify(e);
        })
        .join("\n"),
    );
    expect(await text(dir, "check")).toContain("rerolls 0");
    expect(await text(dir, "history")).not.toContain("hooded-pilgrim rolled");
    expect(warned(await ok(dir, "check", "--gm"))).toBe(true);
  });
  it("the guide says a roll in front of the party is keyed on what they see", async () => {
    expect(await text(example(), "guide", "--all")).toContain(
      "their views key it on who rolled, the check or the dice and the sides, never on your `--reason`",
    );
  });
});

describe("P3-1: the guide says hand damage to an NPC parts nothing for the party", () => {
  it("in the combat section, with what to do instead", async () => {
    expect(await text(example(), "guide", "--all")).toContain(
      'Damage applied by hand to an NPC (`bardo counter`) is invisible to the party, so the same check made again reads as a re-roll to them: prefer a rule\'s effects, or `bardo record` what the hit did before the next check, or give the next check a `--label` the party sees (`--label "second exchange"`). A new `--reason` is not enough for a check between NPCs: the party never sees your reason.',
    );
  });
});

describe("P3-2: a modifier's reason on a check about no party character is the GM's note", () => {
  const shove = async (who: string, vs: string) => {
    const dir = example();
    await ok(
      dir,
      "rules",
      "add",
      "shove",
      "--roll",
      "2d6+GRIT",
      "--band",
      "10+:prevail",
      "--band=-9:falter",
      "--tie",
      "defender",
      "--modifiers=-2..+2",
    );
    await ok(dir, "rules", "approve", "shove");
    await ok(
      dir,
      "roll",
      "--check",
      "shove",
      "--who",
      who,
      "--vs",
      vs,
      "--mod=+2",
      "--mod-reason",
      "the cult's blessing",
      "--reason",
      "old grudge",
    );
    return dir;
  };
  it("the review's repro: the party's line keeps the modifier, not its reason, and search finds nothing", async () => {
    const dir = await shove("hollis", "hooded-pilgrim");
    for (const view of [[], ["--as", "wren"]]) {
      const h = await text(dir, "history", "-n", "1", ...view);
      expect(h).toMatch(/hollis wins \(\+2\)$|hooded-pilgrim wins \(\+2\)$/m);
      expect(h).not.toMatch(/blessing|grudge/);
    }
    expect(await text(dir, "search", "blessing")).toBe("Nothing found.\n");
    expect(await text(dir, "history", "--gm", "-n", "1")).toContain(
      "(+2 the cult's blessing)",
    );
  });
  it("twins whose modifier reasons differ read alike", async () => {
    const twin = async (why: string) => {
      const dir = example();
      await ok(
        dir,
        "rules",
        "add",
        "shove",
        "--roll",
        "2d6+GRIT",
        "--band",
        "10+:prevail",
        "--band=-9:falter",
        "--tie",
        "defender",
        "--modifiers=-2..+2",
      );
      await ok(dir, "rules", "approve", "shove");
      await ok(
        dir,
        "roll",
        "--check",
        "shove",
        "--who",
        "hollis",
        "--vs",
        "hooded-pilgrim",
        "--mod=+2",
        "--mod-reason",
        why,
      );
      return dir;
    };
    await expectAlike(
      await twin("the cult's blessing"),
      await twin("a fresh insult"),
    );
  });
  it("a check about a party character keeps it", async () => {
    const dir = await shove("wren", "hollis");
    expect(await text(dir, "history", "-n", "1")).toContain(
      "(+2 the cult's blessing)",
    );
  });
});

describe("P3-3: time an unseen journey spends reads as time advance to the party (m10-fixes-9 P1-1)", () => {
  // the review's p3-farclock.sh: Tamsin is dazed for 15m; Orla walks from the old mill to the ford
  const far = async () => {
    const dir = example();
    await ok(dir, "add", "npc", "Orla", "--id", "orla", "--at", "old-mill");
    await bardoIn(dir, "setup", "done");
    await ok(dir, "condition", "tamsin", "add", "dazed", "--for", "15m");
    await ok(dir, "travel", "orla", "--to", "ford");
    return dir;
  };
  it("the party's line says time passed and what ended in front of them, and nothing of the journey", async () => {
    const dir = await far();
    for (const view of [[], ["--as", "wren"], ["--as", "tamsin"]]) {
      const h = await text(dir, "history", "-n", "1", ...view);
      expect(h).toMatch(
        /^\d+ time: Time passed: 20m, to [^\n]*; Tamsin is no longer dazed$/m,
      );
      expect(h).not.toMatch(/Orla|Ford|Mill|leg|travel/);
    }
    expect(await text(dir, "history", "--gm", "-n", "1")).toContain(
      "Orla travelled from The Old Mill to Millbrook Ford",
    );
  });
  it("a forced move spends no time and shows nothing", async () => {
    const dir = example();
    await ok(dir, "add", "npc", "Orla", "--id", "orla", "--at", "old-mill");
    await bardoIn(dir, "setup", "done");
    await ok(dir, "move", "orla", "--to", "ford", "--force", "--reason", "x");
    expect(await text(dir, "history")).toBe("No events yet.\n");
  });
  it("the guide says moving an NPC runs everyone's clock", async () => {
    expect(await text(example(), "guide", "--all")).toContain(
      "Moving or sending an NPC runs the one clock for everyone: where no party member sees it, the party's views read it exactly as `bardo time advance` of the same span (`Time passed: 20m, to …`), with what ended in front of them, and so does a round of a fight they do not see. To move someone off-screen without spending the party's time, use `move --force --reason`.",
    );
  });
});
