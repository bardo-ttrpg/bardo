// Ids that name an agent instruction file (claude, agents, agent, gemini, qwen): refused as an
// explicit id, steered around when derived. A campaign that already holds such a file is read
// like any other; only a write to it is refused, with its own code.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample, lines, snapshot } from "./helpers.ts";

const made: string[] = [];
const campaign = () => {
  const d = copyExample();
  made.push(join(d, ".."));
  return d;
};
afterAll(() => {
  for (const d of made) cleanup(d);
});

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

  it("keeps con-x for a device name shown as Con", async () => {
    const dir = campaign();
    const r = await bardoIn(
      dir,
      "add",
      "npc",
      "Vexa Roth",
      "--shown-as",
      "Con",
      "--json",
    );
    expect(r.code).toBe(0);
    expect(readFileSync(join(dir, "npcs", "con-x.md"), "utf8")).toMatch(
      /^id: con-x$/m,
    );
  });

  it("refuses an explicit id, in any case, and writes nothing", async () => {
    const dir = campaign();
    const before = snapshot(dir);
    for (const id of ["claude", "Agents", "GEMINI", "agent", "qwen"]) {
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
        /agent instruction file name such as claude, agents, agent, gemini or qwen/,
      );
    }
    expect(snapshot(dir)).toEqual(before);
  });
});

describe("a campaign that already holds files named claude, agents or gemini", () => {
  const keep =
    '---\nbardo: place\nid: claude\nname: "The Keep"\n---\nA keep.\n';
  const hero =
    '---\nbardo: character\nid: hero\nname: "Hero"\nat: claude\n---\n';
  const lord =
    '---\nbardo: npc\nid: gemini\nname: "Lord Vex"\nat: claude\ncounters:\n  hp: 4\n---\n';
  const secretNpc =
    '---\nbardo: npc\nid: agents\nname: "Quillon Marsh"\nshown_as: "a hooded pilgrim"\nat: claude\nsecret:\n  carries: "the cellar key"\n---\nA pilgrim.\n';
  const rule =
    "---\nbardo: rule\nid: gemini\nstatus: draft\nroll: 2d6\n---\nSneak.\n";
  const withFiles = () => {
    const dir = campaign();
    const put = (rel: string, text: string) =>
      writeFileSync(join(dir, rel), text);
    put("places/claude.md", keep);
    put("characters/hero.md", hero);
    put("npcs/gemini.md", lord);
    put("npcs/agents.md", secretNpc);
    put("rules/gemini.md", rule);
    const config = JSON.parse(readFileSync(join(dir, "bardo.json"), "utf8"));
    config.party = ["hero"];
    writeFileSync(join(dir, "bardo.json"), JSON.stringify(config, null, 2));
    return dir;
  };

  it("loads them: scene finds the place, references resolve, check has no error", async () => {
    const dir = withFiles();
    const scene = await bardoIn(dir, "scene", "--json");
    expect(scene.json?.ok, scene.stdout).toBe(true);
    expect(scene.stdout).toContain("The Keep");
    expect(scene.stdout).not.toContain("Nowhere");
    const check = await bardoIn(dir, "check", "--json");
    expect(check.code, check.stdout).toBe(0);
    expect(check.stdout).not.toContain("UNKNOWN_REFERENCE");
    const bob = await bardoIn(
      dir,
      "add",
      "npc",
      "Bob",
      "--at",
      "claude",
      "--json",
    );
    expect(bob.json?.ok, bob.stdout).toBe(true);
  });

  it("check warns once per file with the fix and shows no hidden name or secret", async () => {
    const dir = withFiles();
    const r = await bardoIn(dir, "check", "--json");
    const said = JSON.stringify(r.json);
    expect(said.match(/AGENT_FILE_NAME/g)?.length).toBe(4);
    expect(said).toMatch(/[Rr]ename/);
    for (const hidden of ["Quillon", "Marsh", "cellar key", "hooded pilgrim"])
      expect(said).not.toContain(hidden);
  });

  it("rules in such a file are as usable as any other", async () => {
    const dir = withFiles();
    const list = await bardoIn(dir, "rules", "list", "--json");
    expect(list.stdout).toContain("gemini");
    const roll = await bardoIn(
      dir,
      "roll",
      "--check",
      "gemini",
      "--who",
      "hero",
      "--json",
    );
    expect(JSON.stringify(roll.json)).toContain("CHECK_NOT_APPROVED");
  });

  it("a write to one is refused with its own code, naming the file, and changes nothing", async () => {
    const dir = withFiles();
    const before = snapshot(dir);
    const r = await bardoIn(dir, "counter", "gemini", "hp", "=9", "--json");
    expect(r.code).toBe(2);
    const said = JSON.stringify(r.json);
    expect(said).toContain("AGENT_FILE_NAME");
    expect(said).toContain("npcs/gemini.md");
    expect(said).toMatch(/[Rr]ename/);
    expect(said).not.toMatch(/BAD_FILE|NOTHING_TO_UNDO|INTERNAL/);
    expect(snapshot(dir)).toEqual(before);
  });

  it("check --accept adopts them with their real hashes, never as a deletion", async () => {
    const dir = campaign();
    expect((await bardoIn(dir, "add", "npc", "Zed", "--json")).code).toBe(0);
    writeFileSync(join(dir, "rules", "gemini.md"), rule);
    const r = await bardoIn(dir, "check", "--accept", "--json");
    expect(r.code, r.stdout).toBe(0);
    const files = lines(join(dir, ".bardo", "events.jsonl")).flatMap(
      (e) => e.files as { path: string; after: string | null }[],
    );
    const mine = files.filter((f) => f.path === "rules/gemini.md");
    expect(mine.length).toBeGreaterThan(0);
    for (const f of mine) expect(f.after).not.toBeNull();
    const again = await bardoIn(dir, "check", "--json");
    expect(again.stdout).not.toContain("HAND_EDIT");
  });
});
