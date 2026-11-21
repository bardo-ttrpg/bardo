import { isRefusal, MAX_NAMES, suggestNames } from "@bardo/core";
import { Effect } from "effect";
import { Command, Flag } from "effect/cli";
import { bardoError } from "../errors.ts";
import { cryptoRng, gmFlag, guarded, opt, type Shown } from "./shared.ts";
import { loadWorld } from "./worldLines.ts";

const text = (flag: string, description: string) =>
  Flag.String(flag).pipe(Flag.withDescription(description), Flag.optional);

export const name = Command.make(
  "name",
  {
    gm: gmFlag,
    people: text("people", "The people the name comes from (its sound)"),
    at: text("at", "A place: its people, unless --people says, and its name"),
    status: text("status", "Their standing, which picks the name form"),
    family: text("family", "A family name they share"),
    parent: text("parent", "A parent they are named after"),
    count: Flag.Int("count").pipe(
      Flag.withDescription(`How many names, 1 to ${MAX_NAMES} (default 5)`),
      Flag.withDefault(5),
    ),
  },
  (input) =>
    guarded(input.gm, (view) =>
      Effect.gen(function* () {
        if (!input.gm)
          return yield* bardoError(
            "USAGE",
            "bardo name suggests hidden names: run it with --gm, and never show its output to the player.",
          );
        if (input.count < 1 || input.count > MAX_NAMES)
          return yield* bardoError("USAGE", `--count takes 1 to ${MAX_NAMES}.`);
        const { store } = yield* view;
        const { map } = yield* store.entities;
        const w = yield* loadWorld(store, store.readRaw, { history: false });
        const at = opt(input.at);
        const place = at === null ? undefined : map.get(at);
        if (at !== null && place?.header.kind !== "place")
          return yield* bardoError(
            "UNKNOWN_ENTITY",
            `No place has the id “${at}”.`,
          );
        const placePeople = place?.header.facts.people;
        const used = new Set(
          [...map.values()].flatMap((e) => [
            e.header.name,
            ...(e.header.aliases ?? []),
          ]),
        );
        const r = suggestNames(
          w.world.pack,
          {
            people:
              opt(input.people) ??
              (typeof placePeople === "string" ? placePeople : null),
            status: opt(input.status),
            family: opt(input.family),
            parent: opt(input.parent),
            place: place?.header.name ?? null,
            count: input.count,
          },
          used,
          cryptoRng,
        );
        if (isRefusal(r)) return yield* bardoError(r.code, r.message);
        const data = {
          view: "gm",
          people: r.people,
          status: r.status,
          names: r.names,
        };
        return {
          command: "name",
          revision: (yield* store.state).revision,
          data,
          warnings: [
            ...w.warnings,
            ...r.warnings,
            ...(r.names.length
              ? []
              : [
                  {
                    code: "NO_NAMES",
                    message:
                      "No name fits: every one these forms can make is taken, or each needs --at.",
                  },
                ]),
          ],
          text: (d) =>
            `Names (${d.people}, ${d.status}): ${d.names.join(" · ") || "none"}.`,
        } satisfies Shown<typeof data>;
      }),
    ),
).pipe(
  Command.withDescription(
    "GM only: suggest names from the world pack's peoples, by place, status and family",
  ),
);
