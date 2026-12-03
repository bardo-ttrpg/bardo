// M8 part 2: random tables through the CLI. Writing, copying, listing, showing and rolling; the
// dice log; undo; check; and what a player view may see of a GM-only table.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";
import { SLOW } from "./slow.ts";

const made: string[] = [];
const fresh = () => {
  const d = copyExample();
  made.push(join(d, ".."));
  return d;
};
afterAll(() => {
  for (const d of made) cleanup(d);
});
const diceLog = (dir: string) =>
  readFileSync(join(dir, ".bardo/dice.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
const ok = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r;
};

describe("tables through the CLI", () => {
  it("adds, lists, shows and rolls a table; every die and the entry go to the dice log with the reason", async () => {
    const dir = fresh();
    await ok(
      dir,
      "table",
      "add",
      "place",
      "--name",
      "Places",
      "--entry",
      "the ford",
      "--entry",
      "2: the mill",
    );
    await ok(
      dir,
      "table",
      "add",
      "road",
      "--name",
      "On the road",
      "--dice",
      "1d6",
      "--entry",
      "1-3: {1d4} wolves near {table:place}",
      "--entry",
      "4-6: an empty road",
    );
    const list = await ok(dir, "table", "--json");
    expect(list.json).toMatchObject({
      data: { tableList: [{ tableId: "place" }, { tableId: "road" }] },
    });
    const shown = await ok(dir, "table", "show", "road");
    expect(shown.stdout).toContain("- 1-3: {1d4} wolves near {table:place}");
    const r = await ok(
      dir,
      "table",
      "roll",
      "road",
      "--reason",
      "the north road",
      "--count",
      "3",
      "--json",
    );
    const picks = (
      r.json!.data as { tablePicks: { pickRoll: string; pickText: string }[] }
    ).tablePicks;
    expect(picks).toHaveLength(3);
    const log = diceLog(dir);
    expect(log.every((l) => l.reason === "the north road")).toBe(true);
    for (const p of picks) {
      const line = log.find((l) => l.id === p.pickRoll);
      expect(line).toMatchObject({
        table: "road",
        entry: p.pickText,
        expr: "1d6",
      });
    }
    const wolves = log.filter((l) => l.table === "road" && l.expr === "1d4");
    const near = picks.filter((p) => p.pickText.includes("wolves"));
    expect(wolves).toHaveLength(near.length);
    expect(log.filter((l) => l.table === "place")).toHaveLength(near.length);
    // Undo voids every roll of the event, and rolling again is flagged as a re-roll. A table
    // rolled for no party character is not in the party's view: undo names none of its rolls.
    const u = await ok(dir, "undo");
    expect(u.stdout).toMatch(
      /^Undid event \d+ \(an event hidden from the party\)\.\n$/,
    );
    expect(
      diceLog(dir)
        .filter((l) => l.type === "void")
        .map((l) => l.id),
    ).toEqual(log.map((l) => l.id));
    const again = await ok(
      dir,
      "table",
      "roll",
      "road",
      "--reason",
      "the north road",
      "--json",
    );
    expect(again.json?.warnings).toMatchObject([{ code: "REROLL" }]);
  });
  it("copies a starter table into the campaign; the copy, edited, is what rolls", async () => {
    const dir = fresh();
    await ok(dir, "table", "add", "trait", "--from", "starter:npc-trait");
    const file = join(dir, "tables/trait.md");
    const text = readFileSync(file, "utf8");
    writeFileSync(
      file,
      text.replace(/^- \d+: .*$/gm, (line) =>
        line.replace(/: .*$/, ": ZQEDITED"),
      ),
    );
    await ok(dir, "check", "--accept");
    const r = await ok(dir, "table", "roll", "trait", "--reason", "the miller");
    expect(r.stdout).toContain("ZQEDITED");
  });
  it("a table written by hand is adopted with check --accept, and check reports one that does not read", async () => {
    const dir = fresh();
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(dir, "tables"));
    writeFileSync(
      join(dir, "tables/weather.md"),
      '---\nbardo: table\nid: weather\nname: "Weather"\ndice: 2d6\n---\n\n- 2-6: rain\n- 8-12: sun\n',
    );
    const c = await bardoIn(dir, "check", "--json");
    expect(c.code).toBe(2);
    expect(JSON.stringify(c.json)).toContain("covered by no entry");
    writeFileSync(
      join(dir, "tables/weather.md"),
      '---\nbardo: table\nid: weather\nname: "Weather"\ndice: 2d6\n---\n\n- 2-6: rain\n- 7-12: sun {table:secret}\n',
    );
    writeFileSync(
      join(dir, "tables/secret.md"),
      '---\nbardo: table\nid: secret\nname: "Secret"\ngm: true\n---\n\n- a\n- b\n',
    );
    const c2 = await bardoIn(dir, "check", "--json");
    expect(JSON.stringify(c2.json)).toContain("It names a GM-only table");
    expect(JSON.stringify(c2.json)).not.toContain("table secret");
    expect((await bardoIn(dir, "check", "--gm")).stdout).toContain(
      "GM-only table secret",
    );
    writeFileSync(
      join(dir, "tables/weather.md"),
      '---\nbardo: table\nid: weather\nname: "Weather"\ndice: 2d6\n---\n\n- 2-6: rain\n- 7-12: sun\n',
    );
    await ok(dir, "check", "--accept");
    expect((await bardoIn(dir, "check")).code).toBe(0);
    await ok(dir, "table", "roll", "weather", "--reason", "morning");
  });
  it("refuses what it must, by name", async () => {
    const dir = fresh();
    const code = async (...args: string[]) =>
      (
        (await bardoIn(dir, ...args, "--json")).json as {
          error?: { code: string };
        }
      ).error?.code ?? "OK";
    expect(await code("table", "roll", "nope")).toBe("UNKNOWN_TABLE");
    expect(await code("table", "show", "nope")).toBe("UNKNOWN_TABLE");
    expect(
      await code(
        "table",
        "add",
        "x",
        "--name",
        "X",
        "--dice",
        "1d6",
        "--entry",
        "1-2: a",
        "--entry",
        "4-6: b",
      ),
    ).toBe("BAD_TABLE");
    expect(await code("table", "add", "x", "--from", "starter:nope")).toBe(
      "USAGE",
    );
    await ok(
      dir,
      "table",
      "add",
      "x",
      "--name",
      "X",
      "--entry",
      "a",
      "--entry",
      "b",
    );
    expect(
      await code(
        "table",
        "add",
        "x",
        "--name",
        "X",
        "--entry",
        "a",
        "--entry",
        "b",
      ),
    ).toBe("TABLE_EXISTS");
    expect(await code("table", "roll", "x", "--who", "nobody")).toBe(
      "UNKNOWN_ENTITY",
    );
    expect(await code("table", "roll", "x", "--count", "21")).toBe("USAGE");
  });
});

