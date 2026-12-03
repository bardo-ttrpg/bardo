// Review m14-explore round 1: each repro, as a failing test first.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample, tempDir } from "./helpers.ts";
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
const campaign = async () => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  await ok(dir, "module", "on", "exploration");
  await ok(dir, "setup", "done");
  return dir;
};
/** Every party view, normalized for event and revision numbers. */
const VIEWS = [
  ["scene"],
  ["history", "-n", "100"],
  ["history", "--as", "wren"],
  ["search", "cellar"],
  ["search", "orchard"],
  ["brief", "--long"],
  ["map"],
  ["map", "--as", "tamsin"],
  ["map", "--svg", "twin.svg"],
];
const views = async (dir: string) => {
  const out: string[] = [];
  for (const v of VIEWS)
    for (const json of [[], ["--json"]])
      out.push(
        (await bardoIn(dir, ...v, ...json)).stdout
          .replace(/"revision":\d+/g, "")
          .replace(/"ts":"[^"]*"/g, "")
          .replace(/"(seq|sinceEvent|undoes)":\d+/g, '"$1":N')
          .replace(/\bev-\d+/g, "ev-N")
          .replace(/^(\s*)\d+ (?=[a-z])/gm, "$1N "),
      );
  out.push(readFileSync(join(dir, "twin.svg"), "utf8"));
  return out;
};

