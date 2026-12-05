// Issue #68 item 2: a handout file held secrets and hidden names as written, and it is what the
// GM shows the player as it is: no view masks it.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(join(d, ".."));
});
const table = async () => {
  const dir = copyExample();
  made.push(dir);
  for (const args of [
    ["module", "on", "players"],
    ["player", "add", "Ann", "--plays", "wren"],
  ])
    expect((await bardoIn(dir, ...args)).code, args.join(" ")).toBe(0);
  return dir;
};

describe("a handout never holds what the party has not learned (issue #68)", () => {
  it("refuses a hidden name, writes nothing, and takes a handout without it", async () => {
    const dir = await table();
    const r = await bardoIn(
      dir,
      "handout",
      "Ann",
      "Sister Ide waits by the well.",
      "--json",
    );
    expect(r.json).toMatchObject({
      ok: false,
      error: { code: "HANDOUT_REVEALS" },
    });
    expect(existsSync(join(dir, "handouts/ann/1.md"))).toBe(false);
    const ok = await bardoIn(
      dir,
      "handout",
      "Ann",
      "A pilgrim waits by the well.",
    );
    expect(ok.code, ok.stdout + ok.stderr).toBe(0);
    expect(readFileSync(join(dir, "handouts/ann/1.md"), "utf8")).toContain(
      "A pilgrim",
    );
  });
  it("takes the name once the party has learned it", async () => {
    const dir = await table();
    expect(
      (
        await bardoIn(
          dir,
          "learn",
          "wren",
          "She is Sister Ide.",
          "--name",
          "hooded-pilgrim",
        )
      ).code,
    ).toBe(0);
    const r = await bardoIn(
      dir,
      "handout",
      "Ann",
      "Sister Ide waits by the well.",
    );
    expect(r.code, r.stdout + r.stderr).toBe(0);
  });
});
