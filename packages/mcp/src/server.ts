// Bardo as an MCP server: two tools over the real `bardo` CLI, which runs as a child process for
// each command, so the server holds no game logic and every rule the CLI keeps still holds.
import { type ExecFileException, execFile } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { type ErrorCode, validCampaignName } from "@bardo/core";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { jsonMode } from "../../cli/src/argv.ts";
import {
  coreHardRules,
  markdownText,
  role,
} from "../../cli/src/templates/guide.ts";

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

// the guide's rules for a terminal: here the model reads the world through bardo alone (#72)
const READ_FILES =
  " To look at campaign files, use your own tools for reading and listing files, not shell commands such as `ls`, `find` or `cat`, which such a setup refuses.";
if (!coreHardRules.includes(READ_FILES))
  throw new Error("The guide's hard rules changed: update READ_FILES.");

export const instructions = `# Bardo Game Master

You are the Game Master of a tabletop RPG campaign kept by Bardo. ${role}

${coreHardRules.replace(READ_FILES, "")}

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

// under the 60 s a client commonly waits, so the "stopped" answer reaches the model (#72)
export const TIMEOUT_MS = 45_000;
/** How long a process stopped for its time has to exit before it is killed. */
export const KILL_AFTER_MS = 5_000;
// far under the 10 MB a client reads as one message (#72). Only a rare call passes it, such
// as a thousand long history entries at once, and the answer then says to ask for less.
export const MAX_OUTPUT = 1024 * 1024;

/**
 * What a call answers for a finished bardo process. A process stopped by the server (too slow,
 * or too much output) may have saved its change before it stopped, so the answer says to look
 * before running it again; no answer repeats the command line, which holds the campaign's path.
 */
export const ranOf = (
  error: ExecFileException | null,
  stdout: string,
  stderr: string,
): Ran => {
  if (error === null) return { code: 0, stdout, stderr };
  // too much output: the answer is cut, so ask for less (a command that writes prints little)
  if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
    return {
      code: 1,
      stdout,
      stderr: `${stderr}\nThe server stopped this bardo command: its output passed ${MAX_OUTPUT / 1024 / 1024} MB, so only its start is shown. Ask for less: a smaller --limit, fewer --days, or one guide topic. If the command changes the campaign, it may have been recorded: run bardo history --limit 5 to see, before you run it again.`,
    };
  if (error.killed === true || typeof error.signal === "string")
    return {
      code: 1,
      stdout,
      stderr: `${stderr}\nThe server stopped this bardo command: it ran past ${TIMEOUT_MS / 1000} s. It may have been recorded before it stopped: run bardo history to see, before you run it again.`,
    };
  return {
    code: typeof error.code === "number" ? error.code : 1,
    stdout,
    // with --json, a refused command answers on stdout alone
    stderr:
      stderr !== "" || stdout !== ""
        ? stderr
        : `The bardo command could not run${typeof error.code === "string" ? ` (${error.code})` : ""}.`,
  };
};

export const run = (
  args: readonly string[],
  cwd: string,
  bin: string = CLI_BIN,
  timeout: number = TIMEOUT_MS,
) =>
  new Promise<Ran>((resolve) => {
    // BARDO_CAMPAIGN would name another campaign than the one the call names
    const { BARDO_CAMPAIGN: _, ...env } = process.env;
    let kill: NodeJS.Timeout | undefined;
    const child = execFile(
      process.execPath,
      [bin, ...args],
      { cwd, env, timeout, maxBuffer: MAX_OUTPUT, windowsHide: true },
      (error, stdout, stderr) => {
        clearTimeout(kill);
        resolve(ranOf(error, stdout, stderr));
      },
    );
    // a process that ignores SIGTERM would hold the call open and outlive it
    kill = setTimeout(() => child.kill("SIGKILL"), timeout + KILL_AFTER_MS);
  });

const turns = new Map<string, Promise<unknown>>();

/**
 * Runs `job` once every job before it on the same campaign has ended, so a campaign runs one
 * command at a time: parallel calls each read it, and the first to commit made the others STALE
 * (#72). Jobs on other campaigns run at once.
 */
export const inTurn = <T>(campaign: string, job: () => Promise<T>) => {
  const done = (turns.get(campaign) ?? Promise.resolve()).then(job);
  turns.set(
    campaign,
    done.catch(() => undefined),
  );
  return done;
};

/**
 * The campaigns in `root`: each folder a call can name that holds a bardo.json (a linked folder
 * too), with the campaign's name, or its folder's where bardo.json gives no name Bardo accepts.
 * Only a plain file of up to 1 MiB is read, so a pipe or a huge file never holds the server up.
 */
// letters with their accents (an NFD é, Hindi, Thai), digits and . _ - and spaces; never a
// character that shows as nothing (a Hangul filler), so no listed name looks blank (#71)
const PLAIN_FOLDER =
  /^(?!.*\p{Default_Ignorable_Code_Point})[\p{L}\p{N}_][\p{L}\p{M}\p{N} ._-]{0,63}$/u;

export const campaignsIn = (root: string) =>
  existsSync(root)
    ? readdirSync(root).flatMap((folder) => {
        const dir = join(root, folder);
        const file = join(dir, "bardo.json");
        let info: ReturnType<typeof statSync>;
        try {
          if (!statSync(dir).isDirectory()) return [];
          info = statSync(file);
        } catch {
          return []; // no bardo.json, a broken link, a folder it may not read
        }
        if (info.isDirectory()) return [];
        // a campaign the CLI made in a folder this server cannot name (Café, salt.road) is listed,
        // not lost (#71); one whose name would carry markup or is hidden is still left out
        const usable = campaignDir(root, folder) !== null;
        if (!usable && !PLAIN_FOLDER.test(folder)) return [];
        let name = folder;
        if (info.isFile() && info.size <= 1024 * 1024)
          try {
            const n = JSON.parse(
              readFileSync(file, "utf8").replace(/^\uFEFF/, ""),
            ).name;
            if (typeof n === "string" && validCampaignName(n)) name = n;
          } catch {
            // a bardo.json Bardo cannot read is listed by its folder; bardo check names the fault
          }
        return [{ folder, name, ...(usable ? {} : { usable: false }) }];
      })
    : [];

const text = (t: string, isError = false) => ({
  content: [{ type: "text" as const, text: t }],
  ...(isError ? { isError: true } : {}),
});

/**
 * What the model reads before the guide through this server: the guide is written for an agent
 * that can open the campaign's files, and here it cannot (#72).
 */
export const GUIDE_HERE =
  "Through this server you cannot open, read, write or edit the campaign's files: skip what the guide says about doing so by hand (`bardo.json`, `AGENTS.md` and its `## Your notes`, files in `rules/`), and leave out `--campaign`. Use `bardo` commands for everything; where no command does it, ask the player to make that change in the campaign folder.\n\n";

