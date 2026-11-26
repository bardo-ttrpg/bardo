import { ERROR_CODES, EXIT_CODES } from "@bardo/core";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Cause, Effect, Exit } from "effect";
import { CliError, CliOutput, Command } from "effect/cli";
import pkg from "../package.json" with { type: "json" };
import { jsonMode } from "./argv.ts";
import { command } from "./commands.ts";
import { takesGmReply, usageMessage } from "./usage.ts";

const argv = process.argv.slice(2);
const wantsJson = jsonMode(argv);

/**
 * A command-line error is printed here, before any campaign is read and outside the output
 * boundary, so it says what was wrong without the text that was typed (see usage.ts).
 */
const presenter = CliOutput.layerPresenter({
  present: (event) => {
    if (event._tag !== "InvalidInvocation")
      return CliOutput.defaultPresenter.present(event);
    const message = usageMessage(
      event.errors,
      takesGmReply(command, event.commandPath),
    );
    if (!wantsJson)
      return CliOutput.defaultPresenter.present({
        ...event,
        errors: [new CliError.ValidationError({ message })],
      });
    return Effect.sync(() => {
      process.stdout.write(
        `${JSON.stringify({
          ok: false,
          error: {
            code: "USAGE",
            message,
            hint: `Run bardo ${event.commandPath.slice(1).join(" ")} --help.`.replace(
              "  ",
              " ",
            ),
          },
        })}\n`,
      );
    });
  },
});

const program = Command.runWith(command, { version: pkg.version })(argv).pipe(
  Effect.provide(presenter),
  Effect.provide(NodeServices.layer),
);

Effect.runPromiseExit(program).then((exit) => {
  if (Exit.isSuccess(exit)) return;
  const error = Cause.squash(exit.cause);
  if (CliError.isCliError(error)) {
    process.exitCode =
      error._tag === "ShowHelp" && error.errors.length === 0
        ? 0
        : EXIT_CODES.usage;
    return;
  }
  process.exitCode = EXIT_CODES.internal;
  const message = "Unexpected error.";
  if (wantsJson)
    process.stdout.write(
      `${JSON.stringify({ ok: false, error: { code: "INTERNAL", message, hint: ERROR_CODES.INTERNAL[1] } })}\n`,
    );
  else process.stderr.write(`error INTERNAL: ${message}\n`);
});
