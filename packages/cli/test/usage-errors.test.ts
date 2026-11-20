// Review m5-format #2: a usage or parse error is printed by the CLI parser, outside the output
// boundary, and it echoed the rejected text: bidi controls, and a hidden name or a secret that
// the GM's own command line carried. It now says what was wrong without the text.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { cleanup, copyExample, ENTRY } from "./helpers.ts";

// Built from char codes, because Biome rewrites an escape for an invisible character into the
// character itself.
const RLO = String.fromCharCode(0x202e);
const ZWSP = String.fromCharCode(0x200b);

const dirs: string[] = [];
const campaign = () => {
  const dir = copyExample();
  dirs.push(join(dir, ".."));
  return dir;
};
afterAll(() => {
  for (const d of dirs) cleanup(d);
});

const run = (args: string[]) => {
  const r = spawnSync(process.execPath, [ENTRY, ...args], { encoding: "utf8" });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
};
const everything = (r: { stdout: string; stderr: string }) =>
  r.stdout + r.stderr;

describe("review #2: a usage error does not echo what was typed", () => {
  it("the reviewer's bidi reproductions, in text and JSON", () => {
    for (const args of [
      ["--json", `bad${RLO}arg`],
      [`bad${RLO}arg`],
      ["--json", `--bad${RLO}flag`],
      [`--bad${RLO}flag`],
      ["--json", `bad${ZWSP}arg`],
    ]) {
      const r = run(args);
      expect(r.code, args.join(" ")).toBe(1);
      expect(everything(r), args.join(" ")).not.toContain(RLO);
      expect(everything(r), args.join(" ")).not.toContain(ZWSP);
      expect(everything(r), args.join(" ")).not.toMatch(/bad/);
    }
  });
  it("the reviewer's hidden name and secret reproductions, in text and JSON", {
    timeout: 60_000,
  }, () => {
    const dir = campaign();
    for (const word of ["Sister Ide", "the cellar key"]) {
      for (const args of [
        ["--campaign", dir, "--json", word],
        ["--campaign", dir, word],
        ["--campaign", dir, "check", word],
        ["--campaign", dir, "check", "--json", word],
        ["--campaign", dir, "scene", `--${word.replace(/ /g, "-")}`],
        ["--campaign", dir, "scene", "--json", `--${word.replace(/ /g, "-")}`],
        ["--campaign", dir, `--json=${word}`],
      ]) {
        const r = run(args);
        expect(r.code, args.join(" ")).toBe(1);
        expect(everything(r), args.join(" ")).not.toMatch(
          /Sister|Ide|cellar|key|the-/,
        );
      }
    }
  });
  it("is still a JSON envelope with code USAGE and a hint, and text with help and an error", () => {
    const json = run(["--json", "nosuchcommand"]);
    expect(json.code).toBe(1);
    expect(JSON.parse(json.stdout)).toMatchObject({
      ok: false,
      error: {
        code: "USAGE",
        message: expect.stringMatching(/\S/),
        hint: expect.stringContaining("--help"),
      },
    });
    const text = run(["nosuchcommand"]);
    expect(text.code).toBe(1);
    expect(text.stdout).toContain("USAGE");
    expect(text.stderr).toMatch(/\S/);
    expect(text.stderr).not.toContain("nosuchcommand");
  });
  it("still names a flag the command does have", () => {
    const r = run(["--json", "check", "--gmm"]);
    expect(r.code).toBe(1);
    expect(JSON.parse(r.stdout).error.message).toContain("--gm");
  });
});
