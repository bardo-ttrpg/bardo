// The M2 sections of the campaign guide (AGENTS.md).
import { MODULE_IDS } from "@bardo/core";
import { describe, expect, it } from "vitest";
import { guideAll } from "../src/templates/guide.ts";
import { bardoBin } from "./helpers.ts";

// the core and every topic: what bardo guide --all prints with every module on
const g = guideAll("X", MODULE_IDS);
const section = (title: string) => {
  const i = g.indexOf(`## ${title}`);
  expect(i, title).toBeGreaterThan(-1);
  const j = g.indexOf("\n## ", i + 3);
  return g.slice(i, j < 0 ? undefined : j);
};

describe("the guide (M2)", () => {
  it("drafting checks: show the exact rule, ask, and approve only after a yes", () => {
    const s = section("Drafting checks");
    expect(s).toMatch(/bardo rules add/);
    expect(s).toMatch(/"Use this rule\?"/);
    expect(s).toMatch(
      /`bardo rules approve <id>` only after the player says yes to that exact rule/,
    );
    expect(s).toMatch(/Never approve on the player's behalf/);
    expect(s).toMatch(/rulebook or from the player's own words/);
  });
  it("no rules: ask for rules or at least the dice; plain roll with bardo.json dice until then", () => {
    const s = section("No rules");
    expect(s).toMatch(/ask the player for rules, or at least for the dice/);
    expect(s).toMatch(/plain `bardo roll` with the `dice` in `bardo.json`/);
  });
  it("no combat rules: ask before starting a fight when combat is null", () => {
    const s = section("No combat rules");
    expect(s).toMatch(
      /`null` and a fight begins, ask the player how they want to resolve fights before you start one/,
    );
    expect(s).toMatch(/"none"/);
  });
  it("time: advance, schedule, and move or travel instead of editing at:", () => {
    const s = section("Time");
    expect(s).toMatch(/bardo time advance/);
    expect(s).toMatch(/bardo time schedule/);
    expect(s).toMatch(/bardo move/);
    expect(s).toMatch(/bardo travel/);
    expect(s).toMatch(/Never edit `at:` by hand/);
    // the M1 workaround is gone
    expect(g).not.toMatch(/edit its `at:` line by hand/);
    expect(g).not.toMatch(/until `bardo move` arrives/);
  });
  it("fights: fight start/turn/end, counter and condition; damage only as the approved rules say, by their effects or by hand (M9)", () => {
    const s = section("Fights");
    for (const c of [
      "fight start",
      "fight turn",
      "fight end",
      "bardo counter",
      "bardo condition",
    ])
      expect(s).toContain(c);
    expect(s).toMatch(/only as the approved rule says/);
    expect(s).toMatch(
      /When the rule states its effects, Bardo applies them: never apply them again by hand/,
    );
    expect(s).not.toMatch(/never decides what a hit does/);
  });
  it("world seed: says exactly which existing files can change (M3 fix 2)", () => {
    const s = section("The world");
    // no blanket promise that existing files stay as they are
    expect(s).not.toMatch(/never overwrites a file/);
    expect(s).toMatch(
      /this world's own places \(the ones `rules\/world\/geography\.md` lists\) gain exits when the world grows/,
    );
    expect(s).toMatch(/each `--join` target gains the road's exit/);
    expect(s).toMatch(
      /Any other file at a path or id it would generate is a conflict: it refuses \(`WORLD_CONFLICT`\), lists the paths and changes nothing\./,
    );
  });
  it("routines: outside every slot, home, else at:; pinned wins (M3 fix 3)", () => {
    const s = section("The world");
    expect(s).toMatch(
      /Outside every slot it is at its routine's `home`, or at its `at:` when that home is no place; `pinned: true` wins over both and keeps it at its `at:`\./,
    );
  });
  it("world routine --help states the same rule (M3 fix 3)", () => {
    const r = bardoBin(".", ["world", "routine", "--help"]);
    const help = r.stdout.replace(/\s+/g, " ");
    expect(help).toMatch(
      /outside every slot it is at its home \(else its at:\); pinned \(set by bardo move\) keeps it at its at:/,
    );
    expect(help).toMatch(
      /Where the NPC is when no slot applies \(when this is no place: its at:\)/,
    );
  });
  it("lists the new error codes, and still gives no content guidance", () => {
    for (const code of [
      "CHECK_CHANGED",
      "NO_EXIT",
      "LEG_TIME_UNKNOWN",
      "FIGHT_ACTIVE",
      "NO_FIGHT",
      "TOO_MANY_PENDING",
      "BAD_DURATION",
      "REASON_REQUIRED",
    ])
      expect(g).toContain(`\`${code}\``);
    expect(g).not.toMatch(
      /\b(content warning|mature|violence|explicit|appropriate|family-friendly)\b/i,
    );
  });
});

describe("the guide (M2 fixes, round 2)", () => {
  // The second playtest: the agent named an unlearned NPC in a parenthesis while explaining
  // a rule to the player.
  it("hard rules: an unlearned NPC only by its shown_as, also in rule explanations and asides", () => {
    const s = section("Hard rules");
    expect(s).toMatch(
      /Until the party learns an NPC's name, refer to it only by its `shown_as`, including in rule explanations, tables and asides\./,
    );
  });
  it("explains secret values Bardo cannot search for, and a change recorded without output", () => {
    expect(g).toMatch(/SECRET_NOT_HIDEABLE/);
    expect(g).toMatch(/OUTPUT_FAILED/);
    expect(g).toMatch(/do not run the command again/i);
  });
});

describe("the guide (M2 fixes, round 3)", () => {
  it("names check --gm as the repair view, never to be shown to the player", () => {
    expect(g).toMatch(
      /Use `bardo check --gm` when you need to repair files[^\n]*Never paste its output to the player\./,
    );
  });
});

describe("the guide (M3: the world)", () => {
  it("world seed: only when the player wants a generated world; it fills blanks", () => {
    const s = section("The world");
    expect(s).toMatch(
      /Run `bardo world seed` only when the player wants a generated world/,
    );
    expect(s).toMatch(/fills blanks only/);
    expect(s).toContain("`WORLD_CONFLICT`");
    expect(s).toMatch(/--join <place>/);
  });
  it("the pack: adapt rules/world/pack.json to the campaign's genre", () => {
    const s = section("The world");
    expect(s).toMatch(/`rules\/world\/pack\.json`/);
    expect(s).toMatch(/adapt it to the campaign's genre/);
    expect(s).toMatch(/bardo world pack use default/);
  });
  it("the pack is set before the seed, or the world re-seeded (M4 fix 2)", () => {
    const s = section("The world");
    expect(s).toMatch(/Set the pack before `bardo world seed`/);
    expect(s).toContain("`PACK_IN_USE`");
    expect(s).toMatch(/`bardo undo` the seed, set the pack, and seed again/);
  });
  it("routines and pinned", () => {
    const s = section("The world");
    expect(s).toMatch(/bardo world routine <npc> --home <place> --slot/);
    expect(s).toMatch(/`pinned: true`/);
    expect(s).toMatch(/--resume/);
    expect(s).toContain("`NOT_HERE`");
  });
  it("weather, festivals, prices and news as material for narration", () => {
    const s = section("The world");
    expect(s).toMatch(/weather/);
    expect(s).toMatch(/festival/);
    expect(s).toMatch(/prices/);
    expect(s).toMatch(/as material for narration/);
  });
  it("world --gm for preparation, never shown to the player", () => {
    const s = section("The world");
    expect(s).toMatch(/`bardo world --gm` is the full report/);
    expect(s).toMatch(/Use it to prepare; never show it to the player\./);
    const table = section("Commands");
    expect(table).toMatch(/`bardo world \[--gm\]`/);
    expect(table).toMatch(/`bardo world seed/);
    expect(table).toMatch(/`bardo world routine/);
  });
  it("lists the new error codes, and still gives no content guidance", () => {
    for (const code of [
      "NOT_HERE",
      "WORLD_CONFLICT",
      "TOO_MANY_FILES",
      "NO_ROUTINE",
      "BAD_ROUTINE",
    ])
      expect(g).toContain(`\`${code}\``);
    expect(g).not.toMatch(
      /\b(content warning|mature|violence|explicit|appropriate|family-friendly|tone of|should feel)\b/i,
    );
  });
});

describe("the guide (ADR 0001: names)", () => {
  // Playtests: the agent named every thug Garrick, Brant or Dunmore, and both PCs Ash and Kit.
  it("setting up: name a new NPC or character with bardo name --gm, and never show its output", () => {
    const s = section("Setting up a campaign");
    expect(s).toMatch(/Before you name a new NPC, or a player character/);
    expect(s).toMatch(/run `bardo name --gm`/);
    expect(s).toMatch(/its output is GM-only: never show it to the player/);
    expect(s).toMatch(/--fact people=<id>/);
    expect(g).toMatch(/\| `bardo name --gm \[--at <place>\]/);
  });
});

describe("the guide (playtest 2026-11-21)", () => {
  // The agent told the player the names it had just given two thugs, in an aside.
  it("hard rules: a name the agent made up itself is hidden too", () => {
    expect(section("Hard rules")).toMatch(
      /a name you made up yourself a moment ago: never tell the player what you named an NPC/,
    );
  });
  // An NPC confided a secret and the record of it kept showing [hidden] to the player.
  it("game loop: a learned secret goes through learn --secret before the player hears it", () => {
    const s = section("The game loop");
    expect(s).toMatch(/bardo learn <who> "<sentence>" --secret <entity>:<key>/);
    expect(s).toMatch(/do not tell it to the player before you run it/);
    expect(g).toMatch(/--secret <id>:<key>/);
  });
});

describe("the guide (review m5-reveal)", () => {
  it("says what SECRET_STILL_HIDDEN means and that a secret counter stays hidden", () => {
    const s = section("The game loop");
    expect(s).toMatch(/SECRET_STILL_HIDDEN/);
    expect(s).toMatch(/another entity keeps the same words secret/);
    expect(s).toMatch(
      /A secret counter .* stays `\[hidden\]` in counter and roll output/,
    );
  });
});

describe("the guide (Antigravity playtest 2026-11-21)", () => {
  // Antigravity ended whole turns with no reply when the sandbox refused `ls` and `find`.
  it("hard rules: look at files with the agent's own file tools, never ls, find or cat", () => {
    const s = section("Hard rules");
    expect(s).toMatch(
      /To look at campaign files, use your own tools for reading and listing files, not shell commands such as `ls`, `find` or `cat`/,
    );
    expect(s).toMatch(/when a command exists for it\. Run each/);
    // Grok ran two bardo commands at once and one was refused STALE.
    expect(s).toMatch(/one at a time, waiting for each to finish/);
  });
});

describe("the guide (M6 story)", () => {
  it("session zero: one question at a time, recorded, never skipped, done before the first scene", () => {
    // the core's short steps: what every campaign's AGENTS.md holds
    const core = section("Session zero");
    expect(core).toMatch(/ONE question, in plain words, with the suggestion/);
    expect(core).toMatch(/bardo setup answer <id> --you-decide/);
    expect(core).toMatch(/Run `bardo setup done`/);
    expect(core).toMatch(/read `bardo guide session-zero`/);
    // the whole of it, in bardo guide session-zero
    const s = section("Session zero in detail");
    expect(s).toMatch(/Run `bardo setup`/);
    expect(s).toMatch(/ONE question, in plain words, with the suggestion/);
    expect(s).toMatch(/Wait for the answer, then record it/);
    expect(s).toMatch(/bardo setup answer <id> --you-decide/);
    expect(s).toMatch(/bardo setup ask/);
    expect(s).toMatch(/Never skip session zero/);
    expect(s).toMatch(/`bardo setup done` before the first scene/);
    expect(s).toMatch(/respect them always/);
    expect(s).toMatch(/bardo setup --all/);
    expect(s).toMatch(
      /plain dice for a player character \(`bardo roll 3d6 --who <character>/,
    );
    expect(s).toMatch(
      /editing, renaming or deleting `story\/session-zero.md` never finishes it/,
    );
    for (const c of [
      "--check",
      "record",
      "learn",
      "move",
      "fight",
      "quest deadline",
    ])
      expect(s).toContain(`\`${c}\``);
    expect(g).toContain("| `SETUP_PENDING` | 2 |");
    expect(g).toContain("| `bardo setup [--all]` |");
  });
  it("quests: one main quest, steps, clues, deadlines, outcomes, secret quests kept secret", () => {
    const s = section("Quests");
    expect(s).toMatch(/exactly one \*\*main quest\*\* open/);
    expect(s).toMatch(
      /Every scene should move a quest forward or reveal something/,
    );
    expect(s).toMatch(/Add steps as they become known/);
    expect(s).toMatch(/bardo quest clue <id>/);
    expect(s).toMatch(/bardo quest deadline <id> --in/);
    expect(s).toMatch(
      /Close every quest with its outcome when it ends, never drop it/,
    );
    expect(s).toMatch(/\*\*side\*\* quests/);
    expect(s).toMatch(/\*\*personal\*\* quests/);
    expect(s).toMatch(/bardo learn <who> "<sentence>" --quest <id>/);
    expect(s).toMatch(/Never mention a secret quest to the player/);
    expect(s).toMatch(/what they are doing, run `bardo quest list`/);
    expect(s).toMatch(/40 events or 7 in-game days/);
    for (const code of [
      "MAIN_QUEST_EXISTS",
      "UNKNOWN_QUEST",
      "QUEST_CLOSED",
      "UNKNOWN_STEP",
    ])
      expect(g).toContain(`| \`${code}\` |`);
    expect(g).toContain("| `bardo quest close <id> --done");
  });
});
