// The adaptive guide (ADR 0004): a campaign's AGENTS.md covers the core and the modules that are
// on, is written again in the same command as module on|off and the modules answer, and keeps
// the owner's notes. The repo skill stays the full guide.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  decideModuleSwitch,
  guideGap,
  LEGACY_MODULE_IDS,
  MODULE_IDS,
  MODULES,
  sha256Hex,
} from "@bardo/core";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { openStore } from "../src/store.ts";
import {
  agentsGuide,
  guideAll,
  guideBody,
  guideTopic,
  NOTES_HEADING,
  readGuideFile,
  skillGuide,
  TOPICS,
} from "../src/templates/guide.ts";
import {
  bardoBin,
  bardoIn,
  cleanup,
  copyExample,
  copyShippedExample,
  ENTRY,
  hasBin,
  snapshot,
  spawnBounded,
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
/**
 * How often the guide names a module's command, leaving out where it is the start of another
 * module's longer command (M16: `bardo world log` is the simulation module's, `bardo world` the
 * world module's).
 */
const mentions = (g: string, command: string, module: string) =>
  g.split(command).length -
  1 -
  MODULE_COMMANDS.filter(
    (o) => o.module !== module && o.command.startsWith(`${command} `),
  ).reduce((n, o) => n + g.split(o.command).length - 1, 0);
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
    for (const m of MODULES) {
      for (const code of m.errors) expect(g).not.toContain(`\`${code}\``);
      expect(g).not.toContain(`| \`${m.id}\` |`);
    }
    expect(g).toContain("## Modules");
    // the error and command tables are in bardo guide errors and commands
    const errors = guideTopic("errors", []) ?? "";
    expect(errors).toContain("| `MODULE_OFF` |");
    // review m7 P3-4: the undo row names no fight, and BAD_ROUTINE, which core's check
    // reports for any NPC file, stays in the table
    expect(guideTopic("commands", [])).toContain(
      "| `bardo undo` | Restores the files, the clock, the schedule and how long conditions last",
    );
    expect(guideTopic("commands", ["combat"])).toContain(
      "the clock, the fight, the schedule and how long conditions last",
    );
    expect(errors).toContain("| `BAD_ROUTINE` |");
  });
  it("each module's commands, sections and errors appear exactly when it is on", () => {
    for (const id of MODULE_IDS) {
      // AGENTS.md lists the module's topic, whose row alone may name its commands
      const g = agentsGuide("X", [id]);
      for (const m of MODULES)
        expect(g.includes(`| \`${m.id}\` |`), `${id}: ${m.id}`).toBe(
          m.id === id,
        );
      for (const { module, command } of MODULE_COMMANDS)
        if (module !== id)
          expect(mentions(g, command, module), `${id}: ${command}`).toBe(0);
      // --all holds what it held before: each module's commands and errors exactly when on
      const all = guideAll("X", [id]);
      for (const { module, command } of MODULE_COMMANDS)
        expect(mentions(all, command, module) > 0, `${id}: ${command}`).toBe(
          module === id,
        );
      for (const m of MODULES)
        for (const code of m.errors)
          expect(all.includes(`| \`${code}\` |`), `${id}: ${code}`).toBe(
            m.id === id,
          );
      // its topic prints, with no off note when on and with one when off
      expect(guideTopic(id, [id])).not.toMatch(/module is off/);
      expect(guideTopic(id, [])).toContain(
        `module is off in this campaign. Switch it on only with the player's yes: \`bardo module on ${id}\`.`,
      );
    }
    expect(guideAll("X", ["combat"])).toMatch(
      /`quest deadline`, `set`, `give`, `table roll`, `thread close` and `reopen`, `clue found`, `advance`, `equip` and `unequip`, `fight`, and `counter` changes/,
    );
    expect(guideAll("X", ["world"])).toMatch(
      // M14: an exit is building, and core
      /Building stays open: `add`, `exit`, `name`, `world`, `rules`/,
    );
  });
  it("the skill sends the agent to bardo guide, which prints the guide and each topic outside a campaign", async () => {
    const skill = skillGuide();
    expect(skill).toContain("`bardo guide <topic>`");
    expect(skill).not.toContain("<!-- bardo:guide");
    const root = tempDir();
    made.push(root);
    const { BARDO_CAMPAIGN: _, ...env } = process.env;
    for (const id of ["world", "rolls"]) {
      const r = spawnBounded(process.execPath, [ENTRY, "guide", id], {
        cwd: root,
        env,
      });
      expect(r.status, r.stderr).toBe(0);
      expect(`${r.stdout.trimEnd()}\n`).toBe(guideTopic(id, MODULE_IDS));
    }
    // bardo guide alone: the core, every topic listed
    const core = spawnBounded(process.execPath, [ENTRY, "guide"], {
      cwd: root,
      env,
    });
    expect(core.status, core.stderr).toBe(0);
    for (const id of TOPICS) expect(core.stdout).toContain(`| \`${id}\` |`);
    // a campaign named and not there is still refused
    expect(
      (await bardoIn(join(root, "none"), "guide", "rolls")).stderr,
    ).toMatch(/NO_CAMPAIGN/);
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
        expect(g).toEqual({
          intact: true,
          modules: on,
          written: sha256Hex(guideBody("Camp", on)),
          hasNotes: true,
          notes: own,
        });
        // the same file with Windows line endings (review m7 P3-5)
        expect(
          readGuideFile(agentsGuide("Camp", on, own).replace(/\n/g, "\r\n")),
        ).toEqual(g);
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
      readGuideFile(text.replace(`\n${NOTES_HEADING}\n`, "\n## My notes\n"))
        .intact,
    ).toBe(false);
    expect(readGuideFile("# My own guide\n\nDo this.\n")).toEqual({
      intact: false,
      modules: null,
      written: null,
      hasNotes: false,
      notes: "",
    });
    // the heading as an editor may leave it still holds the notes
    expect(
      readGuideFile(
        text.replace(`\n${NOTES_HEADING}\n`, "\n##  your Notes \n"),
      ),
    ).toMatchObject({ intact: true, notes: "Mine." });
  });
  it("recognises the guide Bardo wrote before modules as its own", () => {
    expect(readGuideFile(BEFORE_MODULES)).toEqual({
      intact: true,
      modules: LEGACY_MODULE_IDS,
      written: null,
      hasNotes: false,
      notes: "",
    });
    expect(
      readGuideFile(BEFORE_MODULES.replace("## Hard rules", "## Rules")).intact,
    ).toBe(false);
  });
  it("says what a hand-edited guide lacks only as far as its marker tells (review m8 fixes P3-C)", () => {
    const on = ["world", "calendar", "combat"];
    const body = guideBody("Camp", on);
    const edit = (t: string) => t.replace("## Hard rules", "## Hard Rules");
    const m7 = readFileSync(
      new URL("./fixtures/agents-m7.md", import.meta.url),
      "utf8",
    );
    const m7On = readGuideFile(m7).modules ?? [];
    const older = guideGap(edit(m7), m7On, guideBody("Test", m7On));
    expect(older).toContain("an older Bardo wrote it");
    expect(older).not.toContain("may not");
    expect(guideGap(edit(agentsGuide("Camp", on)), on, body)).toBe(
      "the rest is this Bardo's guide for the modules that are on",
    );
    expect(guideGap(edit(agentsGuide("Camp", ["world"])), on, body)).toBe(
      "it was written for world, but world, calendar, combat are on now",
    );
    expect(guideGap("# My own guide\n", on, body)).toContain(
      "Bardo cannot tell",
    );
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
  it("module on|off and the modules answer refuse while AGENTS.md has hand edits, unless --force (review m7 P2-2)", async () => {
    const dir = await fresh();
    const edited = `${guideOf(dir).replace("## Hard rules", "## Hard rules (mine)")}\nThe player hates spiders.\n`;
    writeFileSync(join(dir, "AGENTS.md"), edited);
    const before = snapshot(dir);
    for (const args of [
      ["module", "on", "combat"],
      ["module", "on", "world"],
      ["setup", "answer", "modules", "calendar"],
    ]) {
      const r = await bardoIn(dir, ...args, "--json");
      expect(r.json, args.join(" ")).toMatchObject({
        ok: false,
        error: { code: "GUIDE_EDITED" },
      });
    }
    expect(snapshot(dir)).toEqual(before);
    const forced = await bardoIn(
      dir,
      "module",
      "on",
      "combat",
      "--force",
      "--json",
    );
    expect(forced.json).toMatchObject({ ok: true, warnings: [] });
    const seq = forced.json?.revision as number;
    expect(guideOf(dir)).toBe(
      agentsGuide("Core", ["combat"], "The player hates spiders."),
    );
    expect(
      readFileSync(join(dir, `.bardo/guide-before-force-${seq}.md`), "utf8"),
    ).toBe(edited);
  });
  it("a forced switch says where it kept the hand-edited file, in text and --json (review m7-fixes P3-C)", async () => {
    const dir = await fresh();
    const edited = `${guideOf(dir).replace("## Hard rules", "## Hard rules (mine)")}`;
    writeFileSync(join(dir, "AGENTS.md"), edited);
    const forced = await bardoIn(
      dir,
      "module",
      "on",
      "combat",
      "--force",
      "--json",
    );
    const seq = forced.json?.revision as number;
    expect(forced.json).toMatchObject({
      ok: true,
      data: { guideKept: `.bardo/guide-before-force-${seq}.md` },
    });
    writeFileSync(join(dir, "AGENTS.md"), edited);
    const text = await bardoIn(
      dir,
      "setup",
      "answer",
      "modules",
      "world",
      "--force",
    );
    expect(text.stdout).toMatch(
      /The hand-edited AGENTS\.md is kept in \.bardo\/guide-before-force-\d+\.md\./,
    );
    // nothing was replaced: nothing is said
    const plain = await bardoIn(dir, "module", "on", "calendar", "--json");
    expect(plain.json).toMatchObject({ ok: true, data: { guideKept: null } });
    expect(
      (await bardoIn(dir, "module", "off", "calendar")).stdout,
    ).not.toMatch(/kept in/);
  });
  it("check warns when AGENTS.md is missing, and --fix writes it, saying there were no notes (review m7-fixes P3-F)", async () => {
    const dir = await fresh();
    rmSync(join(dir, "AGENTS.md"));
    const c = JSON.stringify((await bardoIn(dir, "check", "--json")).json);
    expect(c).toContain("GUIDE_STALE");
    expect(c).toContain("AGENTS.md is missing");
    const fix = await bardoIn(dir, "check", "--fix");
    expect(fix.stdout).toMatch(/Wrote AGENTS\.md again/);
    expect(fix.stdout).not.toMatch(/keeping your notes/);
    expect(fix.stdout).toMatch(/no notes/);
    expect(guideOf(dir)).toBe(agentsGuide("Core", []));
    expect(
      JSON.stringify((await bardoIn(dir, "check", "--json")).json),
    ).not.toContain("GUIDE_STALE");
  });
  it("anything else that changes bardo.json leaves a hand-edited guide with a warning; check says it is stale", async () => {
    const dir = await fresh();
    await bardoIn(dir, "module", "on", "combat");
    const edited = guideOf(dir).replace(
      "## Hard rules",
      "## Hard rules (mine)",
    );
    writeFileSync(join(dir, "AGENTS.md"), edited);
    const r = await bardoIn(dir, "undo", "--json");
    expect(r.json).toMatchObject({
      ok: true,
      warnings: [{ code: "GUIDE_EDITED", path: "AGENTS.md" }],
    });
    expect(guideOf(dir)).toBe(edited);
    const c = await bardoIn(dir, "check", "--json");
    expect(JSON.stringify(c.json)).toContain("GUIDE_STALE");
    const fix = await bardoIn(dir, "check", "--fix", "--json");
    expect(fix.json).toMatchObject({
      data: { guideWritten: false },
      warnings: [{ code: "GUIDE_EDITED" }],
    });
    expect(guideOf(dir)).toBe(edited);
  });
  it("bardo guide prints it; --write refuses a hand edit unless --force, which keeps a copy", async () => {
    const dir = await fresh();
    await bardoIn(dir, "module", "on", "world");
    const shown = await bardoIn(dir, "guide", "--json");
    expect(shown.json).toMatchObject({
      ok: true,
      data: {
        modulesOn: ["world"],
        guideTopic: null,
        guideText: agentsGuide("Core", ["world"]),
      },
    });
    expect((await bardoIn(dir, "guide", "--write")).stdout).toMatch(
      /Unchanged/,
    );
    const edited = `${guideOf(dir).replace("## Story", "## Story!")}\nNotes.\n`;
    writeFileSync(join(dir, "AGENTS.md"), edited);
    const refused = await bardoIn(dir, "guide", "--write", "--json");
    expect(refused.json).toMatchObject({
      ok: false,
      error: { code: "GUIDE_EDITED" },
    });
    expect(guideOf(dir)).toBe(edited);
    const forced = await bardoIn(dir, "guide", "--write", "--force", "--json");
    const seq = forced.json?.revision as number;
    expect(forced.json).toMatchObject({
      ok: true,
      command: "guide",
      data: {
        guideForced: true,
        guideKept: `.bardo/guide-before-force-${seq}.md`,
        notesKept: true,
      },
    });
    expect(guideOf(dir)).toBe(agentsGuide("Core", ["world"], "Notes."));
    expect(
      readFileSync(join(dir, `.bardo/guide-before-force-${seq}.md`), "utf8"),
    ).toBe(edited);
    // a second forced write keeps its own copy: the first one stays
    const again = guideOf(dir).replace("## Story", "## Story?");
    writeFileSync(join(dir, "AGENTS.md"), again);
    const second = await bardoIn(dir, "guide", "--write", "--force", "--json");
    const seq2 = second.json?.revision as number;
    expect(seq2).toBeGreaterThan(seq);
    expect(
      readFileSync(join(dir, `.bardo/guide-before-force-${seq}.md`), "utf8"),
    ).toBe(edited);
    expect(
      readFileSync(join(dir, `.bardo/guide-before-force-${seq2}.md`), "utf8"),
    ).toBe(again);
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
  const g = guideAll("X", []);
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
    expect(g).toMatch(
      /`quest deadline`, `set`, `give`, `table roll`, `thread close` and `reopen`, `clue found`, `advance`, `equip` and `unequip`, and `counter` changes/,
    );
    expect(g).toMatch(
      /giving it its starting things, ones lying at a place or already a party character's \(`bardo give <thing> --to <character>`, or `--into` a container one of them carries; an NPC's thing waits for play, and a new one is made with `bardo add thing "<name>" --at <character>`\)/,
    );
  });
});

