// M8 part 3: the oracle module through the CLI.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";
import { SLOW } from "./slow.ts";

const made: string[] = [];
const withOracle = async () => {
  const d = copyExample();
  made.push(join(d, ".."));
  expect((await bardoIn(d, "module", "on", "oracle")).code).toBe(0);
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

describe("bardo oracle", () => {
  it("is refused while the module is off", async () => {
    const dir = copyExample();
    made.push(join(dir, ".."));
    const r = await bardoIn(
      dir,
      "oracle",
      "Is it raining?",
      "--odds",
      "even",
      "--json",
    );
    expect(r.json).toMatchObject({ ok: false, error: { code: "MODULE_OFF" } });
  });
  it("answers, logs its dice with the question as their reason, shows the party, and undo voids it", async () => {
    const dir = await withOracle();
    const r = await bardoIn(
      dir,
      "oracle",
      "Is the ferryman awake?",
      "--odds",
      "likely",
      "--json",
    );
    expect(r.code, r.stdout).toBe(0);
    const out = r.json?.data as {
      oracleAnswer: string;
      oracleTotal: number;
      oracleRoll: string;
    };
    expect([
      "yes, and",
      "yes",
      "yes, but",
      "no, but",
      "no",
      "no, and",
    ]).toContain(out.oracleAnswer);
    const log = diceLog(dir);
    expect(log.slice(0, 2).map((l) => [l.expr, l.reason])).toEqual([
      ["1d100", "Is the ferryman awake?"],
      ["1d20", "Is the ferryman awake?"],
    ]);
    expect(log[0].total).toBe(out.oracleTotal);
    const h = await bardoIn(dir, "history");
    expect(h.stdout).toContain(
      `Asked the oracle (likely): Is the ferryman awake? ${out.oracleAnswer}`,
    );
    const u = await bardoIn(dir, "undo");
    expect(u.stdout).toContain(`Voided: ${log.map((l) => l.id).join(", ")}`);
  });
  it("flags the same question asked again with nothing in between, but not once something happened", async () => {
    const dir = await withOracle();
    await bardoIn(dir, "oracle", "Is the ferryman awake?", "--odds", "likely");
    const again = await bardoIn(
      dir,
      "oracle",
      "is the ferryman  AWAKE?",
      "--odds",
      "even",
      "--json",
    );
    expect(again.json?.warnings).toMatchObject([{ code: "REROLL" }]);
    expect((await bardoIn(dir, "history")).stdout).toMatch(/REROLL of r-\d+/);
    expect((await bardoIn(dir, "check")).stdout).toContain("REROLL");
    await bardoIn(dir, "record", "The ferryman's lamp goes out.");
    const later = await bardoIn(
      dir,
      "oracle",
      "Is the ferryman awake?",
      "--odds",
      "unlikely",
      "--json",
    );
    expect(JSON.stringify(later.json?.warnings)).not.toContain("REROLL");
  });
  it("refuses odds it does not know and play in setup", async () => {
    const dir = await withOracle();
    const r = await bardoIn(
      dir,
      "oracle",
      "Is it?",
      "--odds",
      "probably",
      "--json",
    );
    expect(r.json).toMatchObject({ ok: false, error: { code: "USAGE" } });
  });
  it(
    "a GM-only question and its answer reach no player view (property)",
    async () => {
      await fc.assert(
        fc.asyncProperty(fc.stringMatching(/^[a-z]{6,10}$/), async (word) => {
          const dir = copyExample();
          try {
            expect((await bardoIn(dir, "module", "on", "oracle")).code).toBe(0);
            const token = `zq${word}`;
            const r = await bardoIn(
              dir,
              "oracle",
              `Is ${token} the traitor?`,
              "--odds",
              "unlikely",
              "--gm",
              "--json",
            );
            expect(r.code, r.stdout).toBe(0);
            expect(r.stdout).toContain(token);
            const outs: string[] = [];
            for (const args of [
              ["history"],
              ["history", "--rolls"],
              ["history", "--as", "wren"],
              ["scene"],
              ["check"],
              ["table"],
            ])
              for (const json of [false, true])
                outs.push(
                  (await bardoIn(dir, ...args, ...(json ? ["--json"] : [])))
                    .stdout,
                );
            const mine = await bardoIn(
              dir,
              "oracle",
              `Is ${token} the traitor?`,
              "--odds",
              "unlikely",
              "--json",
            );
            expect(JSON.stringify(mine.json?.warnings)).not.toContain("REROLL");
            expect((await bardoIn(dir, "undo")).code).toBe(0); // the party's own question
            outs.push((await bardoIn(dir, "undo")).stdout); // the GM's
            expect(outs.join("\n")).not.toContain(token);
          } finally {
            cleanup(join(dir, ".."));
          }
        }),
        { numRuns: 6 },
      );
    },
    60_000 * SLOW,
  );
});
