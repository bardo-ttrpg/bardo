import {
  conditionBelief,
  decideLearn,
  defaultEngine,
  type Entity,
  heldHistory,
  parseEngine,
  retiredOf,
} from "@bardo/core";
import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { viewLens } from "../lens.ts";
import type { Success } from "../output.ts";
import { questsOf } from "./quest.ts";
import {
  adviceOnly,
  clockNow,
  committed,
  gmMark,
  gmReplyFlag,
  open,
  opt,
  partyReply,
  run,
  unseenText,
  waitsForSetup,
} from "./shared.ts";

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
    secret: Flag.String("secret").pipe(
      Flag.withDescription(
        "They learn the current value of this secret, as <entity>:<key>",
      ),
      Flag.optional,
    ),
    quest: Flag.String("quest").pipe(
      Flag.withDescription(
        "They learn of this quest (a secret quest shows in their views from now on)",
      ),
      Flag.optional,
    ),
    condition: Flag.String("condition").pipe(
      Flag.withDescription(
        "They learn whether this holder has this condition now, as <holder>:<condition>",
      ),
      Flag.optional,
    ),
    believes: Flag.String("believes").pipe(
      Flag.withDescription(
        "They come to believe this fact holds this value, true or not, as <entity>:<key>=<value>",
      ),
      Flag.optional,
    ),
    forget: Flag.String("forget").pipe(
      Flag.withDescription("Forget the claim with this id"),
      Flag.optional,
    ),
    gmReply: gmReplyFlag,
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const store = yield* open;
        yield* waitsForSetup(store, "learn");
        const entities = new Map<string, Entity>();
        const owner = opt(input.secret)?.split(":")[0] ?? null;
        const holder = opt(input.condition)?.split(":")[0] ?? null;
        const believed = opt(input.believes)?.split(":")[0] ?? null;
        for (const id of [
          input.who,
          opt(input.from),
          opt(input.name),
          owner === "" ? null : owner,
          holder === "" ? null : holder,
          believed === "" ? null : believed,
        ]) {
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
          secret: opt(input.secret),
          quest: opt(input.quest),
          condition: opt(input.condition),
          believes: opt(input.believes),
        };
        const held =
          li.condition === null
            ? null
            : heldHistory((yield* store.logs).events.lines);
        const quests = li.quest === null ? [] : yield* questsOf(store);
        const clocks =
          li.secret === null
            ? []
            : ((parseEngine(yield* store.state) ?? defaultEngine).clocks ?? []);
        const view =
          li.secret === null
            ? undefined
            : {
                config: yield* store.config,
                entities: (yield* store.entities).map,
                retired: retiredOf((yield* store.logs).events.lines),
              };
        const r = yield* store.commitProbed((ctx) =>
          decideLearn(
            li,
            {
              entities,
              knowledge: k,
              quests,
              clocks,
              ...(view ? { view } : {}),
              ...(held
                ? {
                    believes: (h: string, c: string) =>
                      conditionBelief(
                        held,
                        h,
                        c,
                        [input.who],
                        entities.get(h)?.header.conditions.includes(c) ?? false,
                      ).held,
                  }
                : {}),
            },
            ctx,
          ),
        );
        // the reply is the party's sight of what was learned (docs/perception.md, "Replies"): an
        // NPC's learning, and that they knew it already, show it nothing but the clock; --gm-reply in full
        const { party } = yield* store.config;
        const { lens } = yield* viewLens(
          store,
          input.gmReply ? { kind: "gm" } : { kind: "party" },
          "fail-closed",
        );
        const seen =
          "noop" in r
            ? party.includes(input.who) || input.gmReply
              ? null
              : {
                  seen: false as const,
                  line: null,
                  clock: yield* clockNow(store),
                }
            : (yield* partyReply(store, lens, r.seq, "learn")).unseen;
        if (seen !== null)
          return {
            command: "learn",
            revision: r.seq,
            data: seen,
            warnings: adviceOnly("noop" in r ? r.warnings : r.plan.warnings),
            text: unseenText(seen),
          } satisfies Success;
        const mark = (t: string) => gmMark(input.gmReply ? "gm" : "party", t);
        if ("noop" in r)
          return {
            command: "learn",
            revision: r.seq,
            data: r.output,
            warnings: r.warnings,
            text: mark("Nothing new: they already know this."),
          } satisfies Success;
        const o = r.plan.output;
        return committed(
          r,
          mark(
            "forgot" in o
              ? `${o.who} forgot ${o.forgot}.`
              : `${o.who} learned (${o.mode}) [${o.claim}]: ${o.text}`,
          ),
        );
      }),
    ),
).pipe(
  Command.withDescription(
    "One character learns (or forgets) one thing, privately",
  ),
);