describe("a GM-only table", () => {
  it("refuses a player-visible roll or show, and its --gm results reach no player view", async () => {
    const dir = fresh();
    await ok(
      dir,
      "table",
      "add",
      "plot",
      "--name",
      "Plot twists",
      "--gm",
      "--entry",
      "ZQTWIST one",
      "--entry",
      "ZQTWIST two",
    );
    const code = async (...args: string[]) =>
      (
        (await bardoIn(dir, ...args, "--json")).json as {
          error?: { code: string };
        }
      ).error?.code ?? "OK";
    expect(await code("table", "roll", "plot", "--reason", "x")).toBe(
      "TABLE_GM_ONLY",
    );
    expect(await code("table", "show", "plot")).toBe("TABLE_GM_ONLY");
    const r = await ok(
      dir,
      "table",
      "roll",
      "plot",
      "--gm",
      "--who",
      "wren",
      "--reason",
      "zqhidden reason",
    );
    expect(r.stdout).toMatch(/^GM VIEW/);
    expect(r.stdout).toContain("ZQTWIST");
    const views: string[] = [];
    for (const args of [
      ["table"],
      ["history"],
      ["history", "--as", "wren"],
      ["history", "--rolls"],
      ["history", "--rolls", "--as", "wren"],
      ["scene"],
      ["check"],
    ])
      for (const json of [false, true])
        views.push(
          (await bardoIn(dir, ...args, ...(json ? ["--json"] : []))).stdout,
        );
    const all = views.join("\n");
    expect(all).not.toMatch(/ZQTWIST|zqhidden|Plot twists/);
    expect((await bardoIn(dir, "history", "--gm")).stdout).toContain("ZQTWIST");
    expect((await bardoIn(dir, "table", "--gm")).stdout).toContain("plot");
    const u = await ok(dir, "undo");
    expect(u.stdout).toContain("hidden from the party");
    expect(u.stdout).not.toMatch(/ZQTWIST|zqhidden/);
  });
  it("a player table that names a GM-only table is refused at add, and its roll needs --gm when the file says so", async () => {
    const dir = fresh();
    await ok(
      dir,
      "table",
      "add",
      "plot",
      "--name",
      "Plot",
      "--gm",
      "--entry",
      "ZQTWIST a",
      "--entry",
      "ZQTWIST b",
    );
    const add = await bardoIn(
      dir,
      "table",
      "add",
      "road",
      "--name",
      "Road",
      "--entry",
      "{table:plot}",
      "--entry",
      "quiet",
      "--json",
    );
    expect(add.json).toMatchObject({ ok: false, error: { code: "BAD_TABLE" } });
    await ok(
      dir,
      "table",
      "add",
      "road",
      "--name",
      "Road",
      "--entry",
      "a cart",
      "--entry",
      "quiet",
    );
    const file = join(dir, "tables/road.md");
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace("- a cart", "- {table:plot}"),
    );
    const c = await bardoIn(dir, "check", "--accept", "--json");
    expect(c.json).toMatchObject({
      ok: false,
      error: { code: "CHECK_FAILED" },
    });
    const r = await bardoIn(
      dir,
      "table",
      "roll",
      "road",
      "--reason",
      "x",
      "--json",
    );
    expect(r.json).toMatchObject({
      ok: false,
      error: { code: "TABLE_GM_ONLY" },
    });
    expect(r.stdout).not.toContain("ZQTWIST");
  });
  it(
    "what a GM-only table gives never reaches a player view (property)",
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(fc.stringMatching(/^[a-z]{5,9}$/), {
            minLength: 2,
            maxLength: 5,
          }),
          fc.boolean(),
          fc.constantFrom("wren", "tamsin", null),
          async (words, nested, who) => {
            const dir = copyExample();
            try {
              const secret = words.map((w) => `zq${w}`);
              await ok(
                dir,
                "table",
                "add",
                "hidden",
                "--name",
                "Hidden",
                "--gm",
                ...secret.flatMap((s) => ["--entry", s]),
              );
              if (nested)
                await ok(
                  dir,
                  "table",
                  "add",
                  "outer",
                  "--name",
                  "Outer",
                  "--gm",
                  "--entry",
                  "near {table:hidden}",
                  "--entry",
                  "2: far {table:hidden}",
                );
              await ok(
                dir,
                "table",
                "roll",
                nested ? "outer" : "hidden",
                "--gm",
                "--count",
                "3",
                ...(who ? ["--who", who] : []),
                "--reason",
                "zqreason",
              );
              const outs: string[] = [];
              for (const args of [
                ["table"],
                ["table", "show", "hidden"],
                ["table", "roll", "hidden", "--reason", "x"],
                ["history"],
                ["history", "--rolls"],
                ["history", "--as", "wren"],
                ["history", "--rolls", "--as", "tamsin"],
                ["scene"],
                ["scene", "--as", "wren"],
                ["check"],
              ])
                for (const json of [false, true])
                  outs.push(
                    (await bardoIn(dir, ...args, ...(json ? ["--json"] : [])))
                      .stdout,
                  );
              const u = await bardoIn(dir, "undo");
              outs.push(u.stdout);
              const all = outs.join("\n");
              for (const s of [...secret, "zqreason"])
                expect(all).not.toContain(s);
            } finally {
              cleanup(join(dir, ".."));
            }
          },
        ),
        { numRuns: 8 },
      );
    },
    120_000 * SLOW,
  );
});

describe("a player table's entries pass through the party's lens", () => {
  it("an entry naming a hidden NPC shows the name hidden", async () => {
    const dir = fresh();
    await ok(
      dir,
      "table",
      "add",
      "gossip",
      "--name",
      "Gossip",
      "--entry",
      "Sister Ide was seen at the mill",
      "--entry",
      "2: nothing new",
    );
    const outs: string[] = [];
    outs.push((await ok(dir, "table", "show", "gossip")).stdout);
    for (let i = 0; i < 4; i++)
      outs.push(
        (
          await ok(
            dir,
            "table",
            "roll",
            "gossip",
            "--who",
            "wren",
            "--reason",
            `ear ${i}`,
            "--json",
          )
        ).stdout,
      );
    outs.push((await ok(dir, "history", "--rolls")).stdout);
    outs.push((await ok(dir, "history", "--json")).stdout);
    expect(outs.join("\n")).not.toMatch(/Sister Ide/i);
    expect((await ok(dir, "table", "show", "gossip", "--gm")).stdout).toContain(
      "Sister Ide",
    );
  });
});
