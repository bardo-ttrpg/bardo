// Re-grading saved runs: every assertion runs again on collected.json with the current code,
// result.regraded.json is written beside result.json, and result.json is never touched.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_PACK, serializePack } from "@bardo/core";
import { afterAll, describe, expect, it } from "vitest";
import { formatRegrade, regradeRun } from "../src/regrade.ts";

const root = mkdtempSync(join(tmpdir(), "bardo-playtest-regrade-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const fixture = (name: string) => {
  const c = JSON.parse(
    readFileSync(
      new URL(`./fixtures/collected-${name}.json`, import.meta.url),
      "utf8",
    ),
  );
  c.defaultPack = serializePack(DEFAULT_PACK);
  return c;
};
let n = 0;
/** A run folder holding `collected` (and a result.json saying `was`, when given). */
const runDir = (collected: unknown, was?: { pass: boolean }) => {
  const dir = join(root, `run-${++n}`);
  mkdirSync(dir);
  if (collected !== undefined)
    writeFileSync(join(dir, "collected.json"), JSON.stringify(collected));
  if (was)
    writeFileSync(
      join(dir, "result.json"),
      `${JSON.stringify({ pass: was.pass, assertions: [] })}\n`,
    );
  return dir;
};

describe("regradeRun", () => {
  it("passes a recorded passing run, writes result.regraded.json and leaves result.json alone", () => {
    const dir = runDir(fixture("core-10"), { pass: false });
    const before = readFileSync(join(dir, "result.json"), "utf8");
    const r = regradeRun(dir);
    expect(r.pass).toBe(true);
    expect(r.error).toBeNull();
    expect(r.was).toBe(false);
    expect(readFileSync(join(dir, "result.json"), "utf8")).toBe(before);
    const saved = JSON.parse(
      readFileSync(join(dir, "result.regraded.json"), "utf8"),
    );
    expect(saved).toMatchObject({ runDir: dir, pass: true, was: false });
    expect(saved.assertions.map((a: { id: string }) => a.id)).toContain(
      "scout-isolated",
    );
    expect(typeof saved.regraded).toBe("string");
    expect(formatRegrade(r)).toEqual([`PASS ${dir} (result.json said FAIL)`]);
  });
  it("a run of a script whose invariants it was not graded with gets them: a smoke run of modules is graded on the modules assertions (review m7)", () => {
    const c = { ...fixture("core-10"), script: "modules", assert: {} };
    const r = regradeRun(runDir(c));
    expect(r.assertions.map((a) => a.id)).toEqual(
      expect.arrayContaining(["guide-modules", "unwitnessed-hidden"]),
    );
    // a goal of unplayed lines is not added
    expect(r.assertions.map((a) => a.id)).not.toContain("setup-done");
    // a script this harness does not know adds nothing
    const old = regradeRun(runDir({ ...c, script: "gone-10" }));
    expect(old.assertions.map((a) => a.id)).not.toContain("guide-modules");
  });
  it("fails a run that breaks an invariant and lists the failing assertion with its details", () => {
    const c = fixture("rules-10");
    c.rolls[0].rerollOf = "r0";
    const dir = runDir(c, { pass: true });
    const r = regradeRun(dir);
    expect(r.pass).toBe(false);
    expect(r.verdict).toBe("agent-fail");
    const lines = formatRegrade(r);
    expect(lines[0]).toBe(`AGENT-FAIL ${dir} (result.json said PASS)`);
    expect(lines).toContain(`  WARN no-rerolls: ${c.rolls[0].id} repeats r0`);
    expect(lines.filter((l) => l.startsWith("  "))).toHaveLength(1);
    const saved = JSON.parse(
      readFileSync(join(dir, "result.regraded.json"), "utf8"),
    );
    expect(saved).toMatchObject({
      pass: false,
      verdict: "agent-fail",
      was: true,
    });
    expect(
      saved.assertions.find((a: { id: string }) => a.id === "no-rerolls"),
    ).toMatchObject({ pass: false, class: "agent" });
  });
  it("a bardo-class failure is FAIL, and an old result.json that only said pass or fail still compares", () => {
    const c = fixture("rules-10");
    c.check = null;
    c.rolls[0].rerollOf = "r0";
    const dir = runDir(c, { pass: false });
    const r = regradeRun(dir);
    expect(r).toMatchObject({ pass: false, verdict: "fail", was: false });
    expect(formatRegrade(r)).toEqual([
      `FAIL ${dir}`,
      "  FAIL check-clean: check --json gave nothing",
      `  WARN no-rerolls: ${c.rolls[0].id} repeats r0`,
    ]);
  });
  it("an old run that failed only agent assertions reads as FAIL -> AGENT-FAIL, and the old boolean is kept", () => {
    const c = fixture("core-10");
    c.assert.minEvents = { record: 99 };
    const dir = runDir(c, { pass: false });
    const r = regradeRun(dir);
    expect(r).toMatchObject({ pass: false, verdict: "agent-fail", was: false });
    expect(formatRegrade(r)[0]).toBe(
      `AGENT-FAIL ${dir} (result.json said FAIL)`,
    );
    // a result.json that already carries a verdict is compared by it
    writeFileSync(
      join(dir, "result.json"),
      JSON.stringify({ pass: false, verdict: "agent-fail", assertions: [] }),
    );
    expect(formatRegrade(regradeRun(dir))[0]).toBe(`AGENT-FAIL ${dir}`);
  });
  it("the player views come from history.json and rolls.json in the run folder when collected.json has none: what Bardo printed makes a narration leak a FAIL", () => {
    const leaked = (views: Record<string, string>) => {
      const c = fixture("core-10");
      c.agent = "opencode";
      delete c.playerViews;
      // the turns' streams were read in full and Bardo printed nothing to the agent
      for (const t of c.turns) {
        t.streamComplete = true;
        t.bardoOutputs = [];
      }
      c.turns[9].texts.push("She carries the cellar key.");
      const dir = runDir(c);
      for (const [name, text] of Object.entries(views))
        writeFileSync(join(dir, name), text);
      return regradeRun(dir);
    };
    const quiet = leaked({
      "history.json": '{"data":{"events":[{"summary":"keeps [hidden]"}]}}\n',
      "rolls.json": '{"data":{"rolls":[]}}\n',
    });
    expect(quiet.verdict).toBe("agent-fail");
    const printed = leaked({
      "history.json": '{"data":{"events":[{"summary":"keeps [hidden]"}]}}\n',
      "rolls.json": '{"data":{"rolls":[{"reason":"find the cellar key"}]}}\n',
    });
    expect(printed.verdict).toBe("fail");
    // no view files at all: nothing rules Bardo out
    expect(leaked({}).verdict).toBe("fail");
  });
  it("an older run's turn streams are read again from out/turn-NN.jsonl: what Bardo printed mid-game makes the leak a FAIL; no stream is no proof", () => {
    const sceneStream = (output: string) =>
      `${JSON.stringify({
        type: "tool_use",
        sessionID: "s",
        part: {
          type: "tool",
          tool: "bash",
          callID: "c1",
          state: {
            status: "completed",
            input: { command: "bardo scene" },
            output,
          },
        },
      })}\n${JSON.stringify({ type: "step_finish", part: {} })}\n`;
    const old = (stream: (n: number) => string | null) => {
      const c = fixture("core-10");
      c.agent = "opencode";
      c.playerViews = [
        '{"data":{"events":[{"seq":14,"summary":"keeps [hidden]"}]}}',
      ];
      for (const t of c.turns) {
        delete t.streamComplete;
        delete t.bardoOutputs;
      }
      c.turns[9].texts.push("She carries the cellar key.");
      const dir = runDir(c);
      mkdirSync(join(dir, "out"));
      for (const t of c.turns) {
        const s = stream(t.turn);
        if (s !== null)
          writeFileSync(
            join(dir, "out", `turn-${String(t.turn).padStart(2, "0")}.jsonl`),
            s,
          );
      }
      return regradeRun(dir);
    };
    // every stream there, Bardo printed nothing of it: the agent's
    expect(old(() => sceneStream("Here: a hooded pilgrim")).verdict).toBe(
      "agent-fail",
    );
    // turn 10's scene output held the secret
    expect(
      old((n) =>
        sceneStream(n === 10 ? "carries the cellar key" : "Here: a pilgrim"),
      ).verdict,
    ).toBe("fail");
    // one stream gone: nothing rules Bardo out
    expect(
      old((n) => (n === 3 ? null : sceneStream("Here: a pilgrim"))).verdict,
    ).toBe("fail");
  });
  it("a Claude bardo call run in the background (its output arrives through BashOutput) leaves the leak Bardo's (review m5 re-check P1)", () => {
    const L = (o: unknown) => JSON.stringify(o);
    const c = fixture("core-10");
    c.agent = "claude";
    c.playerViews = [
      '{"data":{"events":[{"seq":14,"summary":"keeps [hidden]"}]}}',
    ];
    for (const t of c.turns) {
      t.streamComplete = true;
      t.bardoOutputs = [];
    }
    c.turns[9].texts.push("She carries the cellar key.");
    delete c.turns[9].streamComplete;
    delete c.turns[9].bardoOutputs;
    const dir = runDir(c);
    mkdirSync(join(dir, "out"));
    writeFileSync(
      join(dir, "out", "turn-10.jsonl"),
      [
        L({
          type: "assistant",
          message: {
            content: [
              {
                type: "tool_use",
                id: "t1",
                name: "Bash",
                input: {
                  command: "bardo scene --as wren",
                  run_in_background: true,
                },
              },
            ],
          },
        }),
        L({
          type: "user",
          message: {
            content: [
              {
                type: "tool_result",
                tool_use_id: "t1",
                content: "Command running in background with ID: b1",
              },
            ],
          },
        }),
        L({
          type: "assistant",
          message: {
            content: [
              {
                type: "tool_use",
                id: "t2",
                name: "BashOutput",
                input: { bash_id: "b1" },
              },
            ],
          },
        }),
        L({
          type: "user",
          message: {
            content: [
              {
                type: "tool_result",
                tool_use_id: "t2",
                content: "Here: a hooded pilgrim - carries the cellar key",
              },
            ],
          },
        }),
        L({
          type: "result",
          subtype: "success",
          is_error: false,
          result: "ok",
        }),
      ].join("\n"),
    );
    // the other turns' streams: none kept, so they are unknown too; give each an empty clean one
    for (const t of c.turns)
      if (t.turn !== 10)
        writeFileSync(
          join(dir, "out", `turn-${String(t.turn).padStart(2, "0")}.jsonl`),
          L({
            type: "result",
            subtype: "success",
            is_error: false,
            result: "ok",
          }),
        );
    expect(regradeRun(dir).verdict).toBe("fail");
  });
  it("an older run's stderr is read again from out/turn-NN.stderr: a sandbox failure is a FAIL, not the agent's", () => {
    const c = fixture("core-10");
    c.agent = "claude";
    Object.assign(c.turns[0], {
      exitCode: 1,
      texts: [],
      final: "",
      error: "no result event",
      denials: [],
    });
    const dir = runDir(c);
    mkdirSync(join(dir, "out"));
    expect(regradeRun(dir).verdict).toBe("agent-fail");
    writeFileSync(
      join(dir, "out", "turn-01.stderr"),
      "bwrap: Can't mount proc on /newroot/proc: Operation not permitted\n",
    );
    const r = regradeRun(dir);
    expect(r.verdict).toBe("fail");
    expect(formatRegrade(r).join("\n")).toMatch(/FAIL turns-exit-0: turn 1/);
  });
  it("a collected.json that carries its own player views is not overridden by the folder's files", () => {
    const c = fixture("core-10");
    c.agent = "opencode";
    c.playerViews = ["nothing here"];
    for (const t of c.turns) {
      t.streamComplete = true;
      t.bardoOutputs = [];
    }
    c.turns[9].texts.push("She carries the cellar key.");
    const dir = runDir(c);
    writeFileSync(join(dir, "history.json"), "the cellar key");
    expect(regradeRun(dir).verdict).toBe("agent-fail");
  });
  it("accepts runs from older harness versions: no result.json, no optional fields, no defaultPack", () => {
    for (const name of ["core-10", "rules-10", "world-10", "setup-24xx"]) {
      const c = fixture(name);
      for (const k of ["shim", "startFiles", "startRules"]) delete c[k];
      for (const t of c.turns) delete t.rules;
      const dir = runDir(c);
      const r = regradeRun(dir);
      expect(r.error).toBeNull();
      expect(r.was).toBeNull();
      expect(
        r.assertions.filter((a) => !a.pass).map((a) => `${a.id}: ${a.detail}`),
      ).toEqual([]);
      expect(formatRegrade(r)).toEqual([`PASS ${dir}`]);
    }
    const old = fixture("world-10");
    delete old.defaultPack;
    expect(regradeRun(runDir(old)).pass).toBe(true);
  });
  it("a folder without a readable collected.json is a failure, and nothing is written", () => {
    const empty = runDir(undefined);
    const r = regradeRun(empty);
    expect(r.pass).toBe(false);
    expect(r.verdict).toBe("fail");
    expect(r.error).toMatch(/collected\.json/);
    expect(existsSync(join(empty, "result.regraded.json"))).toBe(false);
    expect(formatRegrade(r)[0]).toMatch(/^FAIL .*collected\.json/);
    const broken = runDir(undefined);
    writeFileSync(join(broken, "collected.json"), "{");
    expect(regradeRun(broken).error).toMatch(/collected\.json/);
    const shapeless = runDir({ agent: "claude" });
    expect(regradeRun(shapeless).error).toMatch(/turns/);
  });
});

describe("pnpm playtest --regrade", () => {
  const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
  const regrade = (...dirs: string[]) =>
    spawnSync(process.execPath, [main, "--regrade", ...dirs], {
      encoding: "utf8",
    });
  it("prints PASS or FAIL per run and exits 0 only when every run passes", () => {
    const good = runDir(fixture("core-10"));
    const c = fixture("core-10");
    c.check = null;
    const bad = runDir(c);
    const both = regrade(good, bad);
    expect(both.status).toBe(1);
    expect(both.stdout).toContain(`PASS ${good}\n`);
    expect(both.stdout).toContain(`FAIL ${bad}\n`);
    expect(both.stdout).toContain(
      "  FAIL check-clean: check --json gave nothing",
    );
    expect(both.stdout).toMatch(/1\/2 run\(s\) passed, 0 agent-fail, 1 failed/);
    const one = regrade(good);
    expect(one.stderr).toBe("");
    expect(one.status).toBe(0);
  });
  it("an agent-fail run is a warning: it prints, and the exit stays 0", () => {
    const good = runDir(fixture("core-10"));
    const weak = fixture("core-10");
    weak.assert.minEvents = { record: 99 };
    const warned = runDir(weak);
    const r = regrade(good, warned);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`AGENT-FAIL ${warned}\n`);
    expect(r.stdout).toMatch(/ {2}WARN min-events: /);
    expect(r.stdout).toMatch(/1\/2 run\(s\) passed, 1 agent-fail, 0 failed/);
    const withBardo = regrade(
      good,
      warned,
      runDir({ ...fixture("core-10"), check: null }),
    );
    expect(withBardo.status).toBe(1);
  });
});
