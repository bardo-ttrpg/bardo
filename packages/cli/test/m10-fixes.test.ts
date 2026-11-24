// The M10 review's findings, each pinned: a party character's own telling shows to the party; a
// clue's GM-only link leaves no trace in a player view; the recap leak check catches the GM's
// words and lets ordinary prose through; a party search covers only what the party knows; and the
// words Bardo reserves are the ones player views print.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
const example = () => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  return dir;
};
const ok = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args, "--json");
  expect(r.json?.ok, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(true);
  return r.json as unknown as {
    revision: number;
    data: Record<string, unknown>;
    warnings: { code: string; message: string }[];
  };
};
const text = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  return r.stdout + r.stderr;
};
const refused = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args, "--json");
  expect(r.json?.ok, `${args.join(" ")}: ${r.stdout}`).toBe(false);
  return r.json?.error as { code: string; message: string; hint?: string };
};

describe("P2-1: a party character's own telling", () => {
  it("shows in party history, in the teller's own history and in the session draft", async () => {
    const dir = example();
    await ok(dir, "move", "tamsin", "--to", "square");
    await ok(dir, "learn", "wren", "Hollis hides a debt ledger");
    await ok(dir, "session", "start");
    const r = await ok(dir, "tell", "wren", "hollis", "--about", "hollis");
    expect(r.data.partyHeard).toBe(true);
    expect(r.data.toldText).toEqual(["Hollis hides a debt ledger"]);
    for (const view of [
      ["history", "-n", "3"],
      ["history", "-n", "3", "--as", "wren"],
      ["session", "draft"],
    ])
      expect(await text(dir, ...view), view.join(" ")).toContain(
        "Wren told Hollis: Hollis hides a debt ledger",
      );
    // Tamsin was away: her own view does not hear it
    expect(
      await text(dir, "history", "-n", "3", "--as", "tamsin"),
    ).not.toContain("debt ledger");
  });
});

describe("P2-2: a clue's GM-only link", () => {
  it("leaves no trace in player views: a clue with a --gm link reads, once found, as one with no link", async () => {
    const views = async (gm: boolean) => {
      const dir = example();
      const add = await ok(
        dir,
        "clue",
        "add",
        "Flour on the cellar door",
        ...(gm ? ["--points-to", "q0", "--gm"] : []),
      );
      const id = String(add.data.clueId);
      const found = await bardoIn(
        dir,
        "clue",
        "found",
        id,
        "--by",
        "wren",
        "--json",
      );
      const out = [found.stdout.replace(/"(revision|seq)":\d+/g, "")];
      for (const v of [
        ["clue"],
        ["clue", "--as", "wren"],
        ["quest", "show", "q0"],
        ["search", "flour"],
      ])
        for (const j of [[], ["--json"]])
          out.push(
            (await text(dir, ...v, ...j)).replace(/"revision":\d+/g, ""),
          );
      return out;
    };
    const [plain, secret] = [await views(false), await views(true)];
    expect(secret.join("\n")).not.toMatch(/gmOnly/);
    expect(secret).toEqual(plain);
  });
});
