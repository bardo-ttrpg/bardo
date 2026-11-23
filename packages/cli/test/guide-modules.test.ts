// The adaptive guide (ADR 0004): a campaign's AGENTS.md covers the core and the modules that are
// on, is written again in the same command as module on|off and the modules answer, and keeps
// the owner's notes. The repo skill stays the full guide.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MODULE_IDS, MODULES } from "@bardo/core";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import {
  agentsGuide,
  NOTES_HEADING,
  readGuideFile,
  skillGuide,
} from "../src/templates/guide.ts";
import {
  bardoIn,
  cleanup,
  copyExample,
  copyShippedExample,
  tempDir,
} from "./helpers.ts";

const made: string[] = [];
const fresh = async () => {
  const root = tempDir();
  made.push(root);
  const dir = join(root, "camp");
  expect((await bardoIn(dir, "init", dir, "--name", "Core")).code).toBe(0);
  return dir;
};
afterAll(() => {
  for (const d of made) cleanup(d);
});

/** A command a module owns, as the guide would name it: `bardo fight`, `bardo world seed`. */
const MODULE_COMMANDS = MODULES.flatMap((m) =>
  m.commands.map((c) => ({ module: m.id, command: `bardo ${c}` })),
);
/** The example campaign's AGENTS.md as the last Bardo before modules wrote it. */
const BEFORE_MODULES = readFileSync(
  new URL("./fixtures/agents-before-modules.md", import.meta.url),
  "utf8",
);
const guideOf = (dir: string) => readFileSync(join(dir, "AGENTS.md"), "utf8");

describe("the guide, by modules", () => {
  it("a core-only campaign's AGENTS.md mentions no module command, section or error", () => {
    const g = agentsGuide("Core", []);
    for (const { command } of MODULE_COMMANDS) expect(g).not.toContain(command);
    for (const c of [
      "`fight`",
      "`world`",
      "## Fights",
      "## The world",
      "## Calendar",
      "## No combat rules",
    ])
      expect(g).not.toContain(c);
    for (const m of MODULES)
      for (const code of m.errors) expect(g).not.toContain(`| \`${code}\` |`);
    expect(g).toContain("## Modules");
    expect(g).toContain("| `MODULE_OFF` |");
  });
  it("each module's commands, sections and errors appear exactly when it is on", () => {
    for (const id of MODULE_IDS) {
      const g = agentsGuide("X", [id]);
      for (const { module, command } of MODULE_COMMANDS)
        expect(g.includes(command), `${id}: ${command}`).toBe(module === id);
      for (const m of MODULES)
        for (const code of m.errors)
          expect(g.includes(`| \`${code}\` |`), `${id}: ${code}`).toBe(
            m.id === id,
          );
    }
    expect(agentsGuide("X", ["combat"])).toMatch(
      /`quest deadline`, `set`, `give`, `fight`, and `counter` changes/,
    );
    expect(agentsGuide("X", ["world"])).toMatch(
      /Building stays open: `add`, `name`, `world`, `rules`/,
    );
  });
  it("the repo skill stays the full guide, with every module", () => {
    const skill = skillGuide();
    for (const { command } of MODULE_COMMANDS) expect(skill).toContain(command);
    for (const h of ["## Fights", "## The world", "## Calendar", "## Modules"])
      expect(skill).toContain(h);
    expect(skill).not.toContain("<!-- bardo:guide");
  });
});

describe("the guide file", () => {
  it("reads back what Bardo wrote: intact, its modules, and the owner's notes (property)", () => {
    const notes = fc
      .array(
        fc.oneof(
          fc.string({ maxLength: 40 }),
          fc.constantFrom("## A heading of mine", "- a list", ""),
        ),
        { maxLength: 6 },
      )
      .map((ls) => ls.join("\n").trim());
    fc.assert(
      fc.property(fc.subarray([...MODULE_IDS]), notes, (on, own) => {
        const g = readGuideFile(agentsGuide("Camp", on, own));
        expect(g).toEqual({ intact: true, modules: on, notes: own });
      }),
      { numRuns: 40 },
    );
  });
  it("any edit outside the notes is a hand edit; an edit inside them is not", () => {
    const text = agentsGuide("Camp", ["world"], "Mine.");
    expect(
      readGuideFile(text.replace("## Hard rules", "## Hard Rules")).intact,
    ).toBe(false);
    expect(readGuideFile(`${text}More of mine.\n`)).toMatchObject({
      intact: true,
      notes: "Mine.\nMore of mine.",
    });
    expect(
      readGuideFile(text.replace(NOTES_HEADING, "## My notes")).intact,
    ).toBe(false);
    expect(readGuideFile("# My own guide\n\nDo this.\n")).toEqual({
      intact: false,
      modules: null,
      notes: "",
    });
  });
  it("recognises the guide Bardo wrote before modules as its own", () => {
    expect(readGuideFile(BEFORE_MODULES)).toEqual({
      intact: true,
      modules: MODULE_IDS,
      notes: "",
    });
    expect(
      readGuideFile(BEFORE_MODULES.replace("## Hard rules", "## Rules")).intact,
    ).toBe(false);
  });
});

