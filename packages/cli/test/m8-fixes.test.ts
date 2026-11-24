// The M8 review's findings, through the CLI.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
      expect(
        ((third.json?.warnings ?? []) as { code: string }[]).filter(
          (w) => w.code === "REROLL",
        ),
      ).toMatchObject([
        { message: expect.stringMatching(new RegExp(`\\b${first.id}\\b`)) },
      ]);
      expect(mentions(JSON.stringify(third.json), peek.id)).toBe(false);
    });
  }
});

const diceText = (dir: string) => {
  const p = join(dir, ".bardo/dice.jsonl");
  return existsSync(p) ? readFileSync(p, "utf8") : "";
};

describe("P2-1: a table roll is refused or allowed before any die", () => {
  const add = async (dir: string, id: string, entries: string[]) =>
    bardoIn(
      dir,
      "table",
      "add",
      id,
      "--name",
      id,
      ...entries.flatMap((e) => ["--entry", e]),
      "--json",
    );
  const eight = (p: string) => Array.from({ length: 8 }, () => p).join("");
  it("a --count too large for the worst case is refused every time, leaving the dice log as it was, and check names the limit", async () => {
    const dir = await fresh();
    expect((await add(dir, "inner", [eight("{1d4}"), "calm"])).code).toBe(0);
    const outer = await add(dir, "outer", [eight("{table:inner}"), "plain"]);
    expect(outer.code, outer.stdout).toBe(0);
    expect(outer.json?.warnings).toMatchObject([
      { code: "TABLE_COUNT_LIMITED" },
    ]);
    const log = () => diceText(dir);
    const before = log();
    for (let i = 0; i < 6; i++) {
      const r = await bardoIn(
        dir,
        "table",
        "roll",
        "outer",
        "--count",
        "10",
        "--who",
        "wren",
        "--reason",
        `c10 ${i}`,
        "--json",
      );
      expect(r.json).toMatchObject({
        ok: false,
        error: {
          code: "BAD_TABLE",
          hint: expect.stringContaining("--count 2"),
        },
      });
    }
    expect(log()).toBe(before);
    const check = dataOf<{ warnings: { code: string; path?: string }[] }>(
      await bardoIn(dir, "check", "--json"),
    );
    expect(check.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "TABLE_COUNT_LIMITED",
          path: "tables/outer.md",
        }),
      ]),
    );
  });
  it("a hand-written table one roll of which can pass the cap is a check error", async () => {
    const dir = await fresh();
    mkdirSync(join(dir, "tables"), { recursive: true });
    const write = (id: string, entries: string[]) =>
      writeFileSync(
        join(dir, `tables/${id}.md`),
        `---\nbardo: table\nid: ${id}\nname: "${id}"\n---\n\n${entries.map((e) => `- ${e}`).join("\n")}\n`,
      );
    write("inner", [eight("{1d4}"), "calm"]);
    write("outer", [eight("{table:inner}"), "plain"]);
    write("heavy", ["{table:outer}{table:outer}{table:outer}", "plain"]);
    const check = await bardoIn(dir, "check", "--json");
    expect(check.code).toBe(2);
    expect(
      dataOf<{ errors: { code: string; path?: string; message: string }[] }>(
        check,
      ).errors,
    ).toEqual([
      expect.objectContaining({
        code: "BAD_TABLE",
        path: "tables/heavy.md",
        message: expect.stringContaining("up to 220 rolls"),
      }),
    ]);
  });
  it("a hand-written table naming a missing table is refused every time, whatever the dice", async () => {
    const dir = await fresh();
    writeFileSync(
      join(dir, "tables/unk.md"),
      '---\nbardo: table\nid: unk\nname: "unk"\n---\n\n- {table:nope}\n- x\n',
    );
    const before = diceText(dir);
    for (let i = 0; i < 5; i++) {
      const r = await bardoIn(
        dir,
        "table",
        "roll",
        "unk",
        "--who",
        "wren",
        "--reason",
        "same reason",
        "--json",
      );
      expect(r.json).toMatchObject({
        ok: false,
        error: { code: "UNKNOWN_TABLE" },
      });
    }
    expect(diceText(dir)).toBe(before);
  });
});

describe("P3-1: a question asked again differing only in case, spacing or final punctuation", () => {
  it("is flagged by the oracle, history and check", async () => {
    const dir = await fresh();
    const ask = (q: string) =>
      bardoIn(dir, "oracle", q, "--odds", "likely", "--json");
    expect((await ask("Is the bridge out?")).code).toBe(0);
    const again = await ask("is the  bridge out");
    expect(again.json?.warnings).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: "REROLL" })]),
    );
    expect((await bardoIn(dir, "history")).stdout).toMatch(/REROLL of r-\d+/);
    expect((await bardoIn(dir, "check")).stdout).toContain("REROLL");
  });
});
