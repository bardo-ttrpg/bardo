// M8 part 1: exploding, Fudge and reroll dice through bardo roll, GM-only rolls, and rules
// with natural faces.
import { readFileSync } from "node:fs";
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

describe("the new dice forms through bardo roll", () => {
  it("logs every face of an exploding, a Fudge and a rerolledAt roll", async () => {
    const dir = fresh();
    for (const dice of ["3d6!", "4dF+1", "2d6r1", "4d6r1kh3"]) {
      const r = await bardoIn(dir, "roll", dice, "--reason", `test ${dice}`);
      expect(r.code, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toContain(`rolls ${dice.split("+")[0]}[`);
    }
    const lines = diceLog(dir);
    expect(lines.map((l) => l.expr)).toEqual([
      "3d6!",
      "4dF+1",
      "2d6r1",
      "4d6r1kh3",
    ]);
    for (const l of lines) {
      const [term] = l.terms;
      const counted = term.kept.map((i: number) => term.dice[i]);
      const sum = counted.reduce((a: number, b: number) => a + b, 0);
      expect(l.total).toBe(sum + (l.expr === "4dF+1" ? 1 : 0));
    }
    expect(lines[0].terms[0]).toHaveProperty("explodedAt");
    expect(lines[2].terms[0]).toHaveProperty("rerolledAt");
    expect(lines[1].terms[0].dice.every((f: number) => f >= -1 && f <= 1)).toBe(
      true,
    );
  });
  it("names the new forms when it refuses one", async () => {
    const dir = fresh();
    const bad = await bardoIn(dir, "roll", "4d6!kh3", "--json");
    expect(bad.json).toMatchObject({ ok: false, error: { code: "BAD_DICE" } });
    expect(bad.stdout).toContain("Exploding dice");
    const r6 = await bardoIn(dir, "roll", "2d6r6", "--json");
    expect(r6.stdout).toContain("reroll threshold");
  });
});

describe("bardo roll --gm", () => {
  it("shows the GM the roll, keeps it from every player view, and undo voids it", async () => {
    const dir = fresh();
    const gm = await bardoIn(
      dir,
      "roll",
      "1d4+987",
      "--who",
      "wren",
      "--gm",
      "--reason",
      "zqvault ambush",
    );
    expect(gm.code, gm.stdout + gm.stderr).toBe(0);
    expect(gm.stdout).toMatch(/^GM VIEW/);
    expect(gm.stdout).toMatch(/= 98[89]|= 99[01]/);
    const views: string[] = [];
    for (const args of [
      ["history"],
      ["history", "--as", "wren"],
      ["history", "--rolls"],
      ["history", "--rolls", "--as", "wren"],
      ["scene"],
      ["scene", "--as", "wren"],
    ])
      for (const json of [false, true]) {
        const r = await bardoIn(dir, ...args, ...(json ? ["--json"] : []));
        expect(r.code, r.stdout).toBe(0);
        views.push(r.stdout + r.stderr);
      }
    // A player's roll with the same reason is no re-roll of the GM's.
    const mine = await bardoIn(
      dir,
      "roll",
      "1d4+987",
      "--who",
      "wren",
      "--reason",
      "zqvault ambush",
      "--json",
    );
    expect(mine.json?.warnings).toEqual([]);
    expect(mine.stdout).not.toContain("r-1");
    const all = views.join("\n");
    expect(all).not.toMatch(/zqvault|\br-1\b|\b(98[89]|99[01])\b/);
    const told = await bardoIn(dir, "history", "--gm", "--rolls", "--json");
    const rolls = (told.json!.data as { rolls: { id: string; gm?: boolean }[] })
      .rolls;
    expect(rolls.find((r) => r.id === "r-1")).toMatchObject({ gm: true });
    expect((await bardoIn(dir, "history", "--gm")).stdout).toContain(
      "zqvault ambush",
    );
    expect((await bardoIn(dir, "undo")).code).toBe(0); // the player's roll
    const undone = await bardoIn(dir, "undo");
    expect(undone.stdout).toContain("hidden from the party");
    expect(undone.stdout).not.toMatch(/zqvault|\b(98[89]|99[01])\b/);
    expect(
      diceLog(dir)
        .filter((l) => l.type === "void")
        .map((l) => l.id),
    ).toEqual(["r-2", "r-1"]);
  });
  it(
    "a GM-only roll's reason and total reach no player view (property)",
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.stringMatching(/^[a-z]{6,10}$/),
          fc.constantFrom("wren", "tamsin", null),
          async (word, who) => {
            const dir = copyExample();
            try {
              const token = `zz${word}`;
              const r = await bardoIn(
                dir,
                "roll",
                "50d1000+50d1000",
                ...(who ? ["--who", who] : []),
                "--gm",
                "--reason",
                token,
                "--json",
              );
              expect(r.code, r.stdout).toBe(0);
              const total = (r.json!.data as { total: number }).total;
              const outs: string[] = [];
              for (const args of [
                ["history"],
                ["history", "--rolls"],
                ["history", "--as", "wren"],
                ["history", "--rolls", "--as", "tamsin"],
                ["scene"],
                ["check"],
              ])
                for (const json of [false, true])
                  outs.push(
                    (await bardoIn(dir, ...args, ...(json ? ["--json"] : [])))
                      .stdout,
                  );
              expect(outs.join("\n")).not.toContain(token);
              // The player's own rolls echo their own reason, and nothing of the GM's roll.
              for (const args of [
                ["roll", "1d6", "--who", "wren", "--reason", token, "--json"],
                ["roll", "bad", "--reason", token],
                ["roll", "bad", "--reason", token, "--json"],
              ])
                outs.push((await bardoIn(dir, ...args)).stdout);
              const all = outs.join("\n");
              expect(all).not.toMatch(new RegExp(`\\b${total}\\b`));
              for (const o of outs) expect(o).not.toMatch(/\br-1\b|REROLL/);
            } finally {
              cleanup(join(dir, ".."));
            }
          },
        ),
        { numRuns: 8 },
      );
    },
    60_000 * SLOW,
  );
});

