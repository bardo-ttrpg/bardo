// A command's reply is a player view (docs/perception.md, "Replies"): the party's sight of the
// event it made. A move or journey the party did not go on replies with only the line the party
// read of it, never where anyone went, by what way, or why; --gm-reply replies as the GM's view.
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";
import { SLOW } from "./slow.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
const example = async () => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  await bardoIn(dir, "setup", "done");
  return dir;
};
const run = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  const j = await bardoIn(dir, "history", "-n", "1", "--json");
  expect(j.code).toBe(0);
  return r.stdout + r.stderr;
};

describe("move's and travel's replies are the party's sight of them", () => {
  it(
    "an NPC leaving the party's sight: the reply says they leave, not where to or why",
    async () => {
      const dir = await example();
      const out = await run(
        dir,
        "move",
        "hollis",
        "--to",
        "square",
        "--reason",
        "an errand",
      );
      expect(out).toContain("Hollis leaves.");
      expect(out).not.toMatch(/square|Millbrook|errand/i);
      const json = await bardoIn(dir, "undo");
      expect(json.code).toBe(0);
      const j = await bardoIn(
        dir,
        "move",
        "hollis",
        "--to",
        "square",
        "--reason",
        "an errand",
        "--json",
      );
      expect(j.json?.ok).toBe(true);
      const data = JSON.stringify(j.json?.data);
      expect(data).not.toMatch(/square|Millbrook|errand/i);
      expect(j.json?.data).toMatchObject({ seen: false });
    },
    60_000 * SLOW,
  );

  it(
    "a forced move far from the party: the reply shows nothing of it but the clock",
    async () => {
      const dir = await example();
      await run(dir, "move", "hollis", "--to", "square");
      const out = await run(
        dir,
        "move",
        "hollis",
        "--to",
        "old-mill",
        "--force",
        "--reason",
        "a secret door",
      );
      expect(out).toContain("No party member saw it");
      expect(out).not.toMatch(/Hollis|mill|secret door/i);
      expect(out).toContain("It is now");
    },
    60_000 * SLOW,
  );

  it(
    "a far journey: no route, no legs",
    async () => {
      const dir = await example();
      await run(dir, "move", "hollis", "--to", "square");
      const out = await run(dir, "travel", "hollis", "--to", "ford");
      expect(out).not.toMatch(/leg|Ford|Millbrook/i);
    },
    60_000 * SLOW,
  );

  it(
    "an NPC arriving where the party is: the reply says they arrive, not from where",
    async () => {
      const dir = await example();
      await run(dir, "move", "hollis", "--to", "square");
      const out = await run(dir, "move", "hollis", "--to", "lantern-inn");
      expect(out).toContain("Hollis arrives.");
      expect(out).not.toMatch(/Millbrook|square/i);
    },
    60_000 * SLOW,
  );

  it(
    "a move the party goes on, and any move with --gm-reply, replies in full as before",
    async () => {
      const dir = await example();
      const own = await run(dir, "move", "wren", "--to", "square");
      expect(own).toContain("Wren moved to Millbrook Square (4 min).");
      const gm = await run(
        dir,
        "move",
        "hollis",
        "--to",
        "square",
        "--reason",
        "an errand",
        "--gm-reply",
      );
      expect(gm).toContain("Hollis moved to Millbrook Square (4 min).");
    },
    60_000 * SLOW,
  );
});

// Found by the noninterference property at 40 runs: a timed condition the party never knew of,
// on a thing an NPC carried, ends while a party character carries it. Undo of that time advance
// must not name the thing's file in one twin and not the other.
describe("undo's restored files are named only for changes the party saw", () => {
  it(
    "a condition the party never knew of ends: undo does not name its holder",
    async () => {
      const replies: string[] = [];
      for (const cracked of [false, true]) {
        const dir = await example();
        await run(
          dir,
          "add",
          "thing",
          "Cult Amulet",
          "--id",
          "amulet",
          "--at",
          "hollis",
        );
        if (cracked)
          await run(
            dir,
            "condition",
            "amulet",
            "add",
            "cracked",
            "--for",
            "15m",
          );
        await run(dir, "give", "amulet", "--to", "wren");
        await run(dir, "time", "advance", "15m");
        const r = await bardoIn(dir, "undo", "--json");
        expect(r.code).toBe(0);
        const data = r.json?.data as { files: unknown } | undefined;
        replies.push(JSON.stringify(data?.files));
      }
      expect(replies[1]).toBe(replies[0]);
      expect(replies[1]).not.toContain("Amulet");
    },
    60_000 * SLOW,
  );
});

