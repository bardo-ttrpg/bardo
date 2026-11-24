// The second M8 fix review's findings, through the CLI.
import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample, type Ran } from "./helpers.ts";

const made: string[] = [];
const campaign = () => {
  const d = copyExample();
  made.push(join(d, ".."));
  return d;
};
afterAll(() => {
  for (const d of made) cleanup(d);
});

const ok = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  expect(r.code, r.stdout + r.stderr).toBe(0);
  return r;
};
const both = async (dir: string, ...args: string[]): Promise<Ran[]> => [
  await bardoIn(dir, ...args),
  await bardoIn(dir, ...args, "--json"),
];
const diceText = (dir: string) => {
  const p = join(dir, ".bardo/dice.jsonl");
  return existsSync(p) ? readFileSync(p, "utf8") : "";
};
const gmTable = (dir: string, id: string, ...entries: string[]) =>
  ok(
    dir,
    "table",
    "add",
    id,
    "--gm",
    "--name",
    "Secret",
    ...(entries.length ? entries : ["a", "b"]).flatMap((e) => ["--entry", e]),
  );

describe("P3-B: one event never makes more than 200 rolls, an oracle twist included", () => {
  const D = "{1d4}".repeat(8);
  const M = "{table:inner}".repeat(8);
  const heavy = async () => {
    const dir = campaign();
    await ok(dir, "table", "add", "inner", "--name", "I", "--entry", `2: ${D}`);
    await ok(dir, "table", "add", "mid", "--name", "M", "--entry", `2: ${M}`);
    await ok(dir, "module", "on", "oracle");
    for (const id of ["inspiration-action", "inspiration-subject"])
      writeFileSync(
        join(dir, `tables/${id}.md`),
        `---\nbardo: table\nid: ${id}\nname: "${id}"\n---\n\n- 2: {table:mid}{table:mid}\n`,
      );
    return dir;
  };
  it("refuses a question whose twist could pass the cap before any die, and check reports it", async () => {
    const dir = await heavy();
    const dice = diceText(dir);
    for (const gm of [[], ["--gm"]])
      for (let i = 0; i < 5; i++) {
        const r = await bardoIn(
          dir,
          "oracle",
          `Is it ${i}?`,
          "--odds",
          "even",
          ...gm,
          "--json",
        );
        expect(r.json).toMatchObject({
          ok: false,
          error: {
            code: "BAD_TABLE",
            message: expect.stringContaining("296"),
          },
        });
      }
    expect(diceText(dir)).toBe(dice);
    const c = await bardoIn(dir, "check", "--json");
    expect(JSON.stringify(c.json)).toContain("296");
    expect(c.json).toMatchObject({
      data: {
        errors: expect.arrayContaining([
          expect.objectContaining({ code: "BAD_TABLE" }),
        ]),
      },
    });
  });
});

describe("P3-D: a party undo of a GM-only event does not name its command", () => {
  it("says only that a GM-only event was undone, in text and JSON", async () => {
    const dir = campaign();
    await ok(dir, "module", "on", "oracle");
    for (const args of [
      ["oracle", "Is the door locked?", "--odds", "even", "--gm"],
      ["roll", "4d6", "--gm", "--reason", "ambush"],
      ["record", "zqthe mayor hides the key", "--gm"],
    ]) {
      await ok(dir, ...args);
      const u = await ok(dir, "undo");
      expect(u.stdout).toMatch(
        /^Undid event \d+ \(a GM-only event, hidden from the party\)\.\n?$/,
      );
      await ok(dir, ...args);
      const j = await ok(dir, "undo", "--json");
      expect(j.json?.data).toMatchObject({ command: null, hidden: true });
      expect(JSON.stringify(j.json)).not.toContain(`"${args[0]}"`);
    }
  });
});
