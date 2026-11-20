// bardo learn.
import { decideLearn, type Entity } from "@bardo/core";
import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import type { Success } from "../output.ts";
import { committed, open, opt, run } from "./shared.ts";

export const learn = Command.make(
  "learn",
  {
    who: Argument.String("who").pipe(
      Argument.withDescription("The character or NPC who learns"),
    ),
    fact: Argument.String("fact").pipe(
      Argument.withDescription("What they learn, in one sentence"),
      Argument.optional,
    ),
    from: Flag.String("from").pipe(
      Flag.withDescription("Who told them"),
      Flag.optional,
    ),
    name: Flag.String("name").pipe(
      Flag.withDescription("They learn this entity's real name"),
      Flag.optional,
    ),
    forget: Flag.String("forget").pipe(
      Flag.withDescription("Forget the claim with this id"),
      Flag.optional,
    ),
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const store = yield* open;
        const entities = new Map<string, Entity>();
        for (const id of [input.who, opt(input.from), opt(input.name)]) {
          if (id === null || entities.has(id)) continue;
          const e = yield* store.entity(id);
          if (e) entities.set(id, e);
        }
        const k = entities.has(input.who)
          ? yield* store.knowledge(input.who)
          : { path: "", holder: input.who, text: null, claims: [] };
        const li = {
          who: input.who,
          fact: opt(input.fact),
          from: opt(input.from),
          name: opt(input.name),
          forget: opt(input.forget),
        };
        const r = yield* store.commitProbed((ctx) =>
          decideLearn(li, { entities, knowledge: k }, ctx),
        );
        if ("noop" in r)
          return {
            command: "learn",
            revision: r.seq,
            data: r.output,
            warnings: r.warnings,
            text: "Nothing new: they already know this.",
          } satisfies Success;
        const o = r.plan.output;
        // The holder and fact: this echoes only what the agent typed on this command line, which
        // the player already sees in the command itself, so it is not a leak; no stored hidden
        // material is added (review r3: F2 scope).
        return committed(
          r,
          "forgot" in o
            ? `${o.who} forgot ${o.forgot}.`
            : `${o.who} learned (${o.mode}) [${o.claim}]: ${o.text}`,
        );
      }),
    ),
).pipe(
  Command.withDescription(
    "One character learns (or forgets) one thing, privately",
  ),
);
