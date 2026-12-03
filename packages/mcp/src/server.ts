// Bardo as an MCP server: two tools over the real `bardo` CLI, which runs as a child process for
// each command, so the server holds no game logic and every rule the CLI keeps still holds.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { coreHardRules, role } from "../../cli/src/templates/guide.ts";

/** The installed CLI's bin, beside this package in node_modules (or the workspace's). */
const CLI_BIN = join(
  dirname(
    createRequire(import.meta.url).resolve("@bardo-ttrpg/cli/package.json"),
  ),
  "dist",
  "bardo.mjs",
);

/**
 * A campaign's folder, directly inside `root`, or null for a name that is not a plain folder
 * name: no path, no dot, no space at either end (Windows drops a trailing one), and not a name
 * Windows reads as a device (`CON`, `nul`, `COM1`).
 */
export const campaignDir = (root: string, name: string) =>
  /^[A-Za-z0-9](?:[A-Za-z0-9 _-]{0,62}[A-Za-z0-9_-])?$/.test(name) &&
  !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(name)
    ? join(root, name)
    : null;

export const instructions = `# Bardo Game Master

You are the Game Master of a tabletop RPG campaign kept by Bardo. ${role}

${coreHardRules}

## Playing through this server

1. **Find the campaign.** Call \`campaigns\`: it lists the player's campaigns by folder. Name one as \`campaign\` in every \`bardo\` call.
2. **Read the guide.** Call \`bardo\` with the campaign and \`args: ["guide"]\`, and read all of it before you play: it is the campaign's own Game Master guide, for the modules it has on, with the owner's notes. A topic of it comes the same way: \`args: ["guide", "<topic>"]\`.
3. **Commands.** Where the guide says to run \`bardo <command> <words>\`, call \`bardo\` with those words as \`args\`, one call per command and each word its own item: \`bardo roll 2d6 --who wren --reason "Wren climbs"\` is \`["roll", "2d6", "--who", "wren", "--reason", "Wren climbs"]\`. Leave out \`--campaign\`: \`campaign\` names it. You cannot open the campaign's files here, so read the world through \`scene\`, \`history\`, \`brief\` and the other views the guide names.
4. **No campaign yet**: offer to create one: call \`bardo\` with a new folder name as \`campaign\` and \`["init", "--name", "<name>"]\`, then read its guide.
`;

interface Ran {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

const run = (args: readonly string[], cwd: string) =>
  new Promise<Ran>((resolve) => {
    // BARDO_CAMPAIGN would name another campaign than the one the call names
    const { BARDO_CAMPAIGN: _, ...env } = process.env;
    execFile(
      process.execPath,
      [CLI_BIN, ...args],
      {
        cwd,
        env,
        timeout: 60_000,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
      },
      (error, stdout, stderr) =>
        resolve({
          code:
            error === null
              ? 0
              : typeof error.code === "number"
                ? error.code
                : 1,
          stdout,
          stderr: error !== null && stderr === "" ? error.message : stderr,
        }),
    );
  });

const text = (t: string, isError = false) => ({
  content: [{ type: "text" as const, text: t }],
  ...(isError ? { isError: true } : {}),
});

/** What a call may run without a campaign: the guide, and help. */
const needsNoCampaign = (args: readonly string[]) =>
  args[0] === "guide" || args[0] === "--version" || args.includes("--help");

/** The MCP server for the campaigns in `root`, a folder of campaign folders. */
export function bardoServer(root: string, version: string) {
  const server = new McpServer({ name: "bardo", version }, { instructions });

  server.registerTool(
    "campaigns",
    {
      title: "List campaigns",
      description:
        "The player's Bardo campaigns: each folder in the campaigns folder that holds a campaign, and its name.",
      annotations: { readOnlyHint: true },
    },
    async () => {
      const found = existsSync(root)
        ? readdirSync(root, { withFileTypes: true }).flatMap((d) => {
            if (!d.isDirectory()) return [];
            const file = join(root, d.name, "bardo.json");
            if (!existsSync(file)) return [];
            let name = d.name;
            try {
              const n = JSON.parse(readFileSync(file, "utf8")).name;
              if (typeof n === "string") name = n;
            } catch {
              // a bardo.json Bardo cannot read is listed by its folder; bardo check names the fault
            }
            return [`- \`${d.name}\`: ${name}`];
          })
        : [];
      return text(
        found.length
          ? `Campaigns in ${root}:\n${found.join("\n")}`
          : `No campaigns yet in ${root}. Offer to create one: bardo with a new folder name as campaign and ["init", "--name", "<name>"].`,
      );
    },
  );

  server.registerTool(
    "bardo",
    {
      title: "Run a Bardo command",
      description:
        'Runs one bardo command in a campaign and returns what it prints. args are the words after `bardo`, each its own item: ["roll", "2d6", "--who", "wren", "--reason", "Wren climbs"]. ["guide"] prints the campaign\'s Game Master guide; read it first.',
      inputSchema: {
        campaign: z
          .string()
          .optional()
          .describe(
            "The campaign's folder name, as `campaigns` lists it. Leave it out only for guide and --help.",
          ),
        args: z
          .array(z.string().max(16_384))
          .min(1)
          .max(200)
          .describe("The words after `bardo`, one item each"),
      },
    },
    async ({ campaign, args }) => {
      if (args.some((a) => a === "--campaign" || a.startsWith("--campaign=")))
        return text(
          "Leave out --campaign: name the campaign's folder as `campaign`.",
          true,
        );
      if (campaign === undefined) {
        if (!needsNoCampaign(args))
          return text(
            "Name the campaign's folder as `campaign` (call `campaigns` to list them).",
            true,
          );
        mkdirSync(root, { recursive: true });
        const r = await run(args, root);
        return text(`${r.stdout}${r.stderr}`.trimEnd(), r.code !== 0);
      }
      const dir = campaignDir(root, campaign);
      if (dir === null)
        return text(
          "A campaign is named by its folder: letters, digits, spaces, - and _, up to 64, starting with a letter or digit, with no path.",
          true,
        );
      if (args[0] === "init") mkdirSync(root, { recursive: true });
      const r = await run(
        args[0] === "init"
          ? ["init", dir, ...args.slice(1)]
          : ["--campaign", dir, ...args],
        root,
      );
      return text(`${r.stdout}${r.stderr}`.trimEnd(), r.code !== 0);
    },
  );

  return server;
}