// Every command's reply is the party's sight of the event it made (docs/perception.md, "Replies"):
// an event no party member perceived replies with nothing but the clock, not even what the GM
// typed; --gm-reply replies in full.
const far = async () => {
  const dir = await example();
  for (const [name, id] of [
    ["Orla", "orla"],
    ["Vask", "vask"],
    ["Bram", "bram"],
  ] as const)
    await run(dir, "add", "npc", name, "--id", id, "--at", "old-mill");
  await run(
    dir,
    "add",
    "thing",
    "Rusty Knife",
    "--id",
    "knife",
    "--at",
    "orla",
  );
  return dir;
};
const NOTHING = /No party member saw it|The party's view shows nothing of it/;
const quiet = (out: string, ...words: RegExp[]) => {
  expect(out).toMatch(NOTHING);
  expect(out).toContain("It is now");
  for (const w of words) expect(out).not.toMatch(w);
};

describe("a far fight's replies show the party nothing of it", () => {
  it(
    "start, turn, join, leave and end: no names, order, rounds or notes; --gm-reply in full",
    async () => {
      const dir = await far();
      const steps = [
        ["fight", "start", "orla", "vask", "--initiative", "d20"],
        ["fight", "turn", "--note", "a feint"],
        ["fight", "join", "bram", "--force", "--reason", "an ambush"],
        ["fight", "leave", "vask", "--reason", "fled in secret"],
        ["fight", "end", "--note", "a draw"],
      ];
      for (const args of steps)
        quiet(
          await run(dir, ...args),
          /Orla|Vask|Bram|Round|Order|Initiative|feint|ambush|secret|draw|fight/i,
        );
      const j = await bardoIn(dir, "fight", "start", "orla", "vask", "--json");
      expect(j.json?.data).toMatchObject({ seen: false, line: null });
      expect(JSON.stringify(j.json)).not.toMatch(/orla|vask/i);
      const gm = [
        ["fight", "turn", "--gm-reply"],
        ["fight", "join", "bram", "--force", "--reason", "x", "--gm-reply"],
        ["fight", "leave", "vask", "--reason", "fled", "--gm-reply"],
        ["fight", "end", "--note", "a draw", "--gm-reply"],
      ];
      expect(await run(dir, ...(gm[0] ?? []))).toContain("Round 1");
      expect(await run(dir, ...(gm[1] ?? []))).toContain(
        "Bram joins the fight.",
      );
      expect(await run(dir, ...(gm[2] ?? []))).toContain(
        "Vask leaves the fight.",
      );
      expect(await run(dir, ...(gm[3] ?? []))).toContain(
        "The fight ends after",
      );
    },
    90_000 * SLOW,
  );

  it(
    "a fight in front of the party replies in full",
    async () => {
      const dir = await example();
      const out = await run(dir, "fight", "start", "wren", "hollis");
      expect(out).toContain("The fight begins.");
      expect(out).toContain("Order: Wren, Hollis");
    },
    60_000 * SLOW,
  );
});

