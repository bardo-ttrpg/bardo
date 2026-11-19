// Entry point of the `bardo` command. Commands stay thin: parse, call @bardo/core, print.

import { ERROR_CODES, EXIT_CODES } from "@bardo/core";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Cause, Effect, Exit } from "effect";
import { CliError, CliOutput, Command } from "effect/cli";
import pkg from "../package.json" with { type: "json" };
import { jsonMode } from "./argv.ts";
import { command } from "./commands.ts";

const argv = process.argv.slice(2);
const wantsJson = jsonMode(argv);

// With --json, a usage error is a JSON envelope too, so an agent can always parse stdout.
const presenter = CliOutput.layerPresenter({
  present: (event) =>
    wantsJson && event._tag === "InvalidInvocation"
      ? Effect.sync(() => {
          process.stdout.write(
            `${JSON.stringify({
              ok: false,
              error: {
                code: "USAGE",
                message: event.errors.map((e) => e.message).join(" "),
                hint: `Run bardo ${event.commandPath.slice(1).join(" ")} --help.`.replace(
                  "  ",
                  " ",
                ),
              },
            })}\n`,
          );
        })
      : CliOutput.defaultPresenter.present(event),
});

const program = Command.runWith(command, { version: pkg.version })(argv).pipe(
  Effect.provide(presenter),
  Effect.provide(NodeServices.layer),
);

Effect.runPromiseExit(program).then((exit) => {
  if (Exit.isSuccess(exit)) return;
  const error = Cause.squash(exit.cause);
  if (CliError.isCliError(error)) {
    // Help and usage errors were already printed.
    process.exitCode =
      error._tag === "ShowHelp" && error.errors.length === 0
        ? 0
        : EXIT_CODES.usage;
    return;
  }
  process.exitCode = EXIT_CODES.internal;
  // Every command prints through the output boundary in run(); this is the last resort for an
  // error that escaped it, so it prints no detail that could hold stored content.
  const message = "Unexpected error.";
  if (wantsJson)
    process.stdout.write(
      `${JSON.stringify({ ok: false, error: { code: "INTERNAL", message, hint: ERROR_CODES.INTERNAL[1] } })}\n`,
    );
  else process.stderr.write(`error INTERNAL: ${message}\n`);
});
