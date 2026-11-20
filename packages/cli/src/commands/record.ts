// bardo record.
import { decideRecord, recordView } from "@bardo/core";
import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { viewLens } from "../lens.ts";
import {
  calendarOf,
  committed,
  many,
  open,
  opt,
  run,
  splitList,
} from "./shared.ts";

export const record = Command.make(
  "record",
  {
    text: Argument.String("text").pipe(
      Argument.withDescription("What happened, in one sentence"),
    ),
    who: many(
      "who",
      "Exactly who witnessed it (comma-separated or repeated); overrides the place",
    ),
    gm: Flag.Boolean("gm").pipe(
      Flag.withDescription("GM-only: nobody witnesses it unless --who says so"),
      Flag.withDefault(false),
    ),
    at: Flag.String("at").pipe(
      Flag.withDescription("Where it happened (default: the party's place)"),
      Flag.optional,
    ),
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const store = yield* open;
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const who = input.who.length ? splitList(input.who) : null;
        const at = opt(input.at);
        const { calendar } = yield* calendarOf(store);
        const r = yield* store.commitWitnessed(({ ctx, session, knowledge }) =>
          decideRecord(
            { text: input.text, who, gm: input.gm, at },
            { config, entities: map, knowledge, session, calendar },
            ctx,
          ),
        );
        // The player may read this: the place and witnesses are named as the party knows
        // them (recordView).
        const { lens } = yield* viewLens(
          store,
          { kind: "party" },
          "fail-closed",
        );
        const data = recordView(r.plan.output, lens);
        return {
          ...committed(
            r,
            `Recorded ${data.event}${data.gm ? " (GM only)" : ""}${data.place ? ` at ${data.place.name}` : ""}. Witnesses: ${data.witnesses.map((w) => w.name).join(", ") || "none"}.`,
          ),
          data,
        };
      }),
    ),
).pipe(
  Command.withDescription("Record what happened; everyone present learns it"),
);