describe("rules with natural faces", () => {
  it("drafts, shows, approves and rolls one; changing a natural face needs approval again", async () => {
    const dir = fresh();
    const add = await bardoIn(
      dir,
      "rules",
      "add",
      "strike",
      "--roll",
      "d20+WITS",
      "--band",
      "15+:hit",
      "--band=-14:miss",
      "--natural-top",
      "20",
      "--natural-bottom",
      "1",
    );
    expect(add.code, add.stdout + add.stderr).toBe(0);
    expect(add.stdout).toContain("a natural 20 gives the top band");
    const shown = await bardoIn(dir, "rules", "show", "strike");
    expect(shown.stdout).toContain("A natural 1 gives the bottom band.");
    expect((await bardoIn(dir, "rules", "approve", "strike")).code).toBe(0);
    const r = await bardoIn(
      dir,
      "roll",
      "--check",
      "strike",
      "--who",
      "wren",
      "--json",
    );
    expect(r.json).toMatchObject({ ok: true, data: { check: "strike" } });
    const file = join(dir, "rules/strike.md");
    const text = readFileSync(file, "utf8");
    const { writeFileSync } = await import("node:fs");
    writeFileSync(file, text.replace("natural_top: 20", "natural_top: 19"));
    const changed = await bardoIn(
      dir,
      "roll",
      "--check",
      "strike",
      "--who",
      "wren",
      "--json",
    );
    expect(changed.json).toMatchObject({
      ok: false,
      error: { code: "CHECK_CHANGED" },
    });
    const bad = await bardoIn(
      dir,
      "rules",
      "add",
      "other",
      "--roll",
      "2d6",
      "--band",
      "7+:hit",
      "--band=-6:miss",
      "--natural-top",
      "12",
      "--json",
    );
    expect(bad.json).toMatchObject({ ok: false, error: { code: "USAGE" } });
  });
});
