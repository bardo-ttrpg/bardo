// The MCP server, driven as a desktop app drives it: the SDK's client over stdio, against the
// built bin (pnpm build), with a campaigns folder of its own.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { coreHardRules } from "../../cli/src/templates/guide.ts";
import { SLOW } from "../../cli/test/slow.ts";
import pkg from "../package.json" with { type: "json" };
import {
  campaignDir,
  GUIDE_HERE,
  HAND_EDIT_HERE,
  inTurn,
  KILL_AFTER_MS,
  MAX_OUTPUT,
  run,
  TIMEOUT_MS,
} from "../src/server.ts";

const BIN = fileURLToPath(new URL("../dist/bardo-mcp.mjs", import.meta.url));
const home = mkdtempSync(join(tmpdir(), "bardo-mcp-"));
const root = join(home, "campaigns");
let client: Client;

const call = async (args: Record<string, unknown>) => {
  const r = (await client.callTool({ name: "bardo", arguments: args })) as {
    content: { type: string; text: string }[];
    isError?: boolean;
  };
  return {
    text: r.content.map((c) => c.text).join(""),
    isError: r.isError === true,
  };
};

beforeAll(async () => {
  client = new Client({ name: "test", version: "0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [BIN],
      env: {
        ...(process.env as Record<string, string>),
        BARDO_CAMPAIGNS: root,
        // the server's own environment may name a campaign; a call's campaign must win
        BARDO_CAMPAIGN: join(home, "elsewhere"),
      },
      stderr: "pipe",
    }),
  );
});
afterAll(async () => {
  await client?.close();
  rmSync(home, { recursive: true, force: true });
});

