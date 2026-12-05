// Issue #77 (world-simulation audit), first part: a place's conditions never showed in the scene,
// route said no route where travel then went, discover wrote one sentence twice, and the weather
// line gave a travel percent that travel did not use.
import { cpSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, tempDir } from "./helpers.ts";

const SALT = fileURLToPath(
  new URL("../../../examples/the-salt-road", import.meta.url),
);
const AT = "drosdraedale-0a114e";
const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
const salt = () => {
  const home = tempDir();
  made.push(home);
  const dir = join(home, "c");
  cpSync(SALT, dir, { recursive: true });
  return dir;
};
const ok = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r;
};

describe("world messages (issue #77)", () => {
  it("shows a place's conditions in the scene, with their time left", async () => {
    const dir = salt();
    await ok(dir, "condition", AT, "add", "flooded", "--for", "3d");
    for (const args of [["scene"], ["scene", "--as", "oda"], ["scene", "--gm"]])
      expect((await ok(dir, ...args)).stdout, args.join(" ")).toContain(
        "Conditions: flooded (3d left)",
      );
  });
  // PR #93 review: a condition added where no party member stands is the party's only once it
  // arrives and meets it, as a person's is
  it("hides a place's condition added while the party is away, until it arrives", async () => {
    const dir = salt();
    await ok(dir, "condition", "raedaegard-bf58b7", "add", "haunted");
    await ok(dir, "travel", "oda", "pell", "--to", "aesvawick-55c253");
    expect((await ok(dir, "scene")).stdout).not.toContain("haunted");
    await ok(dir, "travel", "oda", "pell", "--to", "raedaegard-bf58b7");
    expect((await ok(dir, "scene")).stdout).toContain("Conditions: haunted");
  });
  it("says a route is not on the party's map, where travel then finds one", async () => {
    const dir = salt();
    await ok(dir, "module", "on", "exploration");
    const r = await bardoIn(
      dir,
      "route",
      "oda",
      "pell",
      "--to",
      "vaesbrodale-6f0f28",
      "--json",
    );
    expect(r.json).toMatchObject({
      error: {
        code: "NO_ROUTE",
        message: expect.stringContaining("on the party's map"),
      },
    });
    await ok(dir, "travel", "oda", "pell", "--to", "vaesbrodale-6f0f28");
  });
  it("discover teaches each thing once: the way, and the secret place", async () => {
    const dir = salt();
    await ok(dir, "module", "on", "exploration");
    await ok(dir, "add", "place", "Cave", "--gm");
    await ok(dir, "exit", AT, "cave", "--minutes", "30", "--gm");
    await ok(dir, "discover", "cave");
    const asserts = readFileSync(join(dir, "knowledge/oda.md"), "utf8")
      .split("\n")
      .filter((l) => /Cave/.test(l));
    expect(asserts.length).toBe(
      new Set(asserts.map((l) => l.replace(/<!--.*-->/, "").trim())).size,
    );
  });
  it("gives no travel percent while the exploration module is off", async () => {
    const dir = salt();
    expect((await ok(dir, "scene")).stdout).not.toMatch(/\(travel \d+%\)/);
    await ok(dir, "module", "on", "exploration");
    expect((await ok(dir, "scene")).stdout).toMatch(/\(travel \d+%\)/);
  });
});
