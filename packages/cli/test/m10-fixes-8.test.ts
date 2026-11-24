// The findings of the review of the seventh M10 fix round, each pinned. One rule says who perceives
// what (core world/perception.ts), and every path asks it: a meeting, a far fight, a re-roll's key,
// an NPC's roll in front of the party, a modifier's reason and time an unseen journey spent.
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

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