/**
 * What the model reads after a refusal that asks for a change by hand (`BAD_FILE`'s "Fix it by
 * hand", a hand edit `check --accept` would adopt), which it cannot make here (#72).
 */
export const HAND_EDIT_HERE =
  "\n\nThrough this server you cannot edit the campaign's files: ask the player to make the change this asks for by hand in the campaign folder, then run bardo check.";

/** A command's answer; the guide's, as it reads through this server. */
const answer = (args: readonly string[], r: Ran) => {
  const guide = args[0] === "guide" && r.code === 0;
  const out = guide ? r.stdout.replace(READ_FILES, "") : r.stdout;
  // the notes go with text alone: never JSON (--json or --json=true)
  const plain = !jsonMode(args);
  // GUIDE_HERE leads guide text alone: never help or a write's answer
  const lead =
    guide &&
    plain &&
    !args.some(
      (a) => ALONE.includes(a) || a === "--write" || a.startsWith("--write="),
    )
      ? GUIDE_HERE
      : "";
  const said = `${lead}${out}${r.stderr}`.trimEnd();
  const tail =
    r.code !== 0 && plain && /\bby hand\b|\bhand edits?\b/i.test(said)
      ? HAND_EDIT_HERE
      : "";
  return text(`${said}${tail}`, r.code !== 0);
};

const ALONE = ["--help", "-h", "--version", "-v"];

/** What a call may run without a campaign: the guide, and help. */
const needsNoCampaign = (args: readonly string[]) =>
  args[0] === "guide" || args.some((a) => ALONE.includes(a));

/** Whether a folder or one above it holds a campaign, which Bardo would find from there. */
const campaignAbove = (dir: string): boolean => {
  if (existsSync(join(dir, "bardo.json"))) return true;
  const up = dirname(dir);
  return up !== dir && campaignAbove(up);
};

/**
 * The words with the command first, or null. The CLI takes global flags before the command, and
 * one of them made `init` miss the folder the server gives it; only --json may come first here,
 * and it moves after the command. Help and the version alone stay as they are.
 */
export const commandFirst = (
  args: readonly string[],
): readonly string[] | null => {
  const at = args.findIndex((a) => !a.startsWith("-"));
  if (at < 0)
    return args.some((a) => ALONE.includes(a)) &&
      args.every((a) => a === "--json" || ALONE.includes(a))
      ? args
      : null;
  const before = args.slice(0, at);
  if (!before.every((a) => a === "--json")) return null;
  return [args[at] ?? "", ...before, ...args.slice(at + 1)];
};

/** Whether `init`'s words name nothing but --name and --json: the server gives the folder. */
const initKeepsItsFolder = (rest: readonly string[]) => {
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] ?? "";
    if (a === "--json" || a === "--help" || a.startsWith("--name=")) continue;
    if (a === "--name" && i + 1 < rest.length) {
      i++;
      continue;
    }
    return false;
  }
  return true;
};

/**
 * The campaigns folder `BARDO_CAMPAIGNS` names, else Bardo in the home folder, with a leading
 * `~` read as the home folder (a hand-written JSON config does not expand it, #71).
 */
