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

export const usageMessage = (
  errors: readonly CliError.NonShowHelpErrors[],
): string => stripControl(errors.map(describe).join(" "));
