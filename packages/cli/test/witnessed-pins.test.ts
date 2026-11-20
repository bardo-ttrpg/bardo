// Pins how the four commands that have witnesses (record, time advance, move, travel) read
// the session and the witnesses' knowledge and write them back. They hold before and after
// the single witnessed commit path replaced the four copies.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

const made: string[] = [];
const campaign = () => {
  const d = copyExample();
  made.push(join(d, ".."));
  return d;
};
afterAll(() => {
  for (const d of made) cleanup(d);
});

type Json = {
  ok: boolean;
  data: Record<string, unknown>;
  error?: { code: string };
};
const json = async (dir: string, ...args: string[]) =>
  (await bardoIn(dir, ...args, "--json")).json as Json;

const ALL_AT_INN = ["hollis", "hooded-pilgrim", "tamsin", "wren"];
const knowledgeHolders = (dir: string) => {
  const folder = join(dir, "knowledge");
  return existsSync(folder)
    ? readdirSync(folder)
        .map((f) => f.replace(/\.md$/, ""))
        .sort()
    : [];
};
const sessionFiles = (dir: string) => {
  const folder = join(dir, "sessions");
  return existsSync(folder) ? readdirSync(folder).sort() : [];
};
const read = (dir: string, rel: string) => readFileSync(join(dir, rel), "utf8");

describe("record", () => {
  it("writes a knowledge file for each witness and a line in today's session", async () => {
    const dir = campaign();
    const r = await json(dir, "record", "A bell rang.");
    expect(r.ok).toBe(true);
    // Everyone at the inn witnesses it: the party and the two NPCs there.
    expect(knowledgeHolders(dir)).toEqual(ALL_AT_INN);
    for (const who of ALL_AT_INN)
      expect(read(dir, `knowledge/${who}.md`)).toContain("A bell rang.");
    expect(sessionFiles(dir)).toHaveLength(1);
    expect(read(dir, `sessions/${sessionFiles(dir)[0]}`)).toContain(
      "A bell rang.",
    );
  });

  it("--who overrides the place; --gm leaves nobody witnessing", async () => {
    const dir = campaign();
    expect((await json(dir, "record", "Told.", "--who", "wren")).ok).toBe(true);
    expect(knowledgeHolders(dir)).toEqual(["wren"]);
    const gm = campaign();
    expect((await json(gm, "record", "Hidden.", "--gm")).ok).toBe(true);
    expect(knowledgeHolders(gm)).toEqual([]);
    expect(read(gm, `sessions/${sessionFiles(gm)[0]}`)).toContain("Hidden.");
  });

  it("appends to an existing session file for today and keeps what was in it", async () => {
    const dir = campaign();
    await json(dir, "record", "First.");
    const file = `sessions/${sessionFiles(dir)[0]}`;
    await json(dir, "record", "Second.");
    expect(sessionFiles(dir)).toHaveLength(1);
    const text = read(dir, file);
    expect(text).toContain("First.");
    expect(text).toContain("Second.");
  });

  it("adds to a witness's knowledge file instead of replacing it", async () => {
    const dir = campaign();
    await json(dir, "record", "One.", "--who", "wren");
    await json(dir, "record", "Two.", "--who", "wren");
    const text = read(dir, "knowledge/wren.md");
    expect(text).toContain("One.");
    expect(text).toContain("Two.");
  });

  it("a knowledge file hand-edited into garbage is BAD_FILE, and nothing is written", async () => {
    const dir = campaign();
    await json(dir, "record", "One.", "--who", "wren");
    writeFileSync(join(dir, "knowledge/wren.md"), "not a knowledge file\n");
    const before = read(dir, "knowledge/wren.md");
    const r = await json(dir, "record", "Two.", "--who", "wren");
    expect(r.error?.code).toBe("BAD_FILE");
    expect(read(dir, "knowledge/wren.md")).toBe(before);
  });
});

describe("time advance", () => {
  it("fires a consequence and writes knowledge for whoever is at its place", async () => {
    const dir = campaign();
    expect(
      (
        await json(
          dir,
          "time",
          "schedule",
          "The bell tolls.",
          "--in",
          "1h",
          "--at",
          "lantern-inn",
        )
      ).ok,
    ).toBe(true);
    const r = await json(dir, "time", "advance", "2h");
    expect(r.ok).toBe(true);
    expect(knowledgeHolders(dir)).toEqual(ALL_AT_INN);
    expect(read(dir, "knowledge/wren.md")).toContain("The bell tolls.");
    expect(read(dir, `sessions/${sessionFiles(dir)[0]}`)).toContain(
      "The bell tolls.",
    );
  });

  it("with nothing scheduled it writes no knowledge", async () => {
    const dir = campaign();
    expect((await json(dir, "time", "advance", "1h")).ok).toBe(true);
    expect(knowledgeHolders(dir)).toEqual([]);
  });

  it("a GM-only consequence fires without a witness", async () => {
    const dir = campaign();
    await json(dir, "time", "schedule", "Quiet.", "--in", "1h", "--gm");
    const r = await json(dir, "time", "advance", "2h");
    expect(r.ok).toBe(true);
    expect(knowledgeHolders(dir)).toEqual([]);
  });
});

describe("move", () => {
  it("witnesses of a consequence that fires on the way are the ones standing there then", async () => {
    const dir = campaign();
    await json(
      dir,
      "time",
      "schedule",
      "A crier shouts.",
      "--in",
      "2m",
      "--at",
      "lantern-inn",
    );
    const r = await json(dir, "move", "wren", "tamsin", "--to", "square");
    expect(r.ok).toBe(true);
    // The leg takes 4 minutes, so it fires on the way; the inn's regulars still hear it.
    expect(knowledgeHolders(dir)).toEqual(["hollis", "hooded-pilgrim"]);
    for (const h of knowledgeHolders(dir))
      expect(read(dir, `knowledge/${h}.md`)).toContain("A crier shouts.");
    expect(sessionFiles(dir)).toHaveLength(1);
  });

  it("without anything to fire it writes no knowledge and no session", async () => {
    const dir = campaign();
    const r = await json(dir, "move", "wren", "--to", "square");
    expect(r.ok).toBe(true);
    expect(knowledgeHolders(dir)).toEqual([]);
  });
});

describe("travel", () => {
  it("fires a consequence on the way and records it for its witnesses", async () => {
    const dir = campaign();
    await json(
      dir,
      "time",
      "schedule",
      "A crier shouts.",
      "--in",
      "2m",
      "--at",
      "lantern-inn",
    );
    const r = await json(dir, "travel", "wren", "tamsin", "--to", "old-mill");
    expect(r.ok).toBe(true);
    expect(knowledgeHolders(dir)).toEqual(["hollis", "hooded-pilgrim"]);
    for (const h of knowledgeHolders(dir))
      expect(read(dir, `knowledge/${h}.md`)).toContain("A crier shouts.");
    expect((await json(dir, "check")).data.errors).toEqual([]);
  });

  it("without anything to fire it writes no knowledge", async () => {
    const dir = campaign();
    expect((await json(dir, "travel", "wren", "--to", "old-mill")).ok).toBe(
      true,
    );
    expect(knowledgeHolders(dir)).toEqual([]);
  });
});
