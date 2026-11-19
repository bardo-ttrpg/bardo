// The run's `bardo`: bin/bardo execs `node shim.ts <campaign> <bardo.mjs> <args...>`. It runs
// this checkout's bardo on the run's campaign only (review m4 F2): --campaign or BARDO_CAMPAIGN
// naming another folder, and `init` with a folder, are refused with a nonzero exit before
// bardo starts. The bubblewrap sandbox is the real boundary; this is a second layer. Only
// node: built-ins here, since every bardo call loads this file.
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** Flags that take a value, as `--flag value` or `--flag=value`. */
const GLOBAL_VALUE = new Set(["--campaign", "--log-level", "--completions"]);
const INIT_VALUE = new Set([...GLOBAL_VALUE, "--name"]);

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
  const words = positionals(args, GLOBAL_VALUE);
  if (words[0] === "init" && positionals(args, INIT_VALUE).length > 1)
    return `init takes no folder in a playtest: the run's campaign (${at.campaign}) is the only one.`;
  return null;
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
  // bardo reads process.argv.slice(2): make it what `node bardo.mjs <args>` would give.
  process.argv = [process.argv[0] as string, dist, ...args];
  await import(pathToFileURL(dist).href);
}
