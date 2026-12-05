import { ERROR_CODES, EXIT_CODES } from "@bardo/core";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Cause, Effect, Exit } from "effect";
import {
  CliConfig,
  CliError,
  CliOutput,
  Command,
  GlobalFlag,
} from "effect/cli";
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
    const hint =
      `Run bardo ${event.commandPath.slice(1).join(" ")} --help.`.replace(
        "  ",
        " ",
      );
    // the error alone, as every other refusal: the whole help on a typo buries it
    return Effect.sync(() => {
      if (wantsJson)
        process.stdout.write(
          `${JSON.stringify({ ok: false, error: { code: "USAGE", message, hint } })}\n`,
        );
      else process.stderr.write(`error USAGE: ${message}\nhint: ${hint}\n`);
    });
  },
});

// --wizard prompts on a terminal agents do not have, and --log-level sets nothing Bardo logs
const builtIns = CliConfig.layer({
  builtIns: [GlobalFlag.Help, GlobalFlag.Version, GlobalFlag.Completions],
});

const program = Command.runWith(command, { version: pkg.version })(argv).pipe(
  Effect.provide(presenter),
  Effect.provide(builtIns),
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
