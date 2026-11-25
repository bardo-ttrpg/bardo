// The findings of the review of the ninth M10 fix round, each pinned. The GM's reason on a forced
// fight start or join about no party character is the GM's note; a player view counts only the
// rounds and turns it was shown; a duration in rounds needs a fight its holder takes part in.
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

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
const refused = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args, "--json");
  expect(r.json?.ok, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(false);
  return r.json as unknown as {
    error: { code: string; message: string; hint?: string };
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
    .replace(/\b(event|Undid event) \d+/g, "$1 #")
    .replace(/^(- )?\d+ /gm, "$1# ")
    .replace(/\bk_[0-9a-f]+/g, "k_#")
    .replace(/"events":\d+,"rolls":\d+,"voided":\d+/g, '"events":#')
    .replace(/\bevents \d+, rolls \d+, voided \d+/g, "events #");

/** Every player view, in text and --json, and searches for the words the twins differ in. */
const PLAYER_VIEWS = [
  ["history", "-n", "300"],
  ["history", "-n", "300", "--as", "wren"],
  ["history", "-n", "300", "--as", "tamsin"],
  ["history", "--rolls", "-n", "300"],
  ["scene"],
  ["scene", "--as", "wren"],
  ["scene", "--as", "tamsin"],
  ["check"],
  ["fight"],
  ["brief"],
  ["brief", "--long"],
  ["brief", "--for", "tamsin", "--long"],
  ["session", "draft"],
  ["search", "orla"],
  ["search", "vask"],
  ["search", "abbot"],
  ["search", "blade"],
  ["search", "knife"],
  ["search", "forced"],
  ["search", "round"],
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

/** Orla and Vask at the old mill, far from the party at the inn. */
const millFolk = async () => {
  const dir = example();
  await ok(dir, "add", "npc", "Orla", "--id", "orla", "--at", "old-mill");
  await ok(dir, "add", "npc", "Vask", "--id", "vask", "--at", "old-mill");
  await bardoIn(dir, "setup", "done");
  await ok(dir, "session", "start");
  return dir;
};

describe("P1-1: the GM's reason on a forced fight start or join about no party character is the GM's note", () => {
  it("a forced join of an NPC reads [forced] and no reason, in every player view and search", async () => {
    // the review's j1-forced-reason.sh: Vask brought in from the old mill by story fiat
    const twin = async (reason: string) => {
      const dir = await millFolk();
      await ok(
        dir,
        "fight",
        "start",
        "wren",
        "hollis",
        "--order",
        "wren,hollis",
      );
      await ok(dir, "fight", "join", "vask", "--force", "--reason", reason);
      return dir;
    };
    const a = await twin("the abbot's second blade");
    const b = await twin("a hired knife from the ford");
    await expectAlike(a, b);
    for (const view of [[], ["--as", "wren"], ["--as", "tamsin"]])
      expect(await text(a, "history", "-n", "1", ...view)).toMatch(
        /^\d+ fight: \[forced\] Vask joined the fight$/m,
      );
    expect(await text(a, "search", "abbot")).not.toMatch(/abbot/);
    // the GM keeps the note
    expect(await text(a, "history", "--gm", "-n", "1")).toMatch(
      /\[forced: the abbot's second blade\] Vask joined the fight/,
    );
    // and the undo's reply reads the line as the view showed it
    const [ua, ub] = [await text(a, "undo"), await text(b, "undo")];
    expect(norm(ua)).toBe(norm(ub));
    expect(ua).toMatch(/\[forced\] Vask joined the fight/);
    await expectAlike(a, b);
  }, 120_000);
  it("a forced start of NPCs alone in front of the party reads [forced] and no reason", async () => {
    const twin = async (reason: string) => {
      const dir = await millFolk();
      await ok(
        dir,
        "fight",
        "start",
        "hollis",
        "orla",
        "--force",
        "--reason",
        reason,
      );
      return dir;
    };
    const a = await twin("the abbot sent Orla");
    const b = await twin("a knife for hire from the ford");
    await expectAlike(a, b);
    expect(await text(a, "history", "-n", "1")).toMatch(
      /^\d+ fight: \[forced\] Fight started: Hollis, Orla\. Round 1: Hollis's turn$/m,
    );
    expect(await text(a, "history", "--gm", "-n", "1")).toMatch(
      /\[forced: the abbot sent Orla\]/,
    );
  }, 120_000);
  it("a forced start with a party character in it keeps the reason, as every event about the party does", async () => {
    const dir = await millFolk();
    await ok(
      dir,
      "fight",
      "start",
      "wren",
      "orla",
      "--force",
      "--reason",
      "Orla's ambush",
    );
    expect(await text(dir, "history", "-n", "1")).toMatch(
      /\[forced: Orla's ambush\] Fight started: Wren, Orla/,
    );
  });
});

describe("P3-4: a --reason without --force is recorded as move's and give's are", () => {
  it("fight join --reason is the GM's note for an NPC and the party's for a party character", async () => {
    // the review's j2-join-reason.sh
    const dir = await millFolk();
    await ok(dir, "fight", "start", "wren", "hollis", "--order", "wren,hollis");
    await ok(dir, "fight", "leave", "hollis");
    const r = await ok(
      dir,
      "fight",
      "join",
      "hollis",
      "--reason",
      "drawn in by the noise",
    );
    expect(JSON.stringify(r.data)).not.toMatch(/drawn in/);
    expect(await text(dir, "history", "--gm", "-n", "1")).toMatch(
      /^\d+ fight: Hollis joined the fight \(drawn in by the noise\)$/m,
    );
    for (const view of [[], ["--as", "wren"], ["--as", "tamsin"]])
      expect(await text(dir, "history", "-n", "1", ...view)).toMatch(
        /^\d+ fight: Hollis joined the fight$/m,
      );
    await ok(
      dir,
      "fight",
      "join",
      "tamsin",
      "--reason",
      "she hears Wren shout",
    );
    expect(await text(dir, "history", "-n", "1")).toMatch(
      /^\d+ fight: Tamsin joined the fight \(she hears Wren shout\)$/m,
    );
  });
  it("fight start --reason without --force is kept the same way", async () => {
    const dir = await millFolk();
    await ok(
      dir,
      "fight",
      "start",
      "wren",
      "hollis",
      "--order",
      "wren,hollis",
      "--reason",
      "a spilled drink",
    );
    expect(await text(dir, "history", "-n", "1")).toMatch(
      /^\d+ fight: Fight started: Wren, Hollis\. Round 1: Wren's turn \(a spilled drink\)$/m,
    );
    const npcs = await millFolk();
    await ok(
      npcs,
      "fight",
      "start",
      "hollis",
      "hooded-pilgrim",
      "--reason",
      "an old grudge",
    );
    expect(await text(npcs, "history", "--gm", "-n", "1")).toMatch(
      /\(an old grudge\)/,
    );
    expect(await text(npcs, "history", "-n", "1")).not.toMatch(/grudge/);
  });
});

describe("the guide says what a reason shows", () => {
  it("a forced start or join about NPCs, and the time advance's reason", async () => {
    const guide = await text(example(), "guide");
    expect(guide).toContain(
      "a `fight start` of NPCs alone, a `fight join` or `fight leave` of an NPC, a `give`, a `move`) is your note: no player view shows it, and a forced one reads `[forced]`.",
    );
    expect(guide).toContain(
      "The reason is what fills the party's own time, and every player view shows it",
    );
    expect(guide).toContain("join [--side] [--reason] [--force --reason]");
  });
});
