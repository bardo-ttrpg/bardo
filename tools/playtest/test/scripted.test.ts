// The whole harness, end to end, with the scripted player (no model): each script's run passes
// every assertion, writes its outputs, and leaves no process behind. Runs go to a temp folder
// here (BARDO_PLAYTEST_RUNS_DIR); real runs go to private/runs/.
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
import { afterAll, describe, expect, it } from "vitest";
import type { Options, ScriptName } from "../src/args.ts";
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
      });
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
      expect(markedProcesses(r.runDir)).toEqual([]);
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
});