describe("other replies of what no party member perceived", () => {
  it(
    "record, set and give far off: no witnesses, no subject, no change",
    async () => {
      const dir = await far();
      quiet(
        await run(dir, "record", "Orla whispers", "--at", "old-mill"),
        /Orla|Vask|whispers|Witnesses|Mill/i,
      );
      quiet(
        await run(dir, "record", "A pact", "--who", "orla,vask"),
        /Orla|Vask|pact|Witnesses/i,
      );
      quiet(
        await run(dir, "set", "orla", "mood=angry", "--reason", "plotting"),
        /Orla|Vask|mood|angry|plotting|Seen by/i,
      );
      // a no-op tells the party nothing either: not even that the value was already so
      quiet(
        await run(dir, "set", "orla", "mood=angry"),
        /Orla|Unchanged|mood/i,
      );
      quiet(
        await run(dir, "give", "knife", "--to", "vask", "--reason", "payment"),
        /Knife|Vask|Orla|payment|Seen by/i,
      );
      expect(
        await run(dir, "give", "knife", "--to", "orla", "--gm-reply"),
      ).toContain("Rusty Knife [knife] went to Orla.");
      // set --gm and record --gm still reply as the GM's: nobody sees those anyway
      expect(await run(dir, "record", "A plan", "--gm")).toContain("(GM only)");
    },
    90_000 * SLOW,
  );

  it(
    "what an NPC learns, is told or doubts: no claim, not even that they knew it",
    async () => {
      const dir = await far();
      quiet(
        await run(dir, "learn", "orla", "the bell is cursed"),
        /orla|bell|cursed|k_/i,
      );
      quiet(
        await run(dir, "learn", "orla", "the bell is cursed"),
        /orla|already|ALREADY_KNOWN|k_/i,
      );
      const gm = await run(dir, "learn", "orla", "vask is a spy", "--gm-reply");
      expect(gm).toMatch(
        /orla learned \(observed\) \[k_[0-9a-f]+\]: vask is a spy/,
      );
      quiet(
        await run(dir, "tell", "orla", "vask", "--about", "orla"),
        /Orla|Vask|told|bell/i,
      );
      quiet(
        await run(dir, "tell", "orla", "vask", "--about", "orla"),
        /Orla|Vask|nothing new/i,
      );
      quiet(await run(dir, "distrust", "vask", "orla"), /vask|orla|doubt/i);
      expect(await run(dir, "learn", "wren", "the mill is quiet")).toMatch(
        /wren learned \(observed\) \[k_[0-9a-f]+\]: the mill is quiet/,
      );
    },
    90_000 * SLOW,
  );

  it(
    "an NPC's counter, and a far condition: the fixed pointer, no value; --gm-reply in full",
    async () => {
      const dir = await far();
      for (const change of ["=5", "-1", "-10"]) {
        const out = await run(dir, "counter", "hollis", "hp", change);
        quiet(out, /Hollis: hp|-10|=5|-1\b|0 or below:/);
        expect(out).toContain("bardo scene --gm --as hollis");
      }
      expect(
        await run(dir, "counter", "hollis", "hp", "-1", "--gm-reply"),
      ).toContain("Hollis: hp -6 -> -7");
      quiet(
        await run(dir, "condition", "orla", "add", "angry", "--for", "10m"),
        /Orla|angry|10m/i,
      );
      expect(
        await run(dir, "condition", "orla", "add", "tired", "--gm-reply"),
      ).toContain("Orla");
      expect(await run(dir, "counter", "wren", "hp", "-1")).toContain(
        "Wren: hp 8 -> 7",
      );
    },
    90_000 * SLOW,
  );
});

describe("a table roll's reply is the party's line of it", () => {
  it(
    "by an NPC: no GM's reason in front of the party, nothing far off; --gm in full",
    async () => {
      const dir = await far();
      await run(
        dir,
        "table",
        "add",
        "omens",
        "--name",
        "Omens",
        "--entry",
        "a crow on the sill",
        "--entry",
        "a cold draught",
      );
      const near = await run(
        dir,
        "table",
        "roll",
        "omens",
        "--who",
        "hollis",
        "--reason",
        "the cult's omen",
      );
      expect(near).toContain("Omens:");
      expect(near).not.toContain("cult");
      quiet(
        await run(
          dir,
          "table",
          "roll",
          "omens",
          "--who",
          "orla",
          "--reason",
          "the cult's omen",
        ),
        /Omens|cult|→/,
      );
      const gm = await run(
        dir,
        "table",
        "roll",
        "omens",
        "--who",
        "hollis",
        "--reason",
        "the cult's omen",
        "--gm",
      );
      expect(gm).toContain("the cult's omen");
      // a party character's reason is the party's, and the GM's open dice are the table's
      expect(
        await run(
          dir,
          "table",
          "roll",
          "omens",
          "--who",
          "wren",
          "--reason",
          "a sign",
        ),
      ).toContain("(a sign)");
      expect(
        await run(dir, "table", "roll", "omens", "--reason", "the weather"),
      ).toContain("(the weather)");
    },
    90_000 * SLOW,
  );
});
