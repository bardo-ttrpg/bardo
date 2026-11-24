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

describe("P3-C: a hand-edited guide from an older Bardo", () => {
  const M7_GUIDE = readFileSync(
    new URL("./fixtures/agents-m7.md", import.meta.url),
    "utf8",
  );
  const NOTES = "zqmine: the player likes long rests.";
  const edited = () => {
    const dir = campaign();
    writeFileSync(
      join(dir, "AGENTS.md"),
      `${M7_GUIDE.replace(/^# (.*)$/m, "# $1 (my edit)")}\n${NOTES}\n`,
    );
    return dir;
  };
  it("check names a fix that works: guide --write --force, which keeps the notes and saves a copy", async () => {
    const dir = edited();
    const c = await bardoIn(dir, "check", "--json");
    const stale = JSON.stringify(c.json);
    expect(stale).toContain("GUIDE_STALE");
    expect(stale).toContain("bardo guide --write --force");
    expect(stale).not.toContain("check --fix");
    const r = await ok(dir, "guide", "--write", "--force");
    expect(r.stdout + r.stderr).toContain(".bardo/guide-before-force-");
    const now = readFileSync(join(dir, "AGENTS.md"), "utf8");
    expect(now).toContain("## Tables");
    expect(now).toContain(NOTES);
    expect(
      JSON.stringify((await bardoIn(dir, "check", "--json")).json),
    ).not.toContain("GUIDE_STALE");
  });
  it("a command that writes bardo.json warns GUIDE_EDITED without claiming the modules may differ", async () => {
    const dir = edited();
    const add = await ok(dir, "add", "character", "Bea", "--json");
    const warnings = (add.json?.warnings ?? []) as {
      code: string;
      message: string;
    }[];
    const w = warnings.find((x) => x.code === "GUIDE_EDITED");
    expect(w?.message).not.toContain("may not describe");
    expect(w?.message).toContain("older Bardo");
    expect(w?.message).toContain("bardo guide --write --force");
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
