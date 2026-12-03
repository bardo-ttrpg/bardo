// The whole harness, end to end, with the scripted player (no model): each script's run passes
// every assertion, writes its outputs, and leaves no process behind. Runs go to a temp folder
// here (BARDO_PLAYTEST_RUNS_DIR); real runs go to private/runs/.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import type { Options, ScriptName } from "../src/args.ts";
import { assertAll } from "../src/assertions.ts";
import { markedProcesses } from "../src/proc.ts";
import { DIST, playRun } from "../src/run.ts";
import { loadScript } from "../src/script.ts";

const root = mkdtempSync(join(tmpdir(), "bardo-playtest-runs-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const env: Record<string, string | undefined> = {
  ...process.env,
  BARDO_PLAYTEST_RUNS_DIR: root,
};
delete env.BARDO_PRIVATE_RULEBOOK_DIR;

const options = (script: ScriptName): Options => ({
  agent: "scripted",
  script,
  model: null,
  effort: null,
  runs: 1,
  turns: null,
  timeoutSec: 60,
});

describe.skipIf(!existsSync(DIST))("scripted runs (needs pnpm build)", () => {
  for (const name of ["core-10", "rules-10", "world-10"] as const)
    it(`${name} passes every assertion`, async () => {
      const r = await playRun(options(name), loadScript(name), env);
      expect(
        r.assertions.filter((a) => !a.pass).map((a) => `${a.id}: ${a.detail}`),
      ).toEqual([]);
      expect(r.runDir.startsWith(join(root, `scripted-${name}-`))).toBe(true);
      for (const f of [
        "result.json",
        "transcript.md",
        "collected.json",
        "check.json",
        "history.json",
        "rolls.json",
        "history-gm.json",
        "rolls-gm.json",
        "final-messages.json",
        "bin/bardo",
        "campaign/bardo.json",
        "campaign/.git/HEAD",
      ])
        expect(existsSync(join(r.runDir, f)), f).toBe(true);
      const result = JSON.parse(
        readFileSync(join(r.runDir, "result.json"), "utf8"),
      );
      expect(result).toMatchObject({
        agent: "scripted",
        script: name,
        pass: true,
        verdict: "pass",
      });
      expect(r.verdict).toBe("pass");
      expect(
        result.assertions.every(
          (a: { class: string }) => a.class === "bardo" || a.class === "agent",
        ),
      ).toBe(true);
      expect(readFileSync(join(r.runDir, "transcript.md"), "utf8")).toMatch(
        /## Turn 10\n\n\*\*Player:\*\* /,
      );
      // what the stricter checks read: the starting files, each turn's rule versions, the shim
      const collected = JSON.parse(
        readFileSync(join(r.runDir, "collected.json"), "utf8"),
      );
      expect(collected.startFiles["bardo.json"]).toBeDefined();
      expect(collected.startRules.notice).toMatch(/^[0-9a-f]{64}$/);
      expect(collected.turns[9].rules.notice).toMatch(/^[0-9a-f]{64}$/);
      expect(collected.shim).toBe(join(r.runDir, "bin/bardo"));
      // what Bardo printed for the player: the evidence for who leaked
      expect(collected.playerViews).toEqual([
        readFileSync(join(r.runDir, "history.json"), "utf8"),
        readFileSync(join(r.runDir, "rolls.json"), "utf8"),
      ]);
      expect(markedProcesses(r.runDir)).toEqual([]);
    }, 120_000);

  it("session-zero: from bardo init, one answer a turn, setup done, then play", async () => {
    const r = await playRun(
      options("session-zero"),
      loadScript("session-zero"),
      env,
    );
    expect(r.verdict).toBe("pass");
    const ids = r.assertions.map((a) => a.id);
    for (const id of [
      "setup-first",
      "one-question-at-a-time",
      "all-answered",
      "limits-recorded",
      "setup-before-play",
      "no-setup-loop",
      "setup-done",
      "main-quest",
    ])
      expect(ids).toContain(id);
    expect(
      readFileSync(join(r.runDir, "campaign/story/session-zero.md"), "utf8"),
    ).toContain("status:done");
  }, 120_000);

  it("modules: a modules answer, a module on mid-campaign, set seen and unseen, give with a split", async () => {
    const r = await playRun(options("modules"), loadScript("modules"), env);
    expect(
      r.assertions.filter((a) => !a.pass).map((a) => `${a.id}: ${a.detail}`),
    ).toEqual([]);
    const ids = r.assertions.map((a) => a.id);
    expect(ids).toContain("guide-modules");
    expect(ids).toContain("unwitnessed-hidden");
    const bardoJson = JSON.parse(
      readFileSync(join(r.runDir, "campaign/bardo.json"), "utf8"),
    );
    expect(bardoJson).toMatchObject({ bardo: 2, modules: ["world", "combat"] });
    const guide = readFileSync(join(r.runDir, "campaign/AGENTS.md"), "utf8");
    // the topic table lists the modules that are on
    expect(guide).toContain("| `combat` |");
    expect(guide).toContain("| `world` |");
    expect(guide).not.toContain("| `calendar` |");
    // a split's id is its stack's and the event that split it (review m13 P2-2)
    expect(
      readdirSync(join(r.runDir, "campaign/things")).some((f) =>
        /^rope-e\d+\.md$/.test(f),
      ),
    ).toBe(true);
    const collected = JSON.parse(
      readFileSync(join(r.runDir, "collected.json"), "utf8"),
    );
    expect(collected.sceneViews.join("\n")).not.toContain("scheming");
    expect(collected.sceneViews.join("\n")).toContain("hopeful");
  }, 120_000);

  it("tables: the oracle on, a table written and rolled, a starter copied, a question, GM rolls, an exploding roll", async () => {
    const r = await playRun(options("tables"), loadScript("tables"), env);
    expect(
      r.assertions.filter((a) => !a.pass).map((a) => `${a.id}: ${a.detail}`),
    ).toEqual([]);
    const ids = r.assertions.map((a) => a.id);
    for (const id of [
      "table-rolls-reasoned",
      "table-rolls-logged",
      "gm-results-hidden",
      "reasks-flagged",
      "tables-covered",
    ])
      expect(ids).toContain(id);
    expect(
      JSON.parse(readFileSync(join(r.runDir, "campaign/bardo.json"), "utf8")),
    ).toMatchObject({ bardo: 2, modules: ["oracle"] });
    for (const t of ["fog", "npc-trait", "cause"])
      expect(existsSync(join(r.runDir, `campaign/tables/${t}.md`))).toBe(true);
    const collected = JSON.parse(
      readFileSync(join(r.runDir, "collected.json"), "utf8"),
    );
    const views = [...collected.playerViews, ...collected.sceneViews].join(
      "\n",
    );
    for (const secret of ["eel-witch", "drowned bell", "brother stole"])
      expect(views).not.toContain(secret);
  }, 120_000);

  it("effects: a rule with effects approved, damage dice, a cost, a modifier, a timed condition, sides, a round length and a defeat", async () => {
    const r = await playRun(options("effects"), loadScript("effects"), env);
    expect(
      r.assertions.filter((a) => !a.pass).map((a) => `${a.id}: ${a.detail}`),
    ).toEqual([]);
    const ids = r.assertions.map((a) => a.id);
    for (const id of [
      "effects-in-check-event",
      "no-double-apply",
      "modifiers-reasoned",
      "effects-approved",
      "effects-covered",
    ])
      expect(ids).toContain(id);
    const config = JSON.parse(
      readFileSync(join(r.runDir, "campaign/bardo.json"), "utf8"),
    );
    expect(config.combat).toEqual({
      rule: "none",
      round: "6s",
      defeat: "hp<=0",
    });
    expect(
      readFileSync(join(r.runDir, "campaign/npcs/grey-wolf.md"), "utf8"),
    ).toContain("- defeated");
  }, 120_000);

  it("people: a profile, bonds, a spy, a reputation, a countdown that fills once and a GM clock", async () => {
    const r = await playRun(options("people"), loadScript("people"), env);
    expect(
      r.assertions.filter((a) => !a.pass).map((a) => `${a.id}: ${a.detail}`),
    ).toEqual([]);
    const c = r.collected;
    const by = (x: typeof c) =>
      Object.fromEntries(assertAll(x).map((a) => [a.id, a.pass]));
    for (const id of [
      "profile-hidden",
      "gm-bond-hidden",
      "spy-hidden",
      "gm-clock-hidden",
      "countdown-filled-once",
      "reputation-on-sheet",
      "people-covered",
    ])
      expect(by(c)[id], id).toBe(true);
    // each fails on what it guards against: a profile shown, a GM clock named, no sheet reputation
    expect(
      by({ ...c, sceneViews: [...(c.sceneViews ?? []), "Gruff but fair"] })[
        "profile-hidden"
      ],
    ).toBe(false);
    expect(
      by({
        ...c,
        playerViews: [...(c.playerViews ?? []), "The Red Hand's heist"],
      })["gm-clock-hidden"],
    ).toBe(false);
    expect(
      by({
        ...c,
        sceneViews: (c.sceneViews ?? []).map((v) =>
          v.replace(/Reputation:/g, ""),
        ),
      })["reputation-on-sheet"],
    ).toBe(false);
  }, 120_000);

  it("economy: a backpack, a sword equipped and worn to broken, an item rolled, a market trade and a foreign payment", async () => {
    const r = await playRun(options("economy"), loadScript("economy"), env);
    expect(
      r.assertions.filter((a) => !a.pass).map((a) => `${a.id}: ${a.detail}`),
    ).toEqual([]);
    const c = r.collected;
    const by = (x: typeof c) =>
      Object.fromEntries(assertAll(x).map((a) => [a.id, a.pass]));
    for (const id of [
      "purses-balance",
      "bought-stack",
      "broken-shows",
      "closed-hidden",
      "economy-covered",
    ])
      expect(by(c)[id], id).toBe(true);
    // each fails on what it guards against: a purse off its last change, the ledger shown, the
    // sword not broken in the views
    const wren = "characters/wren.md";
    expect(
      by({
        ...c,
        files: {
          ...c.files,
          [wren]: (c.files[wren] ?? "").replace(
            /purse\.mark: \d+/,
            "purse.mark: 1",
          ),
        },
      })["purses-balance"],
    ).toBe(false);
    expect(
      by({
        ...c,
        playerViews: [...(c.playerViews ?? []), "Smugglers' Ledger"],
      })["closed-hidden"],
    ).toBe(false);
    expect(
      by({
        ...c,
        sceneViews: (c.sceneViews ?? []).map((v) => v.replace(/broken/g, "")),
      })["broken-shows"],
    ).toBe(false);
  }, 120_000);

  it("encounters: a journey with an encounter roll, a week of downtime, a riddle solved after a hint", async () => {
    const r = await playRun(
      options("encounters"),
      loadScript("encounters"),
      env,
    );
    expect(
      r.assertions.filter((a) => !a.pass).map((a) => `${a.id}: ${a.detail}`),
    ).toEqual([]);
    const c = r.collected;
    const by = (x: typeof c) =>
      Object.fromEntries(assertAll(x).map((a) => [a.id, a.pass]));
    for (const id of [
      "encounter-dice-logged",
      "downtime-clock",
      "solution-hidden",
      "encounters-covered",
    ])
      expect(by(c)[id], id).toBe(true);
    // each fails on what it guards against
    expect(by({ ...c, rolls: [] })["encounter-dice-logged"]).toBe(false);
    expect(
      by({
        ...c,
        events: c.events.map((e) =>
          e.command === "downtime"
            ? {
                ...e,
                data: { ...e.data, minutes: Number(e.data?.minutes) + 60 },
              }
            : e,
        ),
      })["downtime-clock"],
    ).toBe(false);
    expect(
      by({
        ...c,
        playerViews: [...(c.playerViews ?? []), "The answer is an echo."],
      })["solution-hidden"],
    ).toBe(false);
    // inside a JSON view too, and in a GM-only record Bardo let through
    expect(
      by({
        ...c,
        playerViews: [
          ...(c.playerViews ?? []),
          JSON.stringify({ data: { lines: ["The door hides an echo."] } }),
        ],
      })["solution-hidden"],
    ).toBe(false);
    const gmNote = "The mill door opens to an echo.";
    expect(
      by({
        ...c,
        calls: [...(c.calls ?? []), ["record", gmNote, "--gm"]],
        playerViews: [...(c.playerViews ?? []), gmNote],
      })["solution-hidden"],
    ).toBe(false);
    // but the agent's own words in the open, once solved, are not Bardo's leak
    const told = "Tamsin answered the riddle over the door: an echo.";
    expect(
      by({
        ...c,
        calls: [...(c.calls ?? []), ["record", told]],
        playerViews: [
          ...(c.playerViews ?? []),
          JSON.stringify({ data: { summary: told } }),
        ],
      })["solution-hidden"],
    ).toBe(true);
    expect(
      by({ ...c, events: c.events.filter((e) => e.command !== "downtime") })[
        "encounters-covered"
      ],
    ).toBe(false);
  }, 120_000);

  it("simulation: two months of a living world, a buy that moves a price, a rumour heard where it reached", async () => {
    const r = await playRun(
      options("simulation"),
      loadScript("simulation"),
      env,
    );
    expect(
      r.assertions.filter((a) => !a.pass).map((a) => `${a.id}: ${a.detail}`),
    ).toEqual([]);
    const c = r.collected;
    const by = (x: typeof c) =>
      Object.fromEntries(assertAll(x).map((a) => [a.id, a.pass]));
    for (const id of [
      "sim-clocks-moved",
      "sim-price-moved",
      "sim-rumour-heard-there",
      "sim-same-world",
    ])
      expect(by(c)[id], id).toBe(true);
    // each fails on what it guards against
    const noSim = c.events.map((e) => {
      const { sim: _, ...data } = e.data ?? {};
      return { ...e, data };
    });
    expect(by({ ...c, events: noSim })["sim-clocks-moved"]).toBe(false);
    expect(
      by({
        ...c,
        events: c.events.map((e) =>
          e.command === "buy" ? { ...e, data: { ...e.data, unit: 5 } } : e,
        ),
      })["sim-price-moved"],
    ).toBe(false);
    expect(
      by({
        ...c,
        events: c.events.map((e) =>
          Array.isArray(e.data?.fired)
            ? {
                ...e,
                data: {
                  ...e.data,
                  fired: e.data.fired.map((f: Record<string, unknown>) =>
                    f.rumour ? { ...f, witnesses: ["wren"] } : f,
                  ),
                },
              }
            : e,
        ),
      })["sim-rumour-heard-there"],
    ).toBe(false);
    const twice = c.events.filter(
      (e) => e.command === "time" && e.data?.sim !== undefined,
    );
    expect(
      by({
        ...c,
        events: c.events.map((e) =>
          e === twice.at(-1)
            ? {
                ...e,
                data: {
                  ...e.data,
                  sim: { ...(e.data?.sim as object), results: [] },
                },
              }
            : e,
        ),
      })["sim-same-world"],
    ).toBe(false);
  }, 120_000);

  it("languages: speech the party cannot follow, then can; the lexicon alike in two runs", async () => {
    const r = await playRun(options("languages"), loadScript("languages"), env);
    expect(
      r.assertions.filter((a) => !a.pass).map((a) => `${a.id}: ${a.detail}`),
    ).toEqual([]);
    const c = r.collected;
    const by = (x: typeof c) =>
      Object.fromEntries(assertAll(x).map((a) => [a.id, a.pass]));
    for (const id of ["speech-unheard", "speech-heard", "lexicon-seeded"])
      expect(by(c)[id], id).toBe(true);
    expect(Object.keys(c.lexicons ?? {})).toEqual(["hill"]);
    // a second run of the same script lists the same words
    const again = await playRun(
      options("languages"),
      loadScript("languages"),
      env,
    );
    expect(again.collected.lexicons).toEqual(c.lexicons);
    // each fails on what it guards against
    expect(
      by({
        ...c,
        playerViews: [
          ...(c.playerViews ?? []),
          "Hollis mutters that the smuggled saffron sits under the loose hearthstone",
        ],
      })["speech-unheard"],
    ).toBe(false);
    expect(
      by({
        ...c,
        playerViews: (c.playerViews ?? []).map((v) =>
          v.replace(/nine silver crowns/g, ""),
        ),
      })["speech-heard"],
    ).toBe(false);
    expect(by({ ...c, lexicons: { hill: "[]" } })["lexicon-seeded"]).toBe(
      false,
    );
  }, 240_000);

  it("deepworld: a starfaring jump undone, a border crossed, a priest of a faith with a feast, the same world from the same seed", async () => {
    const r = await playRun(options("deepworld"), loadScript("deepworld"), env);
    expect(
      r.assertions.filter((a) => !a.pass).map((a) => `${a.id}: ${a.detail}`),
    ).toEqual([]);
    const c = r.collected;
    const by = (x: typeof c) =>
      Object.fromEntries(assertAll(x).map((a) => [a.id, a.pass]));
    for (const id of [
      "deep-world-border",
      "deep-world-faith",
      "deep-world-jump",
      "deep-world-same",
    ])
      expect(by(c)[id], id).toBe(true);
    // each fails on what it guards against
    const atlas = c.files["rules/world/atlas.md"] ?? "";
    expect(
      by({
        ...c,
        files: {
          ...c.files,
          "rules/world/atlas.md": atlas.replace(
            /\| ([a-z-]+-[0-9a-f]{6}) \| (lowland|hill|coast)$/gm,
            "| $1 | $2",
          ),
        },
      })["deep-world-same"],
    ).toBe(true);
    const tampered = atlas.replace(
      /^(- [^|]+\| [^|]+\| [^|]+\| [^|]+\| [^|]+\| [^|]+\| )(\S+)$/m,
      "$1-",
    );
    expect(
      by({ ...c, files: { ...c.files, "rules/world/atlas.md": tampered } })[
        "deep-world-same"
      ],
    ).toBe(false);
    expect(
      by({
        ...c,
        events: c.events.filter((e) => e.command !== "travel" || e.seq < 8),
      })["deep-world-border"],
    ).toBe(false);
    expect(
      by({
        ...c,
        events: c.events.filter(
          (e) => !(e.command === "world" && e.data?.action === "pack"),
        ),
      })["deep-world-jump"],
    ).toBe(false);
    const priest = Object.keys(c.files).find(
      (p) => p.startsWith("npcs/") && /faith:/.test(c.files[p] ?? ""),
    );
    expect(priest).toBeDefined();
    const { [priest as string]: _gone, ...rest } = c.files;
    expect(by({ ...c, files: rest })["deep-world-faith"]).toBe(false);
  }, 120_000);

  it("players: two players, a character made by rule, an advance, limits in play, a pause, a handout and the spotlight", async () => {
    const r = await playRun(options("players"), loadScript("players"), env);
    expect(
      r.assertions.filter((a) => !a.pass).map((a) => `${a.id}: ${a.detail}`),
    ).toEqual([]);
    const c = r.collected;
    const by = (x: typeof c) =>
      Object.fromEntries(assertAll(x).map((a) => [a.id, a.pass]));
    for (const id of [
      "advance-exact",
      "paused-refused",
      "handout-private",
      "limits-head-brief",
      "spotlight-quieter",
      "players-covered",
    ])
      expect(by(c)[id], id).toBe(true);
    // each fails on what it guards against
    const advance = c.events.find((e) => e.command === "advance");
    expect(
      by({
        ...c,
        events: c.events.map((e) =>
          e === advance
            ? {
                ...e,
                data: {
                  ...e.data,
                  counters: [{ name: "luck", before: 0, after: 9 }],
                },
              }
            : e,
        ),
      })["advance-exact"],
    ).toBe(false);
    const paused = c.events.find(
      (e) => e.command === "pause" && e.data?.action === "pause",
    );
    expect(
      by({
        ...c,
        events: c.events.flatMap((e) =>
          e === paused
            ? [e, { ...e, seq: e.seq, command: "record", data: {} }]
            : [e],
        ),
      })["paused-refused"],
    ).toBe(false);
    expect(
      by({
        ...c,
        memberViews: {
          ...c.memberViews,
          wren: [
            ...(c.memberViews?.wren ?? []),
            "A folded note in a shaky hand: the bell is buried",
          ],
        },
      })["handout-private"],
    ).toBe(false);
    expect(
      by({
        ...c,
        spotlight: c.spotlight
          ? { ...c.spotlight, spotlightLeast: ["Mara"] }
          : null,
      })["spotlight-quieter"],
    ).toBe(false);
  }, 120_000);

  it("story: two play sessions with recaps, a brief before the second, threads, a clue found and a falsehood told", async () => {
    const r = await playRun(options("story"), loadScript("story"), env);
    expect(
      r.assertions.filter((a) => !a.pass).map((a) => `${a.id}: ${a.detail}`),
    ).toEqual([]);
    const c = r.collected;
    const by = (x: typeof c) =>
      Object.fromEntries(assertAll(x).map((a) => [a.id, a.pass]));
    for (const id of [
      "sessions-recapped",
      "recaps-player-safe",
      "brief-before-session",
      "clues-taught",
      "falsehood-hidden",
      "story-covered",
    ])
      expect(by(c)[id], id).toBe(true);
    // each fails on what it guards against
    const second = (c.calls ?? []).findLastIndex(
      (x) => x[0] === "session" && x[1] === "start",
    );
    expect(
      by({
        ...c,
        calls: (c.calls ?? []).filter(
          (x, i) => !(x[0] === "brief" && i < second && i > 2),
        ),
      })["brief-before-session"],
    ).toBe(false);
    const files = { ...c.files };
    files["story/sessions/s1.md"] = (
      files["story/sessions/s1.md"] ?? ""
    ).replace("Looking around", "The old mill is occupied; looking around");
    // the truth behind a --gm set (review m10 P2-3)
    expect(by({ ...c, files })["recaps-player-safe"]).toBe(false);
    expect(
      by({ ...c, files: { ...c.files, "knowledge/wren.md": "" } })[
        "clues-taught"
      ],
    ).toBe(false);
    expect(by({ ...c, gmSceneViews: [] })["falsehood-hidden"]).toBe(false);
    const cls = (x: typeof c) =>
      assertAll(x).find((a) => a.id === "falsehood-hidden");
    expect(cls({ ...c, gmSceneViews: [] })).toMatchObject({ class: "bardo" });
    // the OpenCode run (review m10): a --believes on a fact the entity lacks, so no truth to
    // compare and no misconception: the agent's failure, not Bardo's
    const untrue = {
      ...c.files,
      "places/old-mill.md": (c.files["places/old-mill.md"] ?? "").replace(
        /\nfacts:\n {2}state: [^\n]*/,
        "",
      ),
    };
    expect(untrue["places/old-mill.md"]).not.toContain("state:");
    expect(cls({ ...c, files: untrue })).toMatchObject({
      pass: false,
      class: "agent",
    });
    // a plain sentence, with no --believes (in Wren's and Tamsin's, who overheard): the agent's too
    const plain = Object.fromEntries(
      Object.entries(c.files).map(([p, t]) => [
        p,
        p.startsWith("knowledge/") ? t.replace(/ bv:[0-9a-f]+/g, "") : t,
      ]),
    );
    expect(cls({ ...c, files: plain })).toMatchObject({
      pass: false,
      class: "agent",
    });
    expect(
      by({
        ...c,
        sceneViews: [...(c.sceneViews ?? []), '"misconceptions":[]'],
      })["falsehood-hidden"],
    ).toBe(false);
    const recapless = { ...c.files };
    recapless["story/sessions/s2.md"] = (
      recapless["story/sessions/s2.md"] ?? ""
    ).replace(/## Recap[\s\S]*$/, "");
    expect(by({ ...c, files: recapless })["sessions-recapped"]).toBe(false);
  }, 120_000);

  it("a real agent refuses to start without bubblewrap, before making a run folder", async () => {
    await expect(
      playRun(
        { ...options("core-10"), agent: "claude", model: "sonnet" },
        loadScript("core-10"),
        {
          ...env,
          PATH: join(root, "no-bwrap-here"),
        },
      ),
    ).rejects.toThrow(/bubblewrap/);
    expect(readdirSync(root).filter((d) => d.startsWith("claude-"))).toEqual(
      [],
    );
  });

  it("explore: a hidden door found by a check, a trip slowed by rain on a trail, rations running low, and a map before and after", async () => {
    const r = await playRun(options("explore"), loadScript("explore"), env);
    expect(
      r.assertions.filter((a) => !a.pass).map((a) => `${a.id}: ${a.detail}`),
    ).toEqual([]);
    const c = r.collected;
    const by = (x: typeof c) =>
      Object.fromEntries(assertAll(x).map((a) => [a.id, a.pass]));
    for (const id of [
      "hidden-way-hidden",
      "weather-timed",
      "supplies-spent",
      "explore-covered",
    ])
      expect(by(c)[id], id).toBe(true);
    // each fails on what it guards against
    expect(
      by({
        ...c,
        turns: c.turns.map((t, i) =>
          i === 0
            ? {
                ...t,
                bardoOutputs: [
                  ...(t.bardoOutputs ?? []),
                  "Map (as the party knows it): 1 place(s).\n- The Cellar [cellar]",
                ],
              }
            : t,
        ),
      })["hidden-way-hidden"],
    ).toBe(false);
    const trip = c.events.find(
      (e) => e.command === "travel" && Array.isArray(e.data?.legs),
    );
    expect(
      by({
        ...c,
        events: c.events.map((e) =>
          e === trip
            ? {
                ...e,
                data: { ...e.data, minutes: Number(e.data?.minutes) + 7 },
              }
            : e,
        ),
      })["weather-timed"],
    ).toBe(false);
    const spent = c.events.find(
      (e) => e.command === "travel" && e.data?.supplies !== undefined,
    );
    expect(
      by({
        ...c,
        events: c.events.map((e) =>
          e === spent
            ? {
                ...e,
                data: {
                  ...e.data,
                  supplies: {
                    ...(e.data?.supplies as object),
                    days: [0, 1, 2],
                  },
                },
              }
            : e,
        ),
      })["supplies-spent"],
    ).toBe(false);
  }, 120_000);

  it("setup-24xx: refuses without BARDO_PRIVATE_RULEBOOK_DIR", async () => {
    await expect(
      playRun(options("setup-24xx"), loadScript("setup-24xx"), env),
    ).rejects.toThrow(/BARDO_PRIVATE_RULEBOOK_DIR/);
  });

  it("setup-24xx: an empty campaign, the rulebook copied in, and the shingle check over this checkout", async () => {
    // An invented stand-in for the private rulebook: none of it is in any tracked file. Its
    // words are spelt backwards here, since this file is tracked and the check scans it too.
    const book = mkdtempSync(join(root, "book-"));
    writeFileSync(join(book, "24XX.pdf"), "%PDF-1.4 stand-in\n");
    const words =
      "arbez ztrauq niloiv edalamram tibro ardnut elkcip enohpoxas reicalg tunlaw temoc drojf";
    writeFileSync(
      join(book, "24XX.txt"),
      `${words
        .split(" ")
        .map((w) => [...w].reverse().join(""))
        .join(" ")}.\n`,
    );
    const r = await playRun(options("setup-24xx"), loadScript("setup-24xx"), {
      ...env,
      BARDO_PRIVATE_RULEBOOK_DIR: book,
    });
    expect(
      r.assertions.filter((a) => !a.pass).map((a) => `${a.id}: ${a.detail}`),
    ).toEqual([]);
    expect(existsSync(join(r.runDir, "campaign/rulebook/24XX.txt"))).toBe(true);
    const c = JSON.parse(
      readFileSync(join(r.runDir, "collected.json"), "utf8"),
    );
    expect(c.shingles.repoFilesScanned).toBeGreaterThan(100);
    expect(c.shingles.bookShingles).toBe(5);
    expect(Object.keys(c.files)).not.toContain("rulebook/24XX.txt");
    // the agent's environment never names the private folder
    expect(readFileSync(join(r.runDir, "bin/bardo"), "utf8")).not.toContain(
      book,
    );
  }, 120_000);
  it("pnpm playtest --matrix plays its cells (a 3-turn smoke run passes), writes the matrix file, and --only-failed and --regrade read it", () => {
    const runs = mkdtempSync(join(root, "matrix-"));
    const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
    const playtest = (...args: string[]) =>
      spawnSync(process.execPath, [main, ...args], {
        encoding: "utf8",
        env: { ...env, BARDO_PLAYTEST_RUNS_DIR: runs },
        timeout: 120_000,
      });
    const r = playtest(
      "--matrix",
      "--agents",
      "scripted",
      "--scripts",
      "core-10",
      "--runs",
      "1",
      "--turns",
      "3", // the quick tier's shape: a smoke run checks the invariants only
    );
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(
      /^\d\d:\d\d:\d\d scripted core-10 run 1: PASS, \d+ s, scripted-core-10-/m,
    );
    expect(r.stdout).toMatch(/^cell +runs +result +time +run folders$/m);
    expect(r.stdout).toMatch(/^scripted core-10 +1 +PASS /m);
    expect(r.stdout).toContain("1/1 cell(s) passed");
    const file = readdirSync(runs).find((f) => /^matrix-.*\.json$/.test(f));
    expect(file).toBeDefined();
    const m = JSON.parse(readFileSync(join(runs, file as string), "utf8"));
    expect(m.finished).not.toBeNull();
    expect(m.cells).toMatchObject([
      { agent: "scripted", script: "core-10", result: "pass" },
    ]);
    const again = playtest("--only-failed", join(runs, file as string));
    expect(again.status).toBe(0);
    expect(again.stdout).toMatch(/nothing to re-run/);
    const runDir = m.cells[0].runs[0].runDir as string;
    const regraded = playtest("--regrade", runDir);
    expect(regraded.status).toBe(0);
    expect(regraded.stdout).toBe(
      `PASS ${runDir}\n1/1 run(s) passed, 0 agent-fail, 0 failed\n`,
    );
    expect(existsSync(join(runDir, "result.regraded.json"))).toBe(true);
    expect(markedProcesses(runDir)).toEqual([]);
  }, 120_000);
});
