// Issue #66 (PR #81 review): the lower-case rule applies where a name is read, not where it is
// stored, so re-roll keys still tell entities apart, case never hides a re-roll, and a name the
// party learns later reads as that name in history.

import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(join(d, ".."));
});
const campaign = async () => {
  const dir = copyExample();
  made.push(dir);
  for (const [name, shown] of [
    ["Corvin", "a hooded rider"],
    ["Élodie Marsh", "a quiet widow"],
  ] as const)
    expect(
      (
        await bardoIn(
          dir,
          "add",
          "npc",
          name,
          "--shown-as",
          shown,
          "--at",
          "lantern-inn",
        )
      ).code,
    ).toBe(0);
  return dir;
};
const rerolls = async (dir: string, ...flags: string[]) => {
  const r = await bardoIn(dir, "history", "--rolls", "--json", ...flags);
  return (
    r.json as unknown as { data: { rolls: { rerollOf: string | null }[] } }
  ).data.rolls.map((x) => x.rerollOf);
};

describe("hidden names written as words, in stored sights (issue #66)", () => {
  it("two rolls about two different hidden names are not a re-roll", async () => {
    const dir = await campaign();
    await bardoIn(
      dir,
      "roll",
      "d20",
      "--who",
      "wren",
      "--reason",
      "sneak past corvin",
    );
    const r = await bardoIn(
      dir,
      "roll",
      "d20",
      "--who",
      "wren",
      "--reason",
      "sneak past élodie marsh",
    );
    expect(r.stderr + r.stdout).not.toMatch(/REROLL/);
    expect(await rerolls(dir)).toEqual([null, null]);
  });
  it("the same roll with the name in another case is still a re-roll, for the party and the GM", async () => {
    const dir = await campaign();
    await bardoIn(
      dir,
      "roll",
      "d20",
      "--who",
      "wren",
      "--reason",
      "climb past corvin",
    );
    const r = await bardoIn(
      dir,
      "roll",
      "d20",
      "--who",
      "wren",
      "--reason",
      "climb past Corvin",
    );
    expect(r.stderr + r.stdout).toMatch(/REROLL/);
    expect((await rerolls(dir)).at(-1)).not.toBeNull();
    expect(await rerolls(dir)).toEqual(await rerolls(dir, "--gm"));
  });
  it("a name written in lower case reads [hidden], then the name once the party learns it", async () => {
    const dir = await campaign();
    await bardoIn(dir, "record", "Wren says she will wait for corvin.");
    const before = (await bardoIn(dir, "history")).stdout;
    expect(before).toContain("wait for [hidden]");
    expect(before).not.toMatch(/corvin|hooded rider/i);
    expect(
      (
        await bardoIn(
          dir,
          "learn",
          "wren",
          "He is Corvin.",
          "--name",
          "hooded-rider",
        )
      ).code,
    ).toBe(0);
    expect((await bardoIn(dir, "history", "--as", "wren")).stdout).toContain(
      "wait for Corvin",
    );
    expect((await bardoIn(dir, "history", "--as", "tamsin")).stdout).toContain(
      "wait for [hidden]",
    );
  });
});
