// Entry point of the `bardo` command. Commands stay thin: parse, call @bardo/core, print.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";
import { Command } from "effect/cli";
import pkg from "../package.json" with { type: "json" };

export const bardo = Command.make("bardo").pipe(
  Command.withDescription(
    "Bardo: rules, fair dice, memory and secrets for an AI Game Master, kept in plain files.",
  ),
);

Command.run(bardo, { version: pkg.version }).pipe(
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
);
