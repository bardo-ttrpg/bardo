// Review m14-explore round 3: each repro, as a failing test first.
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

describe("review m14-explore round 3", () => {
  it(
    "P2-1: what the party stands in it sees: a secret place it was forced into stays on its map, and its way out cannot be hidden",
    async () => {
      const twin = async (hide: boolean) => {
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
        await ok(
          dir,
          "move",
          "wren",
          "tamsin",
          "--to",
          "the-cellar",
          "--force",
          "--reason",
          "trapdoor",
        );
        if (hide)
          expect(
            await code(
              dir,
              "exit",
              "the-cellar",
              "lantern-inn",
              "--minutes",
              "2",
              "--gm",
            ),
          ).toBe("PARTY_KNOWS");
        return dir;
      };
      const [a, b] = [await twin(false), await twin(true)];
      for (const v of [
        ["scene"],
        ["map"],
        ["route", "wren", "tamsin", "--to", "square"],
      ]) {
        const [ra, rb] = [await bardoIn(a, ...v), await bardoIn(b, ...v)];
        expect(rb.stdout, v.join(" ")).toBe(ra.stdout);
      }
      expect((await ok(b, "map")).stdout).toContain(
        "The Cellar [the-cellar] (here): to The Lantern Inn (2 min)",
      );
      expect(
        (await ok(b, "route", "wren", "tamsin", "--to", "square")).stdout,
      ).toContain("2 leg(s), 6 min");
      await ok(b, "move", "wren", "tamsin", "--to", "lantern-inn");
    },
    120_000 * SLOW,
  );

  it(
    "P3-1: a party route goes along its map's ways as it saw them, though the world changed since",
    async () => {
      const twin = async (changed: boolean) => {
        const dir = await campaign();
        await ok(dir, "travel", "wren", "tamsin", "--to", "old-mill");
        await ok(dir, "travel", "wren", "tamsin", "--to", "lantern-inn");
        if (changed) {
          await ok(dir, "exit", "square", "old-mill", "--minutes", "1");
          await ok(dir, "exit", "old-mill", "ford", "--remove");
        }
        return dir;
      };
      const [a, b] = [await twin(false), await twin(true)];
      for (const to of ["old-mill", "ford"]) {
        const [ra, rb] = [
          await bardoIn(a, "route", "wren", "tamsin", "--to", to),
          await bardoIn(b, "route", "wren", "tamsin", "--to", to),
        ];
        expect(rb.stdout, to).toBe(ra.stdout);
      }
      expect(
        (await ok(b, "route", "wren", "tamsin", "--to", "old-mill")).stdout,
      ).toContain("Millbrook Square to The Old Mill, 16 min");
      // the way the world removed is still on the party's map, so its route still takes it
      expect(
        (await ok(b, "route", "wren", "tamsin", "--to", "ford")).stdout,
      ).toContain("The Old Mill to Millbrook Ford, 20 min");
      expect(
        (await ok(b, "route", "wren", "tamsin", "--to", "old-mill", "--gm"))
          .stdout,
      ).toContain("Millbrook Square to The Old Mill, 1 min");
    },
    120_000 * SLOW,
  );
});
