// Issue #77 item 8 (wording): thing on a character, counter =-N, the brief's heading with no
// session running, the guide's time reply, and a scheduled firing's full stop.
import { cpSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, tempDir } from "./helpers.ts";

const SALT = fileURLToPath(
  new URL("../../../examples/the-salt-road", import.meta.url),
);
const GUIDE = fileURLToPath(
  new URL("../src/templates/guide.ts", import.meta.url),
);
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

describe("wording (issue #77)", () => {
  it("thing says a known character is no thing, and an unknown id is nothing", async () => {
    const dir = salt();
    const oda = await bardoIn(dir, "thing", "oda", "--json");
    expect(oda.json).toMatchObject({
      error: { message: "Oda is a character, not a thing." },
    });
    const brannoc = await bardoIn(dir, "thing", "brannoc", "--json");
    expect(brannoc.json).toMatchObject({
      error: { message: "Brannoc is an NPC, not a thing." },
    });
    // an NPC the party has never met reads as nothing at all: no answer confirms it is there
    expect(
      (await bardoIn(dir, "add", "npc", "Vessa", "--at", "aesvawick-55c253"))
        .code,
    ).toBe(0);
    for (const id of ["nosuch", "vessa"]) {
      const r = await bardoIn(dir, "thing", id, "--json");
      expect(r.json, id).toMatchObject({
        error: { message: `Nothing has the id “${id}”.` },
      });
    }
  });
  it("counter =-N sets a counter below 0", async () => {
    const dir = salt();
    const r = await bardoIn(dir, "counter", "oda", "hp", "=-5");
    expect(r.code, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain("-> -5");
  });
  it("the brief's heading says what it counts from with no session running", async () => {
    const dir = salt();
    const brief = (await bardoIn(dir, "brief")).stdout;
    expect(brief).not.toContain("## Since the session began");
    expect(brief).toMatch(/## Since the (last session|campaign) began/);
  });
  it("a scheduled firing reads as a sentence, and the guide quotes the time reply", async () => {
    const dir = salt();
    await bardoIn(dir, "time", "schedule", "The bell tolls", "--in", "5m");
    const r = await bardoIn(dir, "time", "advance", "10m", "--reason", "y");
    expect(r.stdout).toContain("The bell tolls. Witnesses:");
    const said = (await bardoIn(dir, "time", "advance", "10m", "--reason", "z"))
      .stdout;
    expect(said).toMatch(/^Time passes \(10m\)\. It is now /m);
    // the guide no longer says time advance prints the line it leaves in the party's history
    const guide = readFileSync(GUIDE, "utf8");
    expect(guide).not.toContain("that \\`time advance\\` prints");
    expect(guide).toContain(
      "line that \\`time advance\\` leaves in their history",
    );
  });
});