describe("AGENTS.md follows the modules", () => {
  it("is written again in the same command as module on|off, keeping the owner's notes", async () => {
    const dir = await fresh();
    expect(guideOf(dir)).toBe(agentsGuide("Core", []));
    await bardoIn(dir, "module", "on", "combat");
    expect(guideOf(dir)).toBe(agentsGuide("Core", ["combat"]));
    writeFileSync(
      join(dir, "AGENTS.md"),
      `${guideOf(dir)}\nThe player hates spiders.\n`,
    );
    await bardoIn(dir, "module", "on", "world");
    expect(guideOf(dir)).toBe(
      agentsGuide("Core", ["world", "combat"], "The player hates spiders."),
    );
    await bardoIn(dir, "undo");
    expect(guideOf(dir)).toBe(
      agentsGuide("Core", ["combat"], "The player hates spiders."),
    );
    await bardoIn(dir, "setup", "answer", "modules", "calendar");
    expect(guideOf(dir)).toBe(
      agentsGuide("Core", ["calendar"], "The player hates spiders."),
    );
  });
  it("a hand edit elsewhere is left as it is, with a warning; check says the guide is stale", async () => {
    const dir = await fresh();
    const edited = guideOf(dir).replace(
      "## Hard rules",
      "## Hard rules (mine)",
    );
    writeFileSync(join(dir, "AGENTS.md"), edited);
    const r = await bardoIn(dir, "module", "on", "combat", "--json");
    expect(r.json).toMatchObject({
      ok: true,
      warnings: [{ code: "GUIDE_EDITED", path: "AGENTS.md" }],
    });
    expect(guideOf(dir)).toBe(edited);
    const c = await bardoIn(dir, "check", "--json");
    expect(JSON.stringify(c.json)).toContain("GUIDE_STALE");
  });
  it("bardo guide prints it; --write refuses a hand edit unless --force, which keeps a copy", async () => {
    const dir = await fresh();
    await bardoIn(dir, "module", "on", "world");
    const shown = await bardoIn(dir, "guide", "--json");
    expect(shown.json).toMatchObject({
      ok: true,
      data: { modulesOn: ["world"], guideText: agentsGuide("Core", ["world"]) },
    });
    expect((await bardoIn(dir, "guide", "--write")).stdout).toMatch(
      /Unchanged/,
    );
    const edited = `${guideOf(dir).replace("## Quests", "## Quests!")}\nNotes.\n`;
    writeFileSync(join(dir, "AGENTS.md"), edited);
    const refused = await bardoIn(dir, "guide", "--write", "--json");
    expect(refused.json).toMatchObject({
      ok: false,
      error: { code: "GUIDE_EDITED" },
    });
    expect(guideOf(dir)).toBe(edited);
    const forced = await bardoIn(dir, "guide", "--write", "--force", "--json");
    expect(forced.json).toMatchObject({
      ok: true,
      command: "guide",
      data: { guideForced: true, guideKept: ".bardo/guide-before-force.md" },
    });
    expect(guideOf(dir)).toBe(agentsGuide("Core", ["world"], "Notes."));
    expect(
      readFileSync(join(dir, ".bardo/guide-before-force.md"), "utf8"),
    ).toBe(edited);
    expect(
      (await bardoIn(dir, "guide", "--force", "--json")).json,
    ).toMatchObject({
      ok: false,
      error: { code: "USAGE" },
    });
  });
  it("a campaign whose guide is the one before modules gets the new one when a module changes", async () => {
    const dir = copyShippedExample();
    made.push(join(dir, ".."));
    writeFileSync(join(dir, "AGENTS.md"), BEFORE_MODULES);
    await bardoIn(dir, "record", "Nothing changes the guide.");
    expect(guideOf(dir)).toBe(BEFORE_MODULES);
    await bardoIn(dir, "module", "off", "world");
    expect(guideOf(dir)).toBe(
      agentsGuide("The Millbrook Bell", ["calendar", "combat"]),
    );
  });
  it("the example campaign's guide is the full one, so its copies need no rewrite", async () => {
    const dir = copyExample();
    made.push(join(dir, ".."));
    const before = guideOf(dir);
    await bardoIn(dir, "module", "on", "world");
    expect(guideOf(dir)).toBe(before);
  });
});

describe("the guide (M7: set and give)", () => {
  const g = agentsGuide("X", []);
  const at = g.indexOf("## Facts and things");
  const s = g.slice(at, g.indexOf("\n## ", at + 3));
  it("says when to use set, record and learn, and give for anything that changes hands", () => {
    expect(at).toBeGreaterThan(-1);
    expect(s).toMatch(
      /`bardo record` is for what happened, `bardo learn` for what one character comes to know, and `bardo set <id> key=value\.\.\.`/,
    );
    expect(s).toMatch(/`--gm` lets nobody see it/);
    expect(s).toMatch(/a character's sheet shows the value it last saw/);
    expect(s).toMatch(
      /`bardo give <thing> --to <character\|npc\|place>` for anything that changes hands/,
    );
    expect(s).toMatch(/`NOT_TOGETHER`/);
    expect(s).toMatch(/`--count <n>` hands over part of one/);
    expect(g).toContain("| `bardo set <id> key=value...");
    expect(g).toContain("| `bardo give <thing> --to <id>");
    expect(g).toMatch(/`quest deadline`, `set`, `give`, and `counter` changes/);
    expect(g).toMatch(
      /giving it its starting things, ones lying at a place or already a party character's \(`bardo give <thing> --to <character>`; an NPC's thing waits for play\)/,
    );
  });
});
