// The M2 sections of the campaign guide (AGENTS.md).
import { describe, expect, it } from "vitest";
import { agentsGuide } from "../src/templates/guide.ts";

const g = agentsGuide("X");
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
  it("fights: fight start/turn/end, counter and condition; damage only as the approved rules say", () => {
    const s = section("Fights");
    for (const c of [
      "fight start",
      "fight turn",
      "fight end",
      "bardo counter",
      "bardo condition",
    ])
      expect(s).toContain(c);
    expect(s).toMatch(/Apply damage only as the approved rules say/);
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
