// Issue #71: the campaigns folder. A relative or `~` BARDO_CAMPAIGNS lost every campaign, a
// missing folder or a file gave raw Node errors, and some campaigns were listed wrongly or not
// at all.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, describe, expect, it } from "vitest";
import { campaignsIn, campaignsRoot, rootProblem } from "../src/server.ts";

const BIN = fileURLToPath(new URL("../dist/bardo-mcp.mjs", import.meta.url));
const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});
const fresh = () => {
  const d = mkdtempSync(join(tmpdir(), "bardo-mcp-root-"));
  made.push(d);
  return d;
};

describe("the campaigns folder (#71)", () => {
  it("reads a leading ~ as the home folder, and refuses a relative one in Bardo's words", () => {
    expect(campaignsRoot("~/Bardo", "/home/you")).toBe(
      join("/home/you", "Bardo"),
    );
    expect(campaignsRoot("~", "/home/you")).toBe("/home/you");
    expect(campaignsRoot(undefined, "/home/you")).toBe(
      join("/home/you", "Bardo"),
    );
    expect(campaignsRoot("", "/home/you")).toBe(join("/home/you", "Bardo"));
    // an extension's placeholder left unexpanded, as a client may pass it
    const placeholder = ["$", "{user_config.campaigns}"].join("");
    for (const relative of ["rel/camps", placeholder])
      expect(rootProblem(campaignsRoot(relative, "/home/you"))).toMatch(
        /must be a full path, and BARDO_CAMPAIGNS is/,
      );
  });
  it("names a file, and a folder that is itself a campaign; a missing one is no fault", () => {
    const home = fresh();
    expect(rootProblem(join(home, "missing"))).toBeNull();
    writeFileSync(join(home, "file"), "x");
    expect(rootProblem(join(home, "file"))).toMatch(/is a file, not a folder/);
    mkdirSync(join(home, "camp"));
    writeFileSync(join(home, "camp", "bardo.json"), "{}");
    expect(rootProblem(join(home, "camp"))).toMatch(/is itself a campaign/);
    if (process.platform !== "win32") {
      symlinkSync(join(home, "nowhere"), join(home, "dangling"));
      expect(rootProblem(join(home, "dangling"))).toMatch(/a link to nothing/);
    }
  });
  it("lists a campaign whose folder the server cannot name, and never a bardo.json that is a folder", () => {
    const root = fresh();
    // NFC Café here; macOS reads an NFD Cafe\u0301 as the same name, so it gets its own folder below
    for (const folder of ["Café", "हिन्दी", "plain"]) {
      mkdirSync(join(root, folder));
      writeFileSync(join(root, folder, "bardo.json"), '{"bardo":2,"name":"X"}');
    }
    mkdirSync(join(root, "dirjson", "bardo.json"), { recursive: true });
    // a name with markup, or a hidden folder, is still left out
    for (const folder of ["a`b", ".hidden", "\u3164", "\u3164x"]) {
      mkdirSync(join(root, folder));
      writeFileSync(join(root, folder, "bardo.json"), "{}");
    }
    const listed = campaignsIn(root);
    expect(listed.map((c) => [c.folder, c.usable !== false]).sort()).toEqual(
      [
        ["Café", false],
        ["हिन्दी", false],
        ["plain", true],
      ].sort(),
    );
  });
  it("lists a campaign whose folder name holds combining marks (an NFD é)", () => {
    const root = fresh();
    mkdirSync(join(root, "Cafe\u0301"));
    writeFileSync(
      join(root, "Cafe\u0301", "bardo.json"),
      '{"bardo":2,"name":"X"}',
    );
    expect(campaignsIn(root).map((c) => c.usable)).toEqual([false]);
  });
  it("with BARDO_CAMPAIGNS ~/camps, makes and lists the campaign under the home folder", async () => {
    const home = fresh();
    const client = new Client({ name: "test", version: "0" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [BIN],
        cwd: fresh(),
        env: {
          ...(process.env as Record<string, string>),
          HOME: home,
          USERPROFILE: home,
          BARDO_CAMPAIGNS: "~/camps",
        },
        stderr: "pipe",
      }),
    );
    try {
      const call = async (name: string, args: Record<string, unknown>) =>
        (await client.callTool({ name, arguments: args })) as {
          isError?: boolean;
          content: { text: string }[];
        };
      const missing = await call("bardo", { campaign: "one", args: ["scene"] });
      expect(missing.isError).toBe(true);
      expect(missing.content[0]?.text).toMatch(/No campaign is in the folder/);
      const init = await call("bardo", {
        campaign: "one",
        args: ["init", "--name", "One"],
      });
      expect(init.isError, init.content[0]?.text).not.toBe(true);
      expect(existsSync(join(home, "camps", "one", "bardo.json"))).toBe(true);
      // a campaign the server can play carries no note to rename it (PR #86 review)
      const list = (await call("campaigns", {})).content[0]?.text ?? "";
      expect(list).toContain("`one`: One");
      expect(list).not.toMatch(/rename/);
    } finally {
      await client.close();
    }
  });
});
