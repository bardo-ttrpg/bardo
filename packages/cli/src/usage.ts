import { stripControl } from "@bardo/core";
import type { CliError } from "effect/cli";

/**
 * What a command-line error says, without the text that was typed. The parser runs before any
 * campaign is read, so there is no lens to redact with, and what the GM typed may be a hidden name,
 * a secret or a bidi control. Names the command itself declares (flags, arguments, the subcommands
 * it suggests) are safe to show; every rejected value is left out.
 */
const describe = (e: CliError.NonShowHelpErrors): string => {
  switch (e._tag) {
    case "UnrecognizedOption":
      return `Unrecognized flag.${suggestions(e.suggestions)}`;
    case "UnknownSubcommand":
      return `Unknown subcommand.${suggestions(e.suggestions)}`;
    case "UnexpectedArgument":
      return e.arguments.length === 1
        ? "Unexpected positional argument."
        : `Unexpected positional arguments (${e.arguments.length}).`;
    case "InvalidValue": {
      const what =
        e.kind === "argument" ? `argument <${e.option}>` : `flag --${e.option}`;
      if (e.kind === "flag" && e.value.length === 0)
        return `Missing value for ${what}.${expected(e.expected, e.value)}`;
      return `Invalid value for ${what}.${expected(e.expected, e.value)}`;
    }
    case "MissingOption":
      return `Missing required flag: --${e.option}`;
    case "MissingArgument":
      return `Missing required argument: ${e.argument}`;
    case "DuplicateOption":
      return `Duplicate flag name "${e.option}" in parent command "${e.parentCommand}" and subcommand "${e.childCommand}".`;
    case "ValidationError":
    case "UserError":
      return "The command line is not valid.";
  }
};

const suggestions = (names: readonly string[]) =>
  names.length === 0 ? "" : ` Did you mean ${names.join(", ")}?`;

/** The parser's own wording of what it wanted, unless that wording repeats the rejected value. */
const expected = (text: string, value: string) =>
  value !== "" && text.includes(value)
    ? ""
    : ` ${text.startsWith("Expected") ? text : `Expected: ${text}`}`;

/**
 * Each message once. `-xyz` is one error per letter, each with its own suggestions, so the unknown
 * flags become one message that offers every suggestion once (re-review m5-sec P3-7).
 */
export const usageMessage = (
  errors: readonly CliError.NonShowHelpErrors[],
  takesGmReply = false,
): string => {
  const flags = errors.filter((e) => e._tag === "UnrecognizedOption");
  const offered = [...new Set(flags.flatMap((e) => e.suggestions))];
  const messages = errors.map((e) =>
    e._tag === "UnrecognizedOption"
      ? `Unrecognized flag.${suggestions(offered)}`
      : describe(e),
  );
  const oldGm =
    takesGmReply &&
    flags.some((e) => e.option === "--gm" || e.option.startsWith("--gm="));
  return stripControl(
    [...new Set(messages), ...(oldGm ? [GM_REPLY_HINT] : [])].join(" "),
  );
};

/**
 * What an old `--gm` on a change with no secret form is told (known issue C): the flag that shows
 * the GM's whole reply is `--gm-reply`, and older guides still say `--gm`.
 */
export const GM_REPLY_HINT =
  "This command takes no --gm: use --gm-reply for the GM's whole reply, which changes nothing anyone sees.";

interface CommandNode {
  readonly name: string;
  buildHelpDoc(path: string[]): { flags: readonly { name: string }[] };
  readonly subcommands: readonly {
    readonly commands: readonly CommandNode[];
  }[];
}

/** Whether the command at `path` (the root's name first, as effect/cli reports it) takes --gm-reply. */
export function takesGmReply(root: unknown, path: readonly string[]): boolean {
  let node = root as CommandNode;
  for (const name of path.slice(1)) {
    const next = node.subcommands
      .flatMap((g) => g.commands)
      .find((c) => c.name === name);
    if (next === undefined) return false;
    node = next;
  }
  return node
    .buildHelpDoc(path.slice(1))
    .flags.some((f) => f.name === "gm-reply");
}