describe("the Bardo MCP server", () => {
  it("names itself, and its instructions carry the guide's hard rules, never asking to read files", () => {
    expect(client.getServerVersion()).toMatchObject({
      name: "bardo",
      version: pkg.version,
    });
    const instructions = client.getInstructions() ?? "";
    // every rule word for word, but the sentence about reading files: here there are no file
    // tools, and the instructions say so (#72)
    const [before, after] = coreHardRules.split(" To look at campaign files");
    expect(instructions).toContain(before);
    expect(instructions).toContain(
      after?.slice(after.indexOf("refuses.") + "refuses.".length),
    );
    expect(instructions).not.toMatch(
      /use your own tools|reading and listing files/,
    );
    expect(instructions).toContain('`args: ["guide"]`');
  });
  // #72: the guide is written for an agent that can open the campaign's files; here it cannot
  it("prints the guide with a note that files cannot be opened here, and never tells the model to read them", async () => {
    const r = await call({ args: ["guide"] });
    expect(r.isError, r.text).toBe(false);
    expect(r.text.startsWith(GUIDE_HERE.trim())).toBe(true);
    expect(r.text).not.toMatch(
      /use your own tools for reading and listing files/,
    );
    expect(r.text).toContain("# ");
    // PR #92 review: JSON in any spelling stays JSON, help gets no note
    for (const args of [
      ["guide", "--json"],
      ["guide", "--json=true"],
      ["--json", "guide"],
    ]) {
      const j = await call({ args });
      expect(() => JSON.parse(j.text), args.join(" ")).not.toThrow();
      expect(j.text).not.toMatch(/use your own tools for reading/);
    }
    expect((await call({ args: ["guide", "--help"] })).text).not.toContain(
      GUIDE_HERE.trim(),
    );
  });
  it("answers a named folder with no campaign itself, never with the CLI's --campaign hint", async () => {
    const r = await call({ campaign: "nowhere-yet", args: ["scene"] });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('No campaign is in the folder "nowhere-yet"');
    expect(r.text).not.toContain("--campaign");
  });
  it(
    "stops a command that ignores SIGTERM, and cuts output well under a client's 10 MB",
    async () => {
      const own = mkdtempSync(join(tmpdir(), "bardo-mcp-fake-"));
      const fake = join(own, "fake-cli.mjs");
      writeFileSync(
        fake,
        `process.on("SIGTERM", () => {});
if (process.argv[2] === "loud") process.stdout.write("x".repeat(${2 * MAX_OUTPUT}));
setInterval(() => undefined, 1000);
`,
      );
      const started = Date.now();
      const slow = await run(["quiet"], own, fake, 300);
      expect(Date.now() - started).toBeLessThan(300 + KILL_AFTER_MS + 3000);
      expect(slow.code).toBe(1);
      expect(slow.stderr).toContain("The server stopped this bardo command");
      const loud = await run(["loud"], own, fake, 300);
      expect(loud.stdout.length).toBeLessThanOrEqual(MAX_OUTPUT);
      expect(loud.stderr).toContain("only its start is shown");
      // a read that printed too much is not asked to run history, which would print as much
      expect(loud.stderr).toContain("Ask for less");
      expect(MAX_OUTPUT).toBeLessThan(10 * 1024 * 1024);
      expect(TIMEOUT_MS).toBeLessThan(60_000);
      rmSync(own, { recursive: true, force: true });
    },
    20_000 * SLOW,
  );
  it("has two tools: campaigns, and bardo for one command", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["bardo", "campaigns"]);
  });
  it("makes a campaign in the campaigns folder, lists it, and plays it", async () => {
    const none = await client.callTool({ name: "campaigns", arguments: {} });
    expect(JSON.stringify(none)).toContain("No campaigns yet");
    const made = await call({
      campaign: "ash-road",
      args: ["init", "--name", "Ash Road"],
    });
    expect(made.isError, made.text).toBe(false);
    expect(existsSync(join(root, "ash-road", "bardo.json"))).toBe(true);
    const list = await client.callTool({ name: "campaigns", arguments: {} });
    expect(JSON.stringify(list)).toContain("`ash-road`: Ash Road");
    const guide = await call({ campaign: "ash-road", args: ["guide"] });
    expect(guide.isError).toBe(false);
    expect(guide.text).toContain("# Game Master guide: Ash Road");
    // a refusal comes back as an error, with Bardo's own words
    const refused = await call({
      campaign: "ash-road",
      args: ["roll", "2d6", "--who", "nobody"],
    });
    expect(refused.isError).toBe(true);
    expect(refused.text).not.toBe("");
  });
  it("runs only the guide and help without a campaign", async () => {
    const topic = await call({ args: ["guide", "rolls"] });
    expect(topic.isError, topic.text).toBe(false);
    expect(topic.text).toContain("# bardo guide rolls");
    expect((await call({ args: ["scene"] })).isError).toBe(true);
  });
  it("never reaches outside the campaigns folder", async () => {
    for (const campaign of ["../out", "a/b", "/tmp/x", "..", "CON", "x "]) {
      const r = await call({ campaign, args: ["init", "--name", "X"] });
      expect(r.isError, campaign).toBe(true);
    }
    for (const args of [
      ["scene", "--campaign", home],
      ["scene", `--campaign=${home}`],
    ]) {
      const r = await call({ campaign: "ash-road", args });
      expect(r.isError, args.join(" ")).toBe(true);
      expect(r.text).toMatch(/Leave out --campaign/);
    }
    // init takes the folder the server gives it, whatever words come with it (issue #70)
    for (const args of [
      ["--json", "init", join(home, "escape"), "--name", "E"],
      ["init", join(home, "escape"), "--name", "E"],
      ["init", "../escape", "--name", "E"],
      ["init", "--here", "--name", "E"],
      ["--log-level", "none", "init", "../../escape"],
      ["--version", "init", "x"],
    ]) {
      const r = await call({ campaign: "r", args });
      expect(r.isError, args.join(" ")).toBe(true);
    }
    expect(readdirSync(home)).toEqual(["campaigns"]);
    expect(readdirSync(root)).toEqual(["ash-road"]);
  });
  it("takes --json before the command, as the CLI does", async () => {
    const r = await call({ campaign: "ash-road", args: ["--json", "scene"] });
    expect(r.isError, r.text).toBe(false);
    expect(JSON.parse(r.text)).toMatchObject({ ok: true, command: "scene" });
  });
  it("runs help and the version alone without a campaign, and refuses --write", async () => {
    for (const args of [["-h"], ["-v"], ["--json", "--version"]])
      expect((await call({ args })).isError, args.join(" ")).toBe(false);
    for (const args of [
      ["guide", "--write"],
      ["guide", "--write=true"],
      ["guide", "--write=yes", "--force"],
    ]) {
      const w = await call({ args });
      expect(w.isError, args.join(" ")).toBe(true);
      expect(w.text).toMatch(/--write writes into a campaign/);
    }
  });
  // #72: an answer that asks for a hand edit says what the model can do instead here
  it("adds what to do to a refusal that asks for a hand edit, which the model cannot make here", async () => {
    const made = await call({
      campaign: "torn",
      args: ["init", "--name", "T"],
    });
    expect(made.isError, made.text).toBe(false);
    writeFileSync(
      join(root, "torn", "npcs", "mara.md"),
      "---\nbardo: npc\nid: mara\nname: [\n---\n",
    );
    const r = await call({ campaign: "torn", args: ["scene"] });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("Fix it by hand");
    expect(r.text.endsWith(HAND_EDIT_HERE)).toBe(true);
    expect(HAND_EDIT_HERE).toMatch(/ask the player/);
    // JSON stays JSON; a refusal that asks for no hand edit gets no note
    const j = await call({ campaign: "torn", args: ["--json", "scene"] });
    expect(JSON.parse(j.text)).toMatchObject({ error: { code: "BAD_FILE" } });
    const other = await call({ campaign: "ash-road", args: ["show", "x"] });
    expect(other.isError).toBe(true);
    expect(other.text).not.toContain(HAND_EDIT_HERE.trim());
    rmSync(join(root, "torn"), { recursive: true, force: true });
  });
  // #72: parallel calls on one campaign raced, and all but one got STALE
  it(
    "runs parallel calls on one campaign in turn, so each one is recorded",
    async () => {
      const added = await Promise.all(
        Array.from({ length: 6 }, (_, i) =>
          call({
            campaign: "ash-road",
            args: ["add", "npc", `Twin ${i}`, "--text", "A twin."],
          }),
        ),
      );
      for (const r of added) expect(r.isError, r.text).toBe(false);
      expect(readdirSync(join(root, "ash-road", "npcs"))).toEqual(
        expect.arrayContaining(
          Array.from({ length: 6 }, (_, i) => `twin-${i}.md`),
        ),
      );
    },
    60_000 * SLOW,
  );
  it("runs calls on one campaign in turn and on two campaigns at once", async () => {
    const started: string[] = [];
    let open = () => {};
    const gate = new Promise<void>((r) => {
      open = r;
    });
    const job = (name: string) => async () => {
      started.push(name);
      await gate;
      return name;
    };
    const first = inTurn("turns-a", job("a1"));
    const second = inTurn("turns-a", job("a2"));
    const other = inTurn("turns-b", job("b1"));
    await new Promise((r) => setTimeout(r, 50));
    expect(started).toEqual(["a1", "b1"]);
    open();
    expect(await Promise.all([first, second, other])).toEqual([
      "a1",
      "a2",
      "b1",
    ]);
    expect(started).toEqual(["a1", "b1", "a2"]);
    // a job that fails does not hold up the next one
    await expect(
      inTurn("turns-a", () => Promise.reject(new Error("x"))),
    ).rejects.toThrow("x");
    expect(await inTurn("turns-a", async () => "after")).toBe("after");
  });
  // #72: a campaign name is the player's words, never Markdown in the list
  it("lists a campaign name with Markdown in it as plain text", async () => {
    const made = await call({
      campaign: "ticks",
      args: ["init", "--name", "Tick `x` *bold* [l](u)"],
    });
    expect(made.isError, made.text).toBe(false);
    const list = (await client.callTool({
      name: "campaigns",
      arguments: {},
    })) as { content: { text: string }[] };
    expect(list.content[0]?.text).toContain(
      "- `ticks`: Tick \\`x\\` \\*bold\\* \\[l\\](u)",
    );
    rmSync(join(root, "ticks"), { recursive: true, force: true });
  });
  // #72: a call that asked for JSON gets the server's own refusals in the CLI's shape
  it("refuses in JSON when the call asked for JSON", async () => {
    for (const [campaign, args, code] of [
      ["ash-road", ["--json", "scene", "--campaign", home], "USAGE"],
      ["ash-road", ["--json", "--log-level", "x", "scene"], "USAGE"],
      [undefined, ["scene", "--json"], "USAGE"],
      ["../out", ["scene", "--json=true"], "USAGE"],
      ["r", ["init", "--json", "--here"], "USAGE"],
      ["nowhere-yet", ["scene", "--json"], "NO_CAMPAIGN"],
    ] as const) {
      const r = await call({
        ...(campaign === undefined ? {} : { campaign }),
        args: [...args],
      });
      expect(r.isError, args.join(" ")).toBe(true);
      const j = JSON.parse(r.text);
      expect(j, args.join(" ")).toMatchObject({
        ok: false,
        error: { code, message: expect.any(String) },
      });
      expect(Object.keys(j.error).sort()).toEqual(["code", "hint", "message"]);
    }
    // without --json, the same refusal is text
    const t = await call({ campaign: "nowhere-yet", args: ["scene"] });
    expect(t.text).toMatch(/^No campaign is in the folder/);
  });
  it("will not run without a campaign when one lies above its temporary folder", async () => {
    // a shared /tmp another user can write to, or a TMPDIR inside a campaign (PR #79 review)
    const planted = mkdtempSync(join(tmpdir(), "bardo-mcp-planted-"));
    writeFileSync(join(planted, "bardo.json"), '{"bardo":2,"name":"Planted"}');
    const tmp = join(planted, "tmp");
    mkdirSync(tmp);
    const mine = new Client({ name: "test", version: "0" });
    try {
      await mine.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [BIN],
          env: {
            ...(process.env as Record<string, string>),
            BARDO_CAMPAIGNS: root,
            TMPDIR: tmp,
            TEMP: tmp,
            TMP: tmp,
          },
          stderr: "pipe",
        }),
      );
      const guide = (await mine.callTool({
        name: "bardo",
        arguments: { args: ["guide"] },
      })) as { isError?: boolean; content: { text: string }[] };
      expect(guide.isError).toBe(true);
      expect(guide.content[0]?.text).toMatch(/A campaign lies above/);
      expect(guide.content[0]?.text).not.toContain("Planted");
      expect(existsSync(join(planted, "AGENTS.md"))).toBe(false);
    } finally {
      await mine.close();
      rmSync(planted, { recursive: true, force: true });
    }
  });
  it("a call with no campaign finds no campaign above the campaigns folder, and writes nothing", async () => {
    const outer = mkdtempSync(join(tmpdir(), "bardo-mcp-outer-"));
    const mine = new Client({ name: "test", version: "0" });
    try {
      await mine.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [BIN],
          env: {
            ...(process.env as Record<string, string>),
            BARDO_CAMPAIGNS: join(outer, "campaigns"),
          },
          stderr: "pipe",
        }),
      );
      const made = (await mine.callTool({
        name: "bardo",
        arguments: { campaign: "inner", args: ["init", "--name", "Inner"] },
      })) as { isError?: boolean };
      expect(made.isError).not.toBe(true);
      // make the folder around the campaigns folder a campaign, named Inner
      writeFileSync(
        join(outer, "bardo.json"),
        readFileSync(join(outer, "campaigns", "inner", "bardo.json")),
      );
      const guide = (await mine.callTool({
        name: "bardo",
        arguments: { args: ["guide"] },
      })) as {
        content: { text: string }[];
      };
      expect(guide.content[0]?.text).not.toContain("Inner");
      const write = (await mine.callTool({
        name: "bardo",
        arguments: { args: ["guide", "--write"] },
      })) as { isError?: boolean };
      expect(write.isError).toBe(true);
      expect(existsSync(join(outer, "AGENTS.md"))).toBe(false);
    } finally {
      await mine.close();
      rmSync(outer, { recursive: true, force: true });
    }
  });
  it("a campaign's folder is always a direct child of the campaigns folder (property)", () => {
    const base = join(home, "root");
    fc.assert(
      fc.property(fc.string({ maxLength: 80 }), (name) => {
        const dir = campaignDir(base, name);
        if (dir !== null) {
          expect(dirname(dir)).toBe(base);
          expect(dir.slice(base.length + 1)).toBe(name);
        }
      }),
      { numRuns: 2000 },
    );
    mkdirSync(base, { recursive: true });
  });
});