export const campaignsRoot = (named: string | undefined, home: string) => {
  const value = named || join(home, "Bardo");
  if (value === "~") return home;
  return value.startsWith("~/") || value.startsWith("~\\")
    ? join(home, value.slice(2))
    : value;
};

/**
 * What is wrong with the campaigns folder, in Bardo's words, or null: it must be a full path,
 * and a folder, not a file nor a campaign itself (#71). A missing one is no fault: init makes it.
 */
export const rootProblem = (root: string): string | null => {
  if (!isAbsolute(root))
    return `The campaigns folder must be a full path, and BARDO_CAMPAIGNS is "${root}". Set it to one, such as /home/you/Bardo, in the server's settings.`;
  if (!existsSync(root)) {
    // a link to nothing is not missing: init could not make a folder there
    try {
      lstatSync(root);
      return `The campaigns folder ${root} is a link to nothing. Point BARDO_CAMPAIGNS at a folder in the server's settings.`;
    } catch {
      return null;
    }
  }
  try {
    if (!statSync(root).isDirectory())
      return `The campaigns folder ${root} is a file, not a folder. Pick a folder in the server's settings (BARDO_CAMPAIGNS).`;
  } catch {
    return `The campaigns folder ${root} cannot be read.`;
  }
  if (existsSync(join(root, "bardo.json")))
    return `The campaigns folder ${root} is itself a campaign. Pick the folder that holds your campaign folders in the server's settings (BARDO_CAMPAIGNS).`;
  return null;
};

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
      const problem = rootProblem(root);
      if (problem !== null) return text(problem, true);
      const found = campaignsIn(root).map(
        (c) =>
          `- \`${c.folder}\`: ${markdownText(c.name)}${c.usable === false ? " (this folder's name cannot be used here: rename it with letters, digits, spaces, - and _ to play it)" : ""}`,
      );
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
    async ({ campaign, args: given }) => {
      // the server's own refusal, in the CLI's shape when the call asked for JSON
      const refused = (code: ErrorCode, message: string) =>
        text(
          jsonMode(given)
            ? JSON.stringify({
                ok: false,
                error: { code, message, hint: null },
              })
            : message,
          true,
        );
      if (given.some((a) => a === "--campaign" || a.startsWith("--campaign=")))
        return refused(
          "USAGE",
          "Leave out --campaign: name the campaign's folder as `campaign`.",
        );
      const args = commandFirst(given);
      if (args === null)
        return refused(
          "USAGE",
          'Put the command first: ["roll", "2d6", ...]. Only --json may come before it.',
        );
      if (campaign === undefined) {
        if (!needsNoCampaign(args))
          return refused(
            "USAGE",
            "Name the campaign's folder as `campaign` (call `campaigns` to list them).",
          );
        if (args.some((a) => a === "--write" || a.startsWith("--write=")))
          return refused(
            "USAGE",
            "Name the campaign's folder as `campaign`: --write writes into a campaign.",
          );
        // an empty folder of its own, so the campaigns folder's parents are never searched; and
        // none above it may hold a campaign Bardo would find (a shared /tmp, a TMPDIR inside one)
        const nowhere = mkdtempSync(join(tmpdir(), "bardo-mcp-"));
        try {
          if (campaignAbove(nowhere))
            return refused(
              "USAGE",
              `A campaign lies above the temporary folder (${tmpdir()}), so Bardo will not run without one: name the campaign's folder as \`campaign\`.`,
            );
          const r = await run(args, nowhere);
          return answer(args, r);
        } finally {
          rmSync(nowhere, { recursive: true, force: true });
        }
      }
      const problem = rootProblem(root);
      if (problem !== null) return refused("NO_CAMPAIGN", problem);
      const dir = campaignDir(root, campaign);
      if (dir === null)
        return refused(
          "USAGE",
          "A campaign is named by its folder: letters, digits, spaces, - and _, up to 64, starting with a letter or digit, with no path.",
        );
      if (args[0] === "init" && !initKeepsItsFolder(args.slice(1)))
        return refused(
          "USAGE",
          "For init, give only --name: the server makes the campaign's folder from `campaign`.",
        );
      if (
        args[0] !== "init" &&
        !args.some((a) => ALONE.includes(a)) &&
        !existsSync(join(dir, "bardo.json"))
      )
        return refused(
          "NO_CAMPAIGN",
          `No campaign is in the folder "${campaign}": call \`campaigns\` to list them, or create one with ["init", "--name", "<name>"].`,
        );
      if (args[0] === "init") mkdirSync(root, { recursive: true });
      // a folder named in another case is the same folder on macOS and Windows
      const r = await inTurn(dir.toLowerCase(), () =>
        run(
          args[0] === "init"
            ? ["init", dir, ...args.slice(1)]
            : ["--campaign", dir, ...args],
          // --help or --version before the campaigns folder exists: --campaign names the campaign,
          // so the folder it runs in only has to exist (#71)
          existsSync(root) ? root : tmpdir(),
        ),
      );
      return answer(args, r);
    },
  );

  return server;
}