describe("AGENTS.md as the owner may leave it (review m7 P3-5 to P3-8)", () => {
  it("Windows line endings are the same file: the notes are kept and nothing is refused", async () => {
    const dir = await fresh();
    writeFileSync(
      join(dir, "AGENTS.md"),
      `${guideOf(dir)}\nKeep the tone light.\n`.replace(/\n/g, "\r\n"),
    );
    const r = await bardoIn(dir, "module", "on", "world", "--json");
    expect(r.json).toMatchObject({ ok: true, warnings: [] });
    expect(guideOf(dir)).toBe(
      agentsGuide("Core", ["world"], "Keep the tone light."),
    );
  });
  it("--force says when there were no notes to keep, and keeps the old file", async () => {
    const dir = await fresh();
    const edited = `${guideOf(dir).replace(`\n${NOTES_HEADING}\n`, "\n## My notes\n")}Mine.\n`;
    writeFileSync(join(dir, "AGENTS.md"), edited);
    const r = await bardoIn(dir, "guide", "--write", "--force");
    expect(r.stdout).toMatch(/there were no notes under ## Your notes/);
    expect(r.stdout).toMatch(/The hand-edited file is kept in \.bardo\//);
  });
  it("a guide Bardo cannot write after the event is a warning that the event is saved", async () => {
    const dir = await fresh();
    rmSync(join(dir, "AGENTS.md"));
    mkdirSync(join(dir, "AGENTS.md"));
    const r = await bardoIn(dir, "module", "on", "combat", "--json");
    expect(r.json).toMatchObject({
      ok: true,
      command: "module",
      warnings: [{ code: "GUIDE_NOT_WRITTEN", path: "AGENTS.md" }],
    });
    expect(
      (r.json?.warnings as { message: string }[] | undefined)?.[0]?.message,
    ).toMatch(/is saved/);
    expect(
      JSON.parse(readFileSync(join(dir, "bardo.json"), "utf8")).modules,
    ).toEqual(["combat"]);
  });
  it.skipIf(!hasBin())(
    "check --fix writes a guide a stopped command left behind (GUIDE_STALE)",
    async () => {
      const dir = await fresh();
      const stopped = bardoBin(dir, ["module", "on", "combat"], {
        BARDO_TESTING: "1",
        BARDO_TEST_FAULT: "clear",
      });
      expect(stopped.code).toBe(86);
      expect(guideOf(dir)).toBe(agentsGuide("Core", []));
      const c = await bardoIn(dir, "check", "--json");
      expect(JSON.stringify(c.json)).toContain("GUIDE_STALE");
      const fix = await bardoIn(dir, "check", "--fix", "--json");
      expect(fix.json).toMatchObject({ data: { guideWritten: true } });
      expect(guideOf(dir)).toBe(agentsGuide("Core", ["combat"]));
      const after = await bardoIn(dir, "check", "--json");
      expect(JSON.stringify(after.json)).not.toContain("GUIDE_STALE");
    },
  );
  it.skipIf(!hasBin())(
    "the next command finishes a stopped module switch and writes its guide",
    async () => {
      const dir = await fresh();
      const stopped = bardoBin(dir, ["module", "on", "combat"], {
        BARDO_TESTING: "1",
        BARDO_TEST_FAULT: "journal",
      });
      expect(stopped.code).toBe(86);
      expect(guideOf(dir)).toBe(agentsGuide("Core", []));
      expect(
        (await bardoIn(dir, "add", "place", "Yard", "--json")).json?.ok,
      ).toBe(true);
      expect(guideOf(dir)).toBe(agentsGuide("Core", ["combat"]));
    },
  );
  it("the guide is written only while the command still holds the lock", async () => {
    const dir = await fresh();
    const before = guideOf(dir);
    const stealAtClear = (step: string) =>
      step === "clear"
        ? Effect.sync(() => rmSync(join(dir, ".bardo/lock")))
        : Effect.void;
    const r = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* openStore(dir, { fault: stealAtClear });
        const config = yield* store.config;
        return yield* store.commit(() =>
          decideModuleSwitch({ on: true, ids: ["combat"] }, config, {
            fighting: false,
            tables: new Map(),
          }),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
    );
    expect("noop" in r ? [] : r.plan.warnings).toMatchObject([
      { code: "GUIDE_NOT_WRITTEN" },
    ]);
    expect(guideOf(dir)).toBe(before);
  });
});
