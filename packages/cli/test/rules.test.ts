// rules add|approve|list|show and roll --check, end to end, in-process.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample, lines } from "./helpers.ts";

const made: string[] = [];
const campaign = () => {
  const d = copyExample();
  made.push(join(d, ".."));
  return d;
};
afterAll(() => {
  for (const d of made) cleanup(d);
});
const json = async (dir: string, ...args: string[]) =>
  (await bardoIn(dir, ...args, "--json")).json as {
    ok: boolean;
    data: Record<string, unknown>;
    error?: { code: string };
    warnings: { code: string }[];
  };
const errorOf = async (dir: string, ...args: string[]) =>
  (await json(dir, ...args)).error?.code ?? "OK";

describe("rules", () => {
  it("a draft is refused, approval makes the same roll work and report a band", async () => {
    const dir = campaign();
    expect(
      await errorOf(dir, "roll", "--check", "notice", "--who", "wren"),
    ).toBe("CHECK_NOT_APPROVED");
    const list = await json(dir, "rules", "list");
    expect(list.data.rules).toEqual([
      expect.objectContaining({
        id: "notice",
        status: "draft",
        roll: "2d6+WITS",
        changed: false,
      }),
      expect.objectContaining({ id: "struggle", status: "draft" }),
    ]);
    const approved = await json(dir, "rules", "approve", "notice");
    expect(approved).toMatchObject({
      ok: true,
      data: { id: "notice", status: "approved", roll: "2d6+WITS" },
    });
    expect(readFileSync(join(dir, "rules/notice.md"), "utf8")).toMatch(
      /^status: approved$[\s\S]*^approved_hash: [0-9a-f]{64}$/m,
    );
    const r = await json(
      dir,
      "roll",
      "--check",
      "notice",
      "--who",
      "wren",
      "--reason",
      "Search the cellar",
    );
    expect(r.ok).toBe(true);
    expect(["success", "clue", "nothing"]).toContain(r.data.band);
    const dice = lines(join(dir, ".bardo/dice.jsonl"));
    expect(dice.at(-1)).toMatchObject({
      check: "notice",
      band: r.data.band,
      expr: "2d6+WITS",
    });
    const events = lines(join(dir, ".bardo/events.jsonl"));
    expect(events.at(-1)).toMatchObject({
      command: "roll",
      data: { check: "notice", band: r.data.band },
    });
    // approving again is a no-op
    const again = await bardoIn(dir, "rules", "approve", "notice");
    expect(again.stdout).toMatch(/already approved/);
    expect((await json(dir, "check")).data.errors).toEqual([]);
  });

  it("a hand edit after approval is CHECK_CHANGED in roll and an error in check; re-approval fixes both", async () => {
    const dir = campaign();
    await json(dir, "rules", "approve", "notice");
    const p = join(dir, "rules/notice.md");
    writeFileSync(
      p,
      readFileSync(p, "utf8").replace("10+:", "9+:").replace("7-9:", "7-8:"),
    );
    expect(
      await errorOf(dir, "roll", "--check", "notice", "--who", "wren"),
    ).toBe("CHECK_CHANGED");
    const check = await bardoIn(dir, "check", "--json");
    expect(check.code).toBe(2);
    expect(
      (
        check.json as unknown as { data: { errors: { code: string }[] } }
      ).data.errors.map((e) => e.code),
    ).toContain("CHECK_CHANGED");
    expect((await json(dir, "rules", "list")).data.rules).toEqual([
      expect.objectContaining({ id: "notice", changed: true }),
      expect.objectContaining({ id: "struggle", changed: false }),
    ]);
    await json(dir, "rules", "approve", "notice");
    expect(
      await errorOf(
        dir,
        "roll",
        "--check",
        "notice",
        "--who",
        "wren",
        "--reason",
        "again",
      ),
    ).toBe("OK");
    const after = await json(dir, "check");
    expect(after.data.errors).toEqual([]);
    // the re-approval wrote the file, so it is not a hand edit any more
    expect(
      (after.data.warnings as { code: string }[]).map((w) => w.code),
    ).not.toContain("HAND_EDIT");
  });

  it("a rule marked approved by hand is refused: only bardo rules approve counts", async () => {
    const dir = campaign();
    const p = join(dir, "rules/notice.md");
    writeFileSync(
      p,
      readFileSync(p, "utf8").replace("status: draft", "status: approved"),
    );
    expect(
      await errorOf(dir, "roll", "--check", "notice", "--who", "wren"),
    ).toBe("CHECK_CHANGED");
  });

  it("rules add drafts a check that can be shown, approved and used; undo restores the draft", async () => {
    const dir = campaign();
    const add = await json(
      dir,
      "rules",
      "add",
      "climb",
      "--roll",
      "2d6+GRIT",
      "--band",
      "10+:up,7-9:slip",
      "--band=-6:fall",
      "--text",
      "Roll to climb a wall.",
    );
    expect(add).toMatchObject({
      ok: true,
      data: { id: "climb", status: "draft", roll: "2d6+GRIT" },
    });
    expect(await errorOf(dir, "rules", "add", "climb", "--roll", "2d6")).toBe(
      "RULE_EXISTS",
    );
    const show = await bardoIn(dir, "rules", "show", "climb");
    expect(show.stdout).toMatch(/climb \(draft\): roll 2d6\+GRIT/);
    expect(show.stdout).toMatch(/Roll to climb a wall/);
    await json(dir, "rules", "approve", "climb");
    const undo = await json(dir, "undo");
    expect(undo.ok).toBe(true);
    expect(
      await errorOf(dir, "roll", "--check", "climb", "--who", "tamsin"),
    ).toBe("CHECK_NOT_APPROVED");
  });

  it("show keeps the GM-only part out of the party view, text and JSON", async () => {
    const dir = campaign();
    const p = join(dir, "rules/notice.md");
    writeFileSync(
      p,
      `${readFileSync(p, "utf8")}\n## GM only\n\nGMMARK-RULE: the cellar always has a clue.\n`,
    );
    for (const args of [
      ["rules", "show", "notice"],
      ["rules", "show", "notice", "--json"],
      ["rules", "list", "--json"],
    ]) {
      const r = await bardoIn(dir, ...args);
      expect(r.stdout).not.toContain("GMMARK-RULE");
    }
    const gm = await bardoIn(dir, "rules", "show", "notice", "--gm");
    expect(gm.stdout).toMatch(/^GM VIEW \(spoilers\)/);
    expect(gm.stdout).toContain("GMMARK-RULE");
  });

  it("history shows an approval to the party, and the check and band of a roll", async () => {
    const dir = campaign();
    await json(dir, "rules", "approve", "notice");
    await json(dir, "roll", "--check", "notice", "--who", "wren");
    const h = await bardoIn(dir, "history");
    expect(h.stdout).toMatch(/rules: The player approved the check notice/);
    expect(h.stdout).toMatch(/wren rolled notice \(2d6\+WITS\) = \d+: \w+/);
  });
});
