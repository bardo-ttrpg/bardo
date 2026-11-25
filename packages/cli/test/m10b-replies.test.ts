// A command's reply is a player view (docs/perception.md, "Replies"): the party's sight of the
// event it made. A move or journey the party did not go on replies with only the line the party
// read of it, never where anyone went, by what way, or why; --gm replies as the GM's view.
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
const example = async () => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  await bardoIn(dir, "setup", "done");
  return dir;
};
const run = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  const j = await bardoIn(dir, "history", "-n", "1", "--json");
  expect(j.code).toBe(0);
  return r.stdout + r.stderr;
};

describe("move's and travel's replies are the party's sight of them", () => {
  it("an NPC leaving the party's sight: the reply says they leave, not where to or why", async () => {
    const dir = await example();
    const out = await run(
      dir,
      "move",
      "hollis",
      "--to",
      "square",
      "--reason",
      "an errand",
    );
    expect(out).toContain("Hollis leaves.");
    expect(out).not.toMatch(/square|Millbrook|errand/i);
    const json = await bardoIn(dir, "undo");
    expect(json.code).toBe(0);
    const j = await bardoIn(
      dir,
      "move",
      "hollis",
      "--to",
      "square",
      "--reason",
      "an errand",
      "--json",
    );
    expect(j.json?.ok).toBe(true);
    const data = JSON.stringify(j.json?.data);
    expect(data).not.toMatch(/square|Millbrook|errand/i);
    expect(j.json?.data).toMatchObject({ seen: false });
  }, 60_000);

  it("a forced move far from the party: the reply shows nothing of it but the clock", async () => {
    const dir = await example();
    await run(dir, "move", "hollis", "--to", "square");
    const out = await run(
      dir,
      "move",
      "hollis",
      "--to",
      "old-mill",
      "--force",
      "--reason",
      "a secret door",
    );
    expect(out).toContain("No party member saw it");
    expect(out).not.toMatch(/Hollis|mill|secret door/i);
    expect(out).toContain("It is now");
  }, 60_000);

  it("a far journey: no route, no legs", async () => {
    const dir = await example();
    await run(dir, "move", "hollis", "--to", "square");
    const out = await run(dir, "travel", "hollis", "--to", "ford");
    expect(out).not.toMatch(/leg|Ford|Millbrook/i);
  }, 60_000);

  it("an NPC arriving where the party is: the reply says they arrive, not from where", async () => {
    const dir = await example();
    await run(dir, "move", "hollis", "--to", "square");
    const out = await run(dir, "move", "hollis", "--to", "lantern-inn");
    expect(out).toContain("Hollis arrives.");
    expect(out).not.toMatch(/Millbrook|square/i);
  }, 60_000);

  it("a move the party goes on, and any move with --gm, replies in full as before", async () => {
    const dir = await example();
    const own = await run(dir, "move", "wren", "--to", "square");
    expect(own).toContain("Wren moved to Millbrook Square (4 min).");
    const gm = await run(
      dir,
      "move",
      "hollis",
      "--to",
      "square",
      "--reason",
      "an errand",
      "--gm",
    );
    expect(gm).toContain("Hollis moved to Millbrook Square (4 min).");
  }, 60_000);
});
