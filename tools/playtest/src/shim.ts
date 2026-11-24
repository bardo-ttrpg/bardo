// The run's `bardo`: bin/bardo execs `node shim.ts <campaign> <bardo.mjs> <args...>`. It runs
// this checkout's bardo on the run's campaign only (review m4 F2): --campaign or BARDO_CAMPAIGN
// naming another folder, and `init` (the campaign exists), are refused with a nonzero exit
// before bardo starts. Then it moves into the campaign and sets BARDO_CAMPAIGN to it, so a
// command run from any other folder still plays this campaign (re-review F2). The bubblewrap
// sandbox is the real boundary; this is a second layer. Only node: built-ins here, since every
// bardo call loads this file.
import { appendFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** Flags that take a value, as `--flag value` or `--flag=value`. */
const GLOBAL_VALUE = new Set(["--campaign", "--log-level", "--completions"]);

const real = (p: string) => {
  try {
    return realpathSync.native(p);
  } catch {
    return resolve(p);
  }
};

/** Positional arguments of `args`, skipping flags and the values of `valued` flags. */
function positionals(args: readonly string[], valued: ReadonlySet<string>) {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--") {
      out.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith("-")) {
      if (valued.has(a)) i++;
      continue;
    }
    out.push(a);
  }
  return out;
}

/** Why the shim refuses `args`, or null to run them. */
export function shimRefusal(
  args: readonly string[],
  at: {
    readonly campaign: string;
    readonly cwd: string;
    readonly envCampaign: string | undefined;
  },
): string | null {
  const campaign = real(at.campaign);
  const elsewhere = (p: string) => real(resolve(at.cwd, p)) !== campaign;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--") break;
    const value =
      a === "--campaign"
        ? (args[i + 1] ?? "")
        : a.startsWith("--campaign=")
          ? a.slice("--campaign=".length)
          : null;
    if (value !== null && (value === "" || elsewhere(value)))
      return `--campaign must be this run's campaign (${at.campaign}); this playtest plays no other.`;
  }
  if (at.envCampaign !== undefined && elsewhere(at.envCampaign))
    return `BARDO_CAMPAIGN must be this run's campaign (${at.campaign}) or unset.`;
  if (positionals(args, GLOBAL_VALUE)[0] === "init")
    return `init is not for a playtest: the run's campaign exists (${at.campaign}), and it is the only one.`;
  return null;
}

/** Set on the harness's own commands, which the call log leaves out. */
export const HARNESS_ENV = "BARDO_PLAYTEST_HARNESS";

/** Where a run keeps the `bardo` commands its player ran, in order: one JSON array per line. */
export const callsPath = (campaign: string) =>
  join(dirname(campaign), "out", "bardo-calls.jsonl");

/** Appends one command to the run's call log; a log it cannot write is no reason to fail. */
export function logCall(campaign: string, args: readonly string[]) {
  try {
    appendFileSync(
      callsPath(campaign),
      `${JSON.stringify(withoutCampaign(args))}\n`,
    );
  } catch {
    // the assertions that read the log then find no such call
  }
}

/** `args` without --campaign and its value (the shim sets BARDO_CAMPAIGN instead). */
export function withoutCampaign(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--") {
      out.push(...args.slice(i));
      break;
    }
    if (a === "--campaign") i++;
    else if (!a.startsWith("--campaign=")) out.push(a);
  }
  return out;
}

if (import.meta.main) {
  const [campaign, dist, ...args] = process.argv.slice(2);
  if (!campaign || !dist) {
    process.stderr.write("usage: shim.ts <campaign> <bardo.mjs> <args...>\n");
    process.exit(2);
  }
  const why = shimRefusal(args, {
    campaign,
    cwd: process.cwd(),
    envCampaign: process.env.BARDO_CAMPAIGN,
  });
  if (why !== null) {
    if (args.includes("--json"))
      process.stdout.write(
        `${JSON.stringify({ ok: false, error: { code: "PLAYTEST_REFUSED", message: why, hint: "Play the campaign in this folder." } })}\n`,
      );
    else process.stderr.write(`error PLAYTEST_REFUSED: ${why}\n`);
    process.exit(2);
  }
  if (process.env[HARNESS_ENV] !== "1") logCall(campaign, args);
  // The run's campaign, whatever folder the command came from. A --campaign that passed
  // names it already, perhaps relative to the old folder: dropped, BARDO_CAMPAIGN says it.
  process.chdir(campaign);
  process.env.BARDO_CAMPAIGN = campaign;
  // bardo reads process.argv.slice(2): make it what `node bardo.mjs <args>` would give.
  process.argv = [process.argv[0] as string, dist, ...withoutCampaign(args)];
  await import(pathToFileURL(dist).href);
}
