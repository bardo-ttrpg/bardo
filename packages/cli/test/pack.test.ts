import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SLOW } from "./slow.ts";

const CLI = fileURLToPath(new URL("..", import.meta.url));
const MANIFEST = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as Record<string, unknown>;

const packed = () => {
  const out = execFileSync("pnpm", ["pack", "--dry-run", "--json"], {
    cwd: CLI,
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  const json: { files: { path: string }[] } = JSON.parse(out);
  return json.files.map((f) => f.path).sort();
};

describe("the published package", () => {
  it("is published under the bardo-ttrpg npm org, and every install line names it", () => {
    expect(MANIFEST.name).toBe("@bardo-ttrpg/cli");
    const read = (p: string) =>
      readFileSync(new URL(p, import.meta.url), "utf8");
    const installDocs = [
      "../../../README.md",
      "../../../skills/bardo-gm/SKILL.md",
      "../src/templates/guide.ts",
    ];
    for (const p of installDocs)
      expect(read(p)).toMatch(/(?:pnpm add -g|pnpx) @bardo-ttrpg\/cli\b/);
    const allDocs = [
      ...installDocs,
      "../../../AGENTS.md",
      "../../../CONTRIBUTING.md",
      "../../../SECURITY.md",
    ];
    for (const p of allDocs) {
      const named = [...read(p).matchAll(/@bardo[\w.-]*\/cli\b/g)].map(
        (m) => m[0],
      );
      for (const name of named) expect(name).toBe(MANIFEST.name);
    }
  });

  it("lists the same support page as the repo's Sponsor button: Buy Me a Coffee", () => {
    const sponsor = readFileSync(
      new URL("../../../.github/FUNDING.yml", import.meta.url),
      "utf8",
    ).match(/^buy_me_a_coffee:\s*(\S+)\s*$/m)?.[1];
    expect(sponsor).toBe("bardo_ttrpg");
    expect(MANIFEST.funding).toEqual({
      type: "buymeacoffee",
      url: `https://buymeacoffee.com/${sponsor}`,
    });
  });

  it(
    "holds package.json, the bundled bin, the licences, the README and the bardo-gm skill, and nothing else",
    () => {
      expect(packed()).toEqual([
        "LICENSE",
        "README.md",
        "dist/THIRD_PARTY_LICENSES",
        "dist/bardo.mjs",
        "dist/main.mjs",
        "package.json",
        "skills/bardo-gm/SKILL.md",
      ]);
    },
    60_000 * SLOW,
  );

  it(
    "ships the bardo-gm skill unchanged",
    () => {
      packed();
      const read = (p: string) =>
        readFileSync(new URL(p, import.meta.url), "utf8");
      expect(read("../skills/bardo-gm/SKILL.md")).toBe(
        read("../../../skills/bardo-gm/SKILL.md"),
      );
    },
    60_000 * SLOW,
  );

  it("carries the licence notice of every package bundled into the bin", () => {
    const notices = readFileSync(
      new URL("../dist/THIRD_PARTY_LICENSES", import.meta.url),
      "utf8",
    );
    for (const name of ["effect", "@effect/platform-node", "@noble/hashes"])
      expect(notices).toMatch(new RegExp(`^## ${name} \\S+ \\(MIT\\)$`, "m"));
    expect(notices).not.toContain("@bardo/core");
    const sections = notices.split(/^## /m).slice(1);
    for (const s of sections) expect(s, s.split("\n")[0]).toMatch(/Copyright/i);
  });

  it("links only to the repo's home, github.com/bardo-ttrpg/bardo-cli", () => {
    const files = [
      "../package.json",
      "../src/templates/guide.ts",
      "../../../README.md",
      "../../../CHANGELOG.md",
      "../../../CONTRIBUTING.md",
      "../../../SECURITY.md",
    ];
    for (const p of files) {
      const text = readFileSync(new URL(p, import.meta.url), "utf8");
      for (const m of text.matchAll(/github\.com\/([\w.-]+)\/bardo\b/g))
        expect(m[1], p).toBe("bardo-ttrpg");
    }
  });

  it("names its repository (npm provenance needs it), home page, bug tracker and keywords", () => {
    expect(MANIFEST.repository).toEqual({
      type: "git",
      url: "git+https://github.com/bardo-ttrpg/bardo-cli.git",
      directory: "packages/cli",
    });
    expect(MANIFEST.homepage).toBe(
      "https://github.com/bardo-ttrpg/bardo-cli#readme",
    );
    expect(MANIFEST.bugs).toEqual({
      url: "https://github.com/bardo-ttrpg/bardo-cli/issues",
    });
    expect(MANIFEST.publishConfig).toEqual({ access: "public" });
    expect(Array.isArray(MANIFEST.keywords)).toBe(true);
    expect((MANIFEST.keywords as unknown[]).length).toBeGreaterThan(0);
  });

  it(
    "ships the root README unchanged",
    () => {
      packed();
      const root = readFileSync(
        new URL("../../../README.md", import.meta.url),
        "utf8",
      );
      const copy = readFileSync(
        new URL("../README.md", import.meta.url),
        "utf8",
      );
      expect(copy).toBe(root);
    },
    60_000 * SLOW,
  );
});
