// The guide in two parts (issue #9): AGENTS.md and the skill hold the core, and
// `bardo guide <topic>` prints the rest; `--all` prints both. GEMINI.md points Gemini CLI at
// AGENTS.md, as CLAUDE.md does Claude Code.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MODULE_IDS } from "@bardo/core";
import { afterAll, describe, expect, it } from "vitest";
import {
  agentsGuide,
  guideAll,
  guideTopic,
  skillGuide,
  TOPICS,
} from "../src/templates/guide.ts";
import { bardoIn, cleanup, tempDir } from "./helpers.ts";

const made: string[] = [];
const fresh = async (...modules: string[]) => {
  const root = tempDir();
  made.push(root);
  const dir = join(root, "camp");
  expect((await bardoIn(dir, "init", dir, "--name", "Topics")).code).toBe(0);
  if (modules.length)
    expect((await bardoIn(dir, "module", "on", ...modules)).code).toBe(0);
  return dir;
};
afterAll(() => {
  for (const d of made) cleanup(d);
});

/**
 * Every sentence of the guide before the split that names a secrecy rule (`--gm`, secret,
 * hidden, reveal, leak, shown as, GM only and the like), word for word, as review.md §9 found
 * them. The split moved them; none may be dropped or reworded without this list changing too.
 */
const SECRECY: readonly string[] = JSON.parse(
  readFileSync(
    new URL("./fixtures/guide-secrecy-sentences.json", import.meta.url),
    "utf8",
  ),
);

describe("the guide's core and topics", () => {
  it("keeps every secrecy sentence of the guide before the split, word for word", () => {
    expect(SECRECY.length).toBe(285);
    const all = guideAll("X", MODULE_IDS);
    expect(SECRECY.filter((s) => !all.includes(s))).toEqual([]);
    // the one reworded: the scene step's brief, in the core
    expect(agentsGuide("X", [])).toContain(
      "run `bardo brief --gm` and read it silently (it is your memory of the campaign, never the player's)",
    );
  });
  it("keeps in the core what small models missed without it (Haiku playtests on PR #17)", () => {
    const core = agentsGuide("X", MODULE_IDS);
    for (const s of [
      // they read every campaign file with cat on the first turn
      "Never read the campaign's files to learn what is going on: ask Bardo.",
      "many setups allow only plain `bardo` commands",
      "not shell commands such as `ls`, `find` or `cat`, which such a setup refuses",
      // they named two NPCs that shared one shown-as by their hidden names
      "Make each `--shown-as` tell that NPC apart from the others the party can see",
      "A command's reply is the party's view of what it did too",
    ])
      expect(core, s).toContain(s);
    // the skill holds the hard rules too
    expect(skillGuide()).toContain(
      "many setups allow only plain `bardo` commands",
    );
  });
  it("AGENTS.md leaves Codex 16 KiB or more for the owner's notes, with every module on or none", () => {
    for (const on of [MODULE_IDS, []])
      expect(
        Buffer.byteLength(agentsGuide("The Millbrook Bell", on)),
      ).toBeLessThan(16 * 1024);
  });
  it("names every topic it has, and each topic once in its table", () => {
    const g = agentsGuide("X", MODULE_IDS);
    for (const id of TOPICS)
      expect(g.split(`| \`${id}\` |`).length - 1, id).toBe(1);
    expect(guideTopic("nothing", MODULE_IDS)).toBeNull();
  });
});

describe("bardo guide <topic> and --all", () => {
  it("prints each topic for the campaign's modules, in text and --json", async () => {
    const dir = await fresh("combat");
    for (const id of TOPICS) {
      const r = await bardoIn(dir, "guide", id);
      expect(r.code, `${id}: ${r.stderr}`).toBe(0);
      expect(`${r.stdout.trimEnd()}\n`, id).toBe(guideTopic(id, ["combat"]));
    }
    expect((await bardoIn(dir, "guide", "world", "--json")).json).toMatchObject(
      {
        ok: true,
        command: "guide",
        data: {
          modulesOn: ["combat"],
          guideTopic: "world",
          guideText: guideTopic("world", ["combat"]),
        },
      },
    );
    // an off module's topic says it is off, and how it comes on
    expect((await bardoIn(dir, "guide", "world")).stdout).toContain(
      "The World module is off in this campaign. Switch it on only with the player's yes: `bardo module on world`.",
    );
    expect((await bardoIn(dir, "guide", "combat")).stdout).not.toContain(
      "module is off",
    );
  });
  it("--all prints the core and every topic of the modules that are on", async () => {
    const dir = await fresh("combat");
    const r = await bardoIn(dir, "guide", "--all");
    expect(r.code).toBe(0);
    expect(`${r.stdout.trimEnd()}\n`).toBe(guideAll("Topics", ["combat"]));
    expect(r.stdout).toContain("## Fights");
    expect(r.stdout).not.toContain("## The world");
  });
  it("refuses an unknown topic, naming the topics, and a topic with --all or --write", async () => {
    const dir = await fresh();
    const unknown = await bardoIn(dir, "guide", "dragons", "--json");
    expect(unknown.code).toBe(1);
    expect(unknown.json).toMatchObject({
      ok: false,
      error: { code: "USAGE" },
    });
    expect(JSON.stringify(unknown.json)).toContain(TOPICS.join(", "));
    for (const args of [
      ["rolls", "--all"],
      ["rolls", "--write"],
      ["--all", "--write"],
    ]) {
      const r = await bardoIn(dir, "guide", ...args, "--json");
      expect(r.code, args.join(" ")).toBe(1);
      expect(r.json).toMatchObject({ ok: false, error: { code: "USAGE" } });
    }
  });
});

describe("GEMINI.md", () => {
  it("init writes it beside CLAUDE.md: one line that loads AGENTS.md", async () => {
    const dir = await fresh();
    expect(readFileSync(join(dir, "GEMINI.md"), "utf8")).toBe("@AGENTS.md\n");
    expect(readFileSync(join(dir, "CLAUDE.md"), "utf8")).toBe("@AGENTS.md\n");
  });
  it("guide --write writes a missing one and keeps one that is there", async () => {
    const dir = await fresh();
    cleanup(join(dir, "GEMINI.md"));
    const wrote = await bardoIn(dir, "guide", "--write", "--json");
    expect(wrote.json).toMatchObject({
      ok: true,
      data: { geminiWritten: true },
    });
    expect(readFileSync(join(dir, "GEMINI.md"), "utf8")).toBe("@AGENTS.md\n");
    expect((await bardoIn(dir, "guide", "--write")).stdout).not.toContain(
      "GEMINI.md",
    );
    writeFileSync(join(dir, "GEMINI.md"), "My own.\n");
    const kept = await bardoIn(dir, "guide", "--write", "--json");
    expect(kept.json).toMatchObject({
      ok: true,
      data: { geminiWritten: false },
    });
    expect(readFileSync(join(dir, "GEMINI.md"), "utf8")).toBe("My own.\n");
  });
});
