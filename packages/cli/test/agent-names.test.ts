// Ids that name an agent instruction file (claude, agents, gemini): refused as an explicit id,
// steered around when derived, and survived when an older campaign already holds such a file.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample, snapshot } from "./helpers.ts";

const made: string[] = [];
const campaign = () => {
  const d = copyExample();
  made.push(join(d, ".."));
  return d;
};
afterAll(() => {
  for (const d of made) cleanup(d);
});

const secretNpc =
  '---\nbardo: npc\nid: claude\nname: "Quillon Marsh"\nshown_as: "a hooded pilgrim"\nsecret:\n  carries: "the cellar key"\n---\nQuillon Marsh holds the cellar key.\n';

describe("bardo add", () => {
  it("calls a character Claude and stores it as claude-2, shown as Claude", async () => {
    const dir = campaign();
    const r = await bardoIn(dir, "add", "npc", "Claude", "--json");
    expect(r.code).toBe(0);
    const text = readFileSync(join(dir, "npcs", "claude-2.md"), "utf8");
    expect(text).toMatch(/^id: claude-2$/m);
    expect(text).toMatch(/^name: "Claude"$/m);
  });

  it("derives agents-2 for a hidden NPC shown as The Agents", async () => {
    const dir = campaign();
    const r = await bardoIn(
      dir,
      "add",
      "npc",
      "Vexa Roth",
      "--shown-as",
      "The Agents",
      "--json",
    );
    expect(r.code).toBe(0);
    expect(readFileSync(join(dir, "npcs", "agents-2.md"), "utf8")).toMatch(
      /^shown_as: "The Agents"$/m,
    );
  });

  it("refuses an explicit id, in any case, and writes nothing", async () => {
    const dir = campaign();
    const before = snapshot(dir);
    for (const id of ["claude", "Agents", "GEMINI"]) {
      const r = await bardoIn(
        dir,
        "add",
        "npc",
        "Claude",
        "--id",
        id,
        "--json",
      );
      expect(r.code, id).not.toBe(0);
      expect(JSON.stringify(r.json)).toMatch(
        /agent instruction file name such as claude, agents or gemini/,
      );
    }
    expect(snapshot(dir)).toEqual(before);
  });
});

describe("a campaign that already holds npcs/claude.md", () => {
  const withFile = () => {
    const dir = campaign();
    mkdirSync(join(dir, "npcs"), { recursive: true });
    writeFileSync(join(dir, "npcs", "claude.md"), secretNpc);
    return dir;
  };

  it("check warns with a fix and shows no hidden name or secret", async () => {
    const dir = withFile();
    const r = await bardoIn(dir, "check", "--json");
    const said = JSON.stringify(r.json);
    expect(said).toContain("AGENT_FILE_NAME");
    expect(said).toMatch(/[Rr]ename/);
    for (const hidden of ["Quillon", "Marsh", "cellar key", "hooded pilgrim"])
      expect(said).not.toContain(hidden);
    expect(r.stdout).not.toMatch(/Quillon|cellar key/);
  });

  it("other commands still run and leave the file alone", async () => {
    const dir = withFile();
    for (const args of [
      ["time", "--json"],
      ["history", "--json"],
      ["scene", "--json"],
      ["add", "npc", "Claude", "--json"],
    ]) {
      const r = await bardoIn(dir, ...args);
      expect(r.json?.ok, `${args.join(" ")}: ${r.stdout}`).toBe(true);
      expect(r.stderr).not.toMatch(/Unsafe path|at .*\.ts:\d+/);
    }
    expect(readFileSync(join(dir, "npcs", "claude.md"), "utf8")).toBe(
      secretNpc,
    );
  });
});
