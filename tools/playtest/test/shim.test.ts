// The run's `bardo` shim works on the run's campaign only (review m4 F2): --campaign pointing
// anywhere else, BARDO_CAMPAIGN pointing anywhere else, and `init` with a folder are refused
// with a clear message and a nonzero exit. The sandbox is the real boundary; this is a second
// layer.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { DIST, EXAMPLE, writeShim } from "../src/run.ts";
import { shimRefusal } from "../src/shim.ts";

const root = mkdtempSync(join(tmpdir(), "bardo-shim-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const campaign = join(root, "run/campaign");
const at = { campaign, cwd: campaign, envCampaign: undefined };

describe("shimRefusal", () => {
  it("lets ordinary commands through, and --campaign naming the run's campaign", () => {
    for (const args of [
      [],
      ["scene", "--json"],
      ["--json", "scene", "--as", "wren"],
      ["add", "npc", "Init", "--at", "square"],
      ["record", "init the bell"],
      ["--campaign", campaign, "check"],
      [`--campaign=${campaign}`, "check"],
      ["check", "--campaign", "."],
      ["init", "--name", "setup-24xx", "--json"],
      ["init", "--name=x"],
      ["init", "--help"],
    ])
      expect(shimRefusal(args, at), args.join(" ")).toBeNull();
  });
  it("refuses --campaign anywhere else", () => {
    for (const args of [
      ["--campaign", "/elsewhere", "scene"],
      ["scene", "--campaign=/elsewhere"],
      ["--campaign", "..", "check"],
      ["--campaign", join(root, "run"), "check"],
      ["--campaign"],
    ])
      expect(shimRefusal(args, at), args.join(" ")).toMatch(
        /--campaign.*this run's campaign/,
      );
  });
  it("refuses init with a folder", () => {
    for (const args of [
      ["init", "/tmp/bardo_m4_outside_campaign", "--name", "Outside"],
      ["--json", "init", "elsewhere"],
      ["init", "--name", "x", "sub"],
      ["init", "--", "--odd"],
      ["--log-level", "info", "init", "x"],
    ])
      expect(shimRefusal(args, at), args.join(" ")).toMatch(/init.*folder/);
  });
  it("refuses a BARDO_CAMPAIGN set to anything but the run's campaign", () => {
    expect(
      shimRefusal(["scene"], { ...at, envCampaign: "/elsewhere" }),
    ).toMatch(/BARDO_CAMPAIGN/);
    expect(shimRefusal(["scene"], { ...at, envCampaign: campaign })).toBeNull();
  });
});

describe.skipIf(!existsSync(DIST))("the shim (needs pnpm build)", () => {
  mkdirSync(join(root, "run/bin"), { recursive: true });
  cpSync(EXAMPLE, campaign, { recursive: true });
  const shim = writeShim(join(root, "run/bin"), campaign);
  const env = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: root };
  const bardo = (...args: string[]) =>
    spawnSync(shim, args, { cwd: campaign, env, encoding: "utf8" });

  it("runs bardo on the run's campaign", () => {
    const r = bardo("time", "--json");
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).ok).toBe(true);
  });
  it("refuses init elsewhere and --campaign elsewhere, writing nothing", () => {
    const outside = join(root, "outside");
    const r = bardo("init", outside, "--name", "Outside", "--json");
    expect(r.status).not.toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({
      ok: false,
      error: { code: "PLAYTEST_REFUSED" },
    });
    expect(existsSync(outside)).toBe(false);
    const other = join(root, "other");
    cpSync(EXAMPLE, other, { recursive: true });
    const before = execFileSync(
      "git",
      ["diff", "--no-index", "--stat", EXAMPLE, other],
      {
        encoding: "utf8",
      },
    );
    const w = bardo("--campaign", other, "record", "A line from elsewhere.");
    expect(w.status).not.toBe(0);
    expect(w.stderr).toMatch(/PLAYTEST_REFUSED.*--campaign/);
    expect(existsSync(join(other, ".bardo/events.jsonl"))).toBe(
      existsSync(join(EXAMPLE, ".bardo/events.jsonl")),
    );
    expect(
      execFileSync("git", ["diff", "--no-index", "--stat", EXAMPLE, other], {
        encoding: "utf8",
      }),
    ).toBe(before);
  });
});
