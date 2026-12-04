// The manifests that let each agent install the bardo-gm skill from this repository
// (docs/distribution.md): they agree with each other and with the CLI's version.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const ROOT = new URL("../../../", import.meta.url);
const json = (p: string) =>
  JSON.parse(readFileSync(new URL(p, ROOT), "utf8")) as Record<string, unknown>;
const VERSION = json("packages/cli/package.json").version;

describe("the agent plugin manifests", () => {
  it("Agent Plugins plugin.json (Codex, Copilot, Cursor, Antigravity) keeps to its schema and the CLI's version", () => {
    const plugin = json("plugin.json");
    expect(plugin.$schema).toBe(
      "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
    );
    // the schema allows these keys and no others
    for (const k of Object.keys(plugin))
      expect([
        "$schema",
        "name",
        "version",
        "description",
        "author",
        "homepage",
        "repository",
        "license",
        "keywords",
        "extensions",
      ]).toContain(k);
    expect(plugin.name).toBe("bardo");
    expect(plugin.version).toBe(VERSION);
    expect(plugin.license).toBe("MIT");
  });
  it("the plugin root, this repository, holds the one skill every manifest installs", () => {
    expect(existsSync(new URL("skills/bardo-gm/SKILL.md", ROOT))).toBe(true);
    for (const p of [".claude-plugin/marketplace.json"]) {
      const m = json(p) as { plugins: { name: string; source: unknown }[] };
      expect(m.plugins).toEqual([
        expect.objectContaining({ name: "bardo", source: "./" }),
      ]);
    }
    const codex = json(".agents/plugins/marketplace.json") as {
      name: string;
      plugins: Record<string, unknown>[];
    };
    expect(codex.name).toBe(json(".claude-plugin/marketplace.json").name);
    expect(codex.plugins).toEqual([
      {
        name: "bardo",
        source: { source: "local", path: "./" },
        policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" },
        category: "Games",
      },
    ]);
  });
  it("Claude Code's plugin keeps the CLI's version, and every manifest shows the same icon", () => {
    expect(json(".claude-plugin/plugin.json").version).toBe(VERSION);
    expect(existsSync(new URL("assets/icon.png", ROOT))).toBe(true);
    expect(json("plugin.json")).toMatchObject({
      extensions: {
        "com.openai": { interface: { logo: "./assets/icon.png" } },
      },
    });
  });
  it("Copilot reads the same marketplace as Claude Code", () => {
    expect(json(".github/plugin/marketplace.json")).toEqual(
      json(".claude-plugin/marketplace.json"),
    );
  });
  it("the Gemini CLI extension keeps the CLI's version and loads no context into every session", () => {
    const gemini = json("gemini-extension.json");
    expect(gemini).toMatchObject({ name: "bardo", version: VERSION });
    // an extension's GEMINI.md (or contextFileName) loads into every Gemini session, campaign
    // or not: the guide belongs only in a campaign, so the root has none
    expect(gemini).not.toHaveProperty("contextFileName");
    expect(existsSync(new URL("GEMINI.md", ROOT))).toBe(false);
  });
  // directories such as Serverdex quote the README's opening: a version there goes stale at the
  // next release
  it("the README names no version of Bardo, so it cannot go stale", () => {
    const readme = readFileSync(new URL("README.md", ROOT), "utf8");
    expect(readme).not.toMatch(/\bversion \d+\.\d+/i);
    // the version alone, not inside another number ("Claude Code 2.1.275" holds "2.1.2")
    expect(readme).not.toMatch(
      new RegExp(
        `(?<![\\d.])${String(VERSION).replaceAll(".", "\\.")}(?!\\.?\\d)`,
      ),
    );
  });
  it("the README gives the install line for each agent", () => {
    const readme = readFileSync(new URL("README.md", ROOT), "utf8");
    for (const line of [
      "/plugin install bardo --marketplace bardo-ttrpg/bardo-cli",
      "codex plugin marketplace add bardo-ttrpg/bardo-cli",
      "copilot plugin marketplace add bardo-ttrpg/bardo-cli",
      "gemini extensions install https://github.com/bardo-ttrpg/bardo-cli",
      "agy plugin install https://github.com/bardo-ttrpg/bardo-cli",
      "npx skills add bardo-ttrpg/bardo-cli --skill bardo-gm",
    ])
      expect(readme).toContain(line);
  });
});
