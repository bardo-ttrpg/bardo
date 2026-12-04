// The desktop extension (bardo.mcpb): its manifest, and the server run from the staged bundle,
// laid out as Claude Desktop unpacks it, with the CLI it runs inside.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { describe, expect, it } from "vitest";
import { SLOW } from "../../cli/test/slow.ts";
import pkg from "../package.json" with { type: "json" };

const at = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const manifest = JSON.parse(readFileSync(at("mcpb/manifest.json"), "utf8"));

describe("the desktop extension", () => {
  it("keeps the package's version, and points the server at the folder the player picks", () => {
    expect(manifest.version).toBe(pkg.version);
    expect(manifest.server.mcp_config).toEqual({
      command: "node",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the .mcpb manifest's own placeholder
      args: ["${__dirname}/server/bardo-mcp.mjs"],
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the .mcpb manifest's own placeholder
      env: { BARDO_CAMPAIGNS: "${user_config.campaigns}" },
    });
    expect(manifest.user_config.campaigns).toMatchObject({
      type: "directory",
      required: true,
    });
  });
  it(
    "packs, and its server runs from the bundle with the CLI inside it",
    async () => {
      execFileSync(process.execPath, [at("scripts/pack-mcpb.ts")], {
        stdio: "pipe",
      });
      const home = mkdtempSync(join(tmpdir(), "bardo-mcpb-"));
      const client = new Client({ name: "test", version: "0" });
      const { BARDO_CAMPAIGN: _, ...env } = process.env;
      try {
        await client.connect(
          new StdioClientTransport({
            command: process.execPath,
            args: [at("build/mcpb/server/bardo-mcp.mjs")],
            // no workspace to fall back on: the bundle's own node_modules or nothing
            cwd: home,
            env: { ...(env as Record<string, string>), BARDO_CAMPAIGNS: home },
            stderr: "pipe",
          }),
        );
        const r = (await client.callTool({
          name: "bardo",
          arguments: { campaign: "one", args: ["init", "--name", "One"] },
        })) as { isError?: boolean; content: { text: string }[] };
        expect(r.isError, r.content[0]?.text).not.toBe(true);
        const guide = (await client.callTool({
          name: "bardo",
          arguments: { campaign: "one", args: ["guide"] },
        })) as { content: { text: string }[] };
        expect(guide.content[0]?.text).toContain("# Game Master guide: One");
      } finally {
        await client.close();
        rmSync(home, { recursive: true, force: true });
      }
    },
    120_000 * SLOW,
  );
});
