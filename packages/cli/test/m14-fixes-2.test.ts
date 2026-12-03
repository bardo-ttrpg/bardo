// Review m14-explore round 2: each repro, as a failing test first.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";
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
const campaign = async () => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  await ok(dir, "module", "on", "exploration");
  await ok(dir, "setup", "done");
  return dir;
};
const norm = (t: string) =>
  t
    .replace(/"revision":\d+/g, "")
    .replace(/"ts":"[^"]*"/g, "")
    .replace(/"(seq|sinceEvent|undoes)":\d+/g, '"$1":N')
    .replace(/\bev-\d+/g, "ev-N")
    .replace(/\bk_[0-9a-f]+/g, "k_#")
    .replace(/^(\s*)\d+ (?=[a-z])/gm, "$1N ");
const VIEWS = [
  ["scene"],
  ["time"],
  ["history", "-n", "100"],
  ["history", "--as", "wren"],
  ["search", "cellar"],
  ["brief", "--long"],
  ["map"],
  ["map", "--as", "tamsin"],
  ["map", "--svg", "twin.svg"],
  ["route", "wren", "tamsin", "--to", "old-mill"],
];
const views = async (dir: string) => {
  const out: string[] = [];
  for (const v of VIEWS)
    for (const json of [[], ["--json"]])
      out.push(
        `$ ${v.join(" ")}\n${norm((await bardoIn(dir, ...v, ...json)).stdout)}`,
      );
  out.push(readFileSync(join(dir, "twin.svg"), "utf8"));
  return out;
};
const claimOf = (dir: string, who: string) =>
  /<!-- k:(\S+) observed/.exec(
    readFileSync(join(dir, "knowledge", `${who}.md`), "utf8"),
  )?.[1] ?? "";

describe("review m14-explore round 2", () => {
  it(
    "P2-1: an NPC on a far way a --gm change hid runs the same clock, and every party view reads alike",
    async () => {
      const twin = async (hide: boolean) => {
        const dir = await campaign();
        await ok(dir, "time", "schedule", "The bell tolls.", "--in", "10m");
        await ok(
          dir,
          "move",
          "hollis",
          "--to",
          "old-mill",
          "--force",
          "--reason",
          "x",
        );
        if (hide)
          await ok(dir, "exit", "old-mill", "ford", "--minutes", "20", "--gm");
        const r = await ok(dir, "move", "hollis", "--to", "ford");
        return { dir, reply: norm(r.stdout) };
      };
      const [a, b] = [await twin(false), await twin(true)];
      expect(b.reply).toBe(a.reply);
      expect(b.reply).toContain("Time passed: 20m");
      expect(await views(b.dir)).toEqual(await views(a.dir));
    },
    120_000 * SLOW,
  );

  it(
    "P2-2: a discovery the party forgot is off its map, as off its scene and route",
    async () => {
      const twin = async (found: boolean) => {
        const dir = await campaign();
        await ok(
          dir,
          "add",
          "place",
          "The Cellar",
          "--gm",
          "--exit",
          "lantern-inn:2",
        );
        await ok(dir, "exit", "lantern-inn", "the-cellar", "--minutes", "2");
        if (found) {
          await ok(dir, "discover", "the-cellar", "--by", "wren");
          await ok(dir, "move", "wren", "tamsin", "--to", "square");
          for (const who of ["wren", "tamsin"])
            await ok(dir, "learn", who, "--forget", claimOf(dir, who));
          await ok(dir, "move", "wren", "tamsin", "--to", "lantern-inn");
        } else {
          await ok(dir, "move", "wren", "tamsin", "--to", "square");
          await ok(dir, "move", "wren", "tamsin", "--to", "lantern-inn");
        }
        return dir;
      };
      const [a, b] = [await twin(false), await twin(true)];
      for (const v of [["map"], ["map", "--svg", "twin.svg"], ["scene"]]) {
        const [ra, rb] = [await bardoIn(a, ...v), await bardoIn(b, ...v)];
        expect(rb.stdout, v.join(" ")).toBe(ra.stdout);
      }
      expect(readFileSync(join(b, "twin.svg"), "utf8")).toBe(
        readFileSync(join(a, "twin.svg"), "utf8"),
      );
    },
    120_000 * SLOW,
  );

  it(
    "P2-3: the party's route plans over the party's map, never a far way it did not see; the GM's over the world",
    async () => {
      const twin = async (shortcut: boolean) => {
        const dir = await campaign();
        if (shortcut)
          await ok(dir, "exit", "square", "old-mill", "--minutes", "1");
        return dir;
      };
      const [a, b] = [await twin(false), await twin(true)];
      expect(await views(b)).toEqual(await views(a));
      expect(
        (await ok(b, "route", "wren", "tamsin", "--to", "old-mill", "--gm"))
          .stdout,
      ).toContain("Millbrook Square to The Old Mill, 1 min");
    },
    120_000 * SLOW,
  );

  it(
    "P3-1: a place passed in the middle of a journey is not visited; its start and end are",
    async () => {
      const dir = await campaign();
      await ok(dir, "travel", "wren", "tamsin", "--to", "old-mill");
      const map = (await ok(dir, "map")).stdout;
      expect(map).toContain("- Millbrook Square [square] (not visited)");
      expect(map).toMatch(/- The Lantern Inn \[lantern-inn\]: to/);
      expect(map).toContain("- The Old Mill [old-mill] (here)");
    },
    60_000 * SLOW,
  );

  it(
    "P3-2: a character's map says whose it is",
    async () => {
      const dir = await campaign();
      expect((await ok(dir, "map", "--as", "tamsin")).stdout).toMatch(
        /^Map \(as Tamsin knows it\)/,
      );
      expect((await ok(dir, "map")).stdout).toMatch(
        /^Map \(as the party knows it\)/,
      );
    },
    60_000 * SLOW,
  );
});
