// The M8 review's findings, through the CLI.
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample, type Ran } from "./helpers.ts";

const made: string[] = [];
const fresh = async () => {
  const d = copyExample();
  made.push(join(d, ".."));
  expect((await bardoIn(d, "module", "on", "oracle")).code).toBe(0);
  expect(
    (
      await bardoIn(
        d,
        "table",
        "add",
        "loot",
        "--name",
        "Loot",
        "--entry",
        "a gold ring",
        "--entry",
        "a rusty nail",
      )
    ).code,
  ).toBe(0);
  return d;
};
afterAll(() => {
  for (const d of made) cleanup(d);
});

interface Roll {
  id: string;
  seq: number;
  gm?: boolean;
  rerollOf: string | null;
}
/** A JSON run's data. */
const dataOf = <T>(r: Ran): T => {
  if (r.json?.data === undefined) throw new Error(r.stdout + r.stderr);
  return r.json.data as T;
};
const rollsOf = async (dir: string, ...view: string[]) =>
  dataOf<{ rolls: Roll[] }>(
    await bardoIn(dir, "history", "--rolls", ...view, "--json"),
  ).rolls;
/** The first roll of the latest event. */
const latest = async (dir: string) => {
  const all = await rollsOf(dir, "--gm");
  const seq = Math.max(...all.map((r) => r.seq));
  return all.find((r) => r.seq === seq) as Roll;
};

const KINDS = {
  roll: ["roll", "d20", "--who", "wren", "--reason", "spot the thief"],
  "table roll": [
    "table",
    "roll",
    "loot",
    "--who",
    "wren",
    "--reason",
    "search the chest",
  ],
  oracle: ["oracle", "Is the door locked?", "--odds", "even"],
} as const;

/** Every party view the review named: history (events and rolls) and check, text and JSON. */
const partyViews = async (dir: string) => {
  const out: string[] = [];
  for (const args of [
    ["history"],
    ["history", "--rolls"],
    ["history", "--as", "wren"],
    ["check"],
  ])
    for (const json of [false, true])
      out.push(
        (await bardoIn(dir, ...args, ...(json ? ["--json"] : []))).stdout,
      );
  return out.join("\n");
};
const mentions = (text: string, id: string) =>
  new RegExp(`\\b${id}(?![-\\d])`).test(text);

describe("P1-1: a GM roll and a party roll of the same thing", () => {
  for (const [kind, args] of Object.entries(KINDS)) {
    it(`${kind}: GM first, then the party — the GM views flag it, the party sees a first roll`, async () => {
      const dir = await fresh();
      const gm = await bardoIn(dir, ...args, "--gm", "--json");
      expect(gm.code, gm.stdout).toBe(0);
      const peek = await latest(dir);
      const party = await bardoIn(dir, ...args, "--json");
      expect(party.code, party.stdout).toBe(0);
      expect(JSON.stringify(party.json?.warnings)).not.toContain("REROLL");
      const again = await latest(dir);
      expect(again.rerollOf).toBe(peek.id);
      const check = await bardoIn(dir, "check", "--gm", "--json");
      expect(
        dataOf<{ warnings: { code: string; message: string }[] }>(
          check,
        ).warnings.filter((w) => w.code === "REROLL"),
      ).toMatchObject([
        { message: expect.stringContaining(`${again.id} repeats ${peek.id}`) },
      ]);
      const events = dataOf<{
        events: { seq: number; rerollOf: string | null }[];
      }>(await bardoIn(dir, "history", "--gm", "--json"));
      expect(events.events.find((e) => e.seq === again.seq)?.rerollOf).toBe(
        peek.id,
      );
      const views = await partyViews(dir);
      expect(views).not.toContain("REROLL");
      expect(views).not.toMatch(/re-roll of/);
      expect(mentions(views, peek.id)).toBe(false);
    });
    it(`${kind}: the party first, then the GM — the GM's own output and views flag it, the party's do not`, async () => {
      const dir = await fresh();
      expect((await bardoIn(dir, ...args)).code).toBe(0);
      const first = await latest(dir);
      const gm = await bardoIn(dir, ...args, "--gm", "--json");
      expect(gm.code, gm.stdout).toBe(0);
      expect(gm.json?.warnings).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: "REROLL" })]),
      );
      const peek = await latest(dir);
      expect(peek.rerollOf).toBe(first.id);
      expect((await bardoIn(dir, "check", "--gm")).stdout).toContain(
        `${peek.id} repeats ${first.id}`,
      );
      expect((await bardoIn(dir, "history", "--gm")).stdout).toContain(
        `REROLL of ${first.id}`,
      );
      const views = await partyViews(dir);
      expect(views).not.toContain("REROLL");
      expect(mentions(views, peek.id)).toBe(false);
      // the party's own next roll repeats the party's first, as the party saw it
      const third = await bardoIn(dir, ...args, "--json");
      expect(third.json?.warnings).toMatchObject([
        {
          code: "REROLL",
          message: expect.stringMatching(new RegExp(`\\b${first.id}\\b`)),
        },
      ]);
      expect(mentions(JSON.stringify(third.json), peek.id)).toBe(false);
    });
  }
});
