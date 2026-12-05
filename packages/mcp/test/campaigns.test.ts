// What the server lists as campaigns, and what it answers when a bardo process does not finish.
import { execFile, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { campaignsIn, ranOf } from "../src/server.ts";

const home = mkdtempSync(join(tmpdir(), "bardo-mcp-list-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));
let n = 0;
const rootWith = (campaigns: Record<string, string | null>) => {
  const root = join(home, `root-${n++}`);
  mkdirSync(root);
  for (const [folder, config] of Object.entries(campaigns)) {
    mkdirSync(join(root, folder));
    if (config !== null)
      writeFileSync(join(root, folder, "bardo.json"), config);
  }
  return root;
};
const named = (name: unknown) => JSON.stringify({ bardo: 2, name });

describe("campaignsIn", () => {
  it("lists each folder that holds a bardo.json, by the campaign's name", () => {
    const root = rootWith({
      "ash-road": named("Ash Road"),
      notes: null,
      "salt road": `﻿${named("The Salt Road")}`,
    });
    writeFileSync(join(root, "loose.json"), named("Loose"));
    expect(
      campaignsIn(root).sort((a, b) => a.folder.localeCompare(b.folder)),
    ).toEqual([
      { folder: "ash-road", name: "Ash Road" },
      { folder: "salt road", name: "The Salt Road" },
    ]);
    expect(campaignsIn(join(home, "missing"))).toEqual([]);
  });
  it("lists a campaign by its folder where bardo.json gives no name Bardo accepts", () => {
    const root = rootWith({
      broken: "{",
      nameless: named(7),
      lines: named("Ash\nRoad\u0007"),
      huge: JSON.stringify({
        bardo: 2,
        name: "Huge",
        pad: "x".repeat(1024 * 1024),
      }),
      folder: null,
    });
    // a bardo.json that is a folder is no campaign (#71)
    mkdirSync(join(root, "folder", "bardo.json"));
    expect(
      campaignsIn(root)
        .map((c) => `${c.folder}=${c.name}`)
        .sort(),
    ).toEqual([
      "broken=broken",
      "huge=huge",
      "lines=lines",
      "nameless=nameless",
    ]);
  });
  it("leaves out folders a call cannot name, so no name it prints carries markup", () => {
    const root = rootWith({
      ".hidden": named("Hidden"),
      "a`b": named("Tick"),
      ok: named("Ok"),
    });
    expect(campaignsIn(root)).toEqual([{ folder: "ok", name: "Ok" }]);
  });
  it.skipIf(process.platform === "win32")(
    "follows a linked campaign folder, skips a broken link, and never waits on a pipe",
    () => {
      const root = rootWith({ fifo: null });
      const elsewhere = rootWith({ real: named("Linked") });
      symlinkSync(join(elsewhere, "real"), join(root, "linked"));
      symlinkSync(join(home, "gone"), join(root, "dangling"));
      expect(
        spawnSync("mkfifo", [join(root, "fifo", "bardo.json")]).status,
      ).toBe(0);
      expect(
        campaignsIn(root).sort((a, b) => a.folder.localeCompare(b.folder)),
      ).toEqual([
        { folder: "fifo", name: "fifo" },
        { folder: "linked", name: "Linked" },
      ]);
    },
  );
});

/** What execFile gives its callback for `args` with these limits. */
const exec = (args: string[], timeout: number, maxBuffer = 1024 * 1024) =>
  new Promise<Parameters<typeof ranOf>>((resolve) =>
    execFile(
      process.execPath,
      args,
      { timeout, maxBuffer },
      (error, stdout, stderr) => resolve([error, stdout, stderr]),
    ),
  );

describe("ranOf", () => {
  it("passes a command's own result through", async () => {
    expect(ranOf(...(await exec(["-e", "console.log('ok')"], 10_000)))).toEqual(
      { code: 0, stdout: "ok\n", stderr: "" },
    );
    const failed = ranOf(
      ...(await exec(
        ["-e", "console.error('no such npc'); process.exit(3)"],
        10_000,
      )),
    );
    expect(failed).toEqual({ code: 3, stdout: "", stderr: "no such npc\n" });
    // --json: the refusal is the JSON on stdout, and nothing is added to it
    const refused = ranOf(
      ...(await exec(
        ["-e", "console.log('{\"ok\":false}'); process.exit(2)"],
        10_000,
      )),
    );
    expect(refused).toEqual({ code: 2, stdout: '{"ok":false}\n', stderr: "" });
  });
  it("says a stopped command may have been recorded, and never repeats the command line", async () => {
    const secret = join(home, "campaign-path");
    const slow = ranOf(
      ...(await exec(["-e", "setTimeout(() => {}, 10_000)", secret], 200)),
    );
    const loud = ranOf(
      ...(await exec(
        [
          "-e",
          "process.stdout.write('x'.repeat(4096)); setTimeout(() => {}, 10_000)",
          secret,
        ],
        10_000,
        1024,
      )),
    );
    for (const r of [slow, loud]) {
      expect(r.code).toBe(1);
      expect(r.stderr).toMatch(/may have been recorded.*bardo history/);
      expect(`${r.stdout}${r.stderr}`).not.toContain(secret);
    }
    expect(slow.stderr).toMatch(/ran past 45 s/);
    expect(loud.stderr).toMatch(/output passed 1 MB/);
  });
  // only the server's own timeout ran past the limit: the system may kill the CLI for memory
  it.skipIf(process.platform === "win32")(
    "names the signal that stopped a command the server did not stop",
    async () => {
      const r = ranOf(
        ...(await exec(["-e", "process.kill(process.pid, 'SIGKILL')"], 10_000)),
      );
      expect(r.code).toBe(1);
      expect(r.stderr).toMatch(/stopped \(SIGKILL\)/);
      expect(r.stderr).toMatch(/may have been recorded.*bardo history/);
      expect(r.stderr).not.toMatch(/ran past/);
    },
  );
  it("names a process that could not start without its command line", async () => {
    const r = await new Promise<Parameters<typeof ranOf>>((resolve) =>
      execFile(join(home, "no-such-node"), ["secret-arg"], (e, o, s) =>
        resolve([e, o, s]),
      ),
    );
    expect(ranOf(...r)).toEqual({
      code: 1,
      stdout: "",
      stderr: "The bardo command could not run (ENOENT).",
    });
  });
});