describe("review m14-explore round 1", () => {
  it(
    "P1-1: removing a way into a secret place, or with --both, or undoing it, shows the party nothing",
    async () => {
      const twin = async (secret: boolean) => {
        const dir = await campaign();
        if (secret) {
          await ok(dir, "add", "place", "The Cellar", "--gm");
          await ok(dir, "exit", "lantern-inn", "the-cellar", "--minutes", "2");
          await ok(dir, "exit", "lantern-inn", "the-cellar", "--remove");
          await ok(
            dir,
            "exit",
            "lantern-inn",
            "the-cellar",
            "--both",
            "--minutes",
            "2",
          );
          await ok(
            dir,
            "exit",
            "lantern-inn",
            "the-cellar",
            "--remove",
            "--both",
          );
          await ok(dir, "undo");
        }
        return dir;
      };
      const [a, b] = [await twin(false), await twin(true)];
      expect(await views(b)).toEqual(await views(a));
    },
    120_000 * SLOW,
  );

  it(
    "P2-1: an exit change no party character saw leaves the party's map as it was",
    async () => {
      const twin = async (change: boolean) => {
        const dir = await campaign();
        await ok(dir, "add", "place", "The Orchard", "--id", "orchard");
        await ok(dir, "move", "wren", "tamsin", "--to", "square");
        if (change) {
          await ok(dir, "exit", "lantern-inn", "orchard", "--minutes", "7");
          await ok(dir, "exit", "lantern-inn", "square", "--minutes", "9");
        }
        return dir;
      };
      const [a, b] = [await twin(false), await twin(true)];
      expect(await views(b)).toEqual(await views(a));
      // seen when they stand there again
      await ok(b, "move", "wren", "tamsin", "--to", "lantern-inn");
      expect((await ok(b, "map")).stdout).toContain("to The Orchard (7 min)");
    },
    120_000 * SLOW,
  );

  it(
    "P2-2: hide refuses a place the party saw as an exit; exit --gm refuses a way it saw",
    async () => {
      const dir = await campaign();
      await ok(dir, "add", "place", "The Garden", "--id", "garden");
      await ok(dir, "exit", "lantern-inn", "garden", "--minutes", "3");
      await ok(dir, "move", "wren", "tamsin", "--to", "square");
      expect((await ok(dir, "map")).stdout).toContain("The Garden");
      expect(await code(dir, "hide", "garden")).toBe("PARTY_KNOWS");
      expect(await code(dir, "exit", "lantern-inn", "garden", "--gm")).toBe(
        "PARTY_KNOWS",
      );
      // a place no party sight holds may be hidden
      await ok(dir, "add", "place", "The Moor", "--id", "moor");
      await ok(dir, "hide", "moor");
    },
    120_000 * SLOW,
  );

  it(
    "P2-3: travel and route refuse a secret place as they refuse no place at all, whatever else is wrong",
    async () => {
      const twin = async (secret: boolean) => {
        const dir = await campaign();
        if (secret)
          await ok(dir, "add", "place", "The Garden", "--id", "garden", "--gm");
        await ok(dir, "move", "wren", "--to", "square");
        return dir;
      };
      const [a, b] = [await twin(false), await twin(true)];
      for (const args of [
        ["travel", "wren", "tamsin", "--to", "garden"],
        ["route", "wren", "tamsin", "--to", "garden"],
        ["travel", "wren", "--to", "garden", "--by", "camel"],
        ["route", "wren", "--to", "garden", "--by", "camel"],
        ["move", "wren", "tamsin", "--to", "garden"],
      ]) {
        const [ra, rb] = [
          await bardoIn(a, ...args, "--json"),
          await bardoIn(b, ...args, "--json"),
        ];
        expect(rb.stdout, args.join(" ")).toBe(ra.stdout);
      }
    },
    120_000 * SLOW,
  );

  it(
    "P2-4: the scene's world line, world and the GM report read the weather that was set",
    async () => {
      const dir = await campaign();
      await ok(
        dir,
        "world",
        "seed",
        "--seed",
        "00ff00ff",
        "--join",
        "lantern-inn",
      );
      await ok(dir, "weather", "set", "storm", "--at", "lantern-inn");
      expect((await ok(dir, "scene")).stdout).toMatch(
        /World at The Lantern Inn: a storm is blowing/,
      );
      expect((await ok(dir, "world")).stdout).toMatch(/a storm is blowing/);
      expect((await ok(dir, "world", "--gm")).stdout).toMatch(
        /day \d+: a storm is blowing/,
      );
    },
    120_000 * SLOW,
  );

  it(
    "P3-1: the place a journey starts from is visited, with its exits",
    async () => {
      const dir = await campaign();
      await ok(dir, "move", "wren", "tamsin", "--to", "square");
      const map = (await ok(dir, "map")).stdout;
      expect(map).toContain(
        "- The Lantern Inn [lantern-inn]: to Millbrook Square (4 min)",
      );
      expect(map).not.toMatch(/Lantern Inn \[lantern-inn\] \(not visited\)/);
    },
    60_000 * SLOW,
  );

  it(
    "P3-2, an accepted limit since round 2: an NPC on a hidden way runs the one clock, and a seen departure carries its minutes",
    async () => {
      const dir = await campaign();
      await ok(dir, "add", "place", "The Cellar", "--id", "cellar");
      await ok(dir, "exit", "lantern-inn", "cellar", "--minutes", "3", "--gm");
      const r = await ok(dir, "move", "hollis", "--to", "cellar");
      expect(r.stdout).toContain("Hollis leaves. Time passed: 3m");
      expect(r.stdout).not.toContain("Cellar");
    },
    60_000 * SLOW,
  );

  it(
    "P3-3, P3-4: --svg refuses a symlink out of the campaign, a symlinked folder, and a folder",
    async () => {
      const dir = await campaign();
      const outside = tempDir();
      made.push(outside);
      symlinkSync(join(outside, "escaped.svg"), join(dir, "link.svg"));
      symlinkSync(outside, join(dir, "sub"));
      mkdirSync(join(dir, "dir.svg"));
      expect(await code(dir, "map", "--svg", "link.svg")).toBe("NOT_SVG");
      expect(await code(dir, "map", "--svg", "sub/y.svg")).toBe("NOT_SVG");
      expect(await code(dir, "map", "--svg", "dir.svg")).toBe("NOT_SVG");
      expect(existsSync(join(outside, "escaped.svg"))).toBe(false);
      expect(existsSync(join(outside, "y.svg"))).toBe(false);
    },
    60_000 * SLOW,
  );

  it(
    "P3-5: a far hidden way discovered out of a secret place teaches the place too, so the views agree",
    async () => {
      const dir = await campaign();
      await ok(dir, "add", "place", "The Crypt", "--id", "crypt", "--gm");
      await ok(dir, "exit", "crypt", "square", "--minutes", "5", "--gm");
      await ok(dir, "discover", "crypt:square", "--by", "wren");
      expect((await ok(dir, "map")).stdout).toContain("The Crypt");
      expect((await ok(dir, "search", "crypt")).stdout).toContain("The Crypt");
    },
    60_000 * SLOW,
  );

  it(
    "P3-7: an NPC's journey alone spends none of the party's supplies",
    async () => {
      const dir = await campaign();
      writeFileSync(
        join(dir, "rules/supplies.md"),
        "---\nbardo: supplies\nid: supplies\nstock: packs\nspend:\n  - rations: 1\n---\n",
      );
      await ok(
        dir,
        "add",
        "thing",
        "Packs",
        "--id",
        "packs",
        "--at",
        "hollis",
        "--counter",
        "rations=5",
      );
      await ok(dir, "check", "--accept");
      await ok(dir, "travel", "hollis", "--to", "old-mill");
      expect(readFileSync(join(dir, "things/packs.md"), "utf8")).toContain(
        "rations: 5",
      );
    },
    60_000 * SLOW,
  );

  it(
    "P3-8: check warns of a secret place while the exploration module is off",
    async () => {
      const dir = copyExample();
      made.push(join(dir, ".."));
      const file = join(dir, "places/square.md");
      writeFileSync(
        file,
        readFileSync(file, "utf8").replace(
          'name: "Millbrook Square"',
          'name: "Millbrook Square"\nhidden: true',
        ),
      );
      await ok(dir, "check", "--accept");
      const r = await bardoIn(dir, "check", "--gm", "--json");
      expect(JSON.stringify(r.json)).toContain("SECRET_PLACE_OFF");
    },
    60_000 * SLOW,
  );
});
