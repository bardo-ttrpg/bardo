import {
  type DistrustOutput,
  decideDistrust,
  decideTell,
  type EventLine,
  standingAt,
  type TellOutput,
  undoneSeqs,
} from "@bardo/core";
import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { viewLens } from "../lens.ts";
import { erased, type Success } from "../output.ts";
import { questsOf } from "./quest.ts";
import {
  calendarOf,
  many,
  open,
  opt,
  run,
  splitList,
  waitsForSetup,
} from "./shared.ts";

const tellText = (
  o: TellOutput,
  name: (id: string) => string,
  noop: boolean,
) => {
  const who = `${name(o.toldBy)} to ${name(o.toldTo)}`;
  const heard = o.overheardBy.length
    ? ` Overheard by: ${o.overheardBy.map(name).join(", ")}.`
    : "";
  if (!o.partyHeard)
    return noop
      ? `${name(o.toldBy)} tells ${name(o.toldTo)} nothing new.`
      : `${who}: told. No party member heard it, so no player view shows it (bardo scene --gm --as ${o.toldTo} does).`;
  const said = (o.toldText ?? []).join(" ");
  return noop
    ? `${name(o.toldBy)} has nothing new to tell${said ? `: ${said}` : "."}`
    : `${name(o.toldBy)} told ${name(o.toldTo)}: ${said}${heard}`;
};

export const tell = Command.make(
  "tell",
  {
    teller: Argument.String("teller").pipe(
      Argument.withDescription("Who tells: a character or NPC"),
    ),
    listener: Argument.String("listener").pipe(
      Argument.withDescription("Who they tell, beside them"),
    ),
    about: Flag.String("about").pipe(
      Flag.withDescription("What about: an entity or a quest id"),
    ),
    topic: many("topic", "Only this fact of it, by key (repeatable)"),
    reason: Flag.String("reason").pipe(
      Flag.withDescription("Why they tell it"),
      Flag.optional,
    ),
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const store = yield* open;
        yield* waitsForSetup(store, "tell");
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const { calendar } = yield* calendarOf(store);
        const quests = (yield* questsOf(store)).map((q) => ({
          id: q.id,
          title: q.title,
        }));
        const r = yield* store.commitWitnessed(({ ctx, knowledge }) =>
          decideTell(
            {
              teller: input.teller,
              listener: input.listener,
              about: input.about,
              topics: splitList(input.topic).map((t) => t.toLowerCase()),
              reason: opt(input.reason),
            },
            {
              config,
              entities: standingAt(map, calendar, ctx.minute),
              knowledge,
              quests,
            },
            ctx,
          ),
        );
        const { lens } = yield* viewLens(
          store,
          { kind: "party" },
          "fail-closed",
        );
        const name = (id: string) => lens.display(id).name;
        const noop = "noop" in r;
        const o = noop ? r.output : r.plan.output;
        return {
          command: "tell",
          revision: r.seq,
          warnings: noop ? [...r.warnings] : [...r.plan.warnings],
          ...erased(o, (d) => tellText(d, name, noop)),
        } satisfies Success;
      }),
    ),
).pipe(
  Command.withDescription(
    "A character or NPC tells another beside them what they believe about something, true or not; everyone there hears it",
  ),
);

/** The claims each teller gave each holder, by the log: tell's and learn --from's. */
const givenBy = (events: readonly EventLine[], holder: string) => {
  const undone = undoneSeqs(events);
  return (teller: string): ReadonlySet<string> => {
    const out = new Set<string>();
    for (const e of events) {
      if (e.undoes !== null || undone.has(e.seq)) continue;
      const d = e.data;
      if (e.command === "learn" && d.from === teller && d.who === holder)
        if (typeof d.claim === "string") out.add(d.claim);
      if (e.command === "tell" && d.teller === teller && Array.isArray(d.told))
        for (const c of d.told) if (typeof c === "string") out.add(c);
    }
    return out;
  };
};

const distrustText = (o: DistrustOutput, noop: boolean) =>
  noop
    ? `Nothing changed: ${o.holder} doubts that already, or holds nothing from ${o.doubtedTeller ?? "it"}.`
    : `${o.holder} now doubts ${o.doubtedTeller ? `what ${o.doubtedTeller} told them` : "that claim"} (${o.doubtedClaims.length} claim${o.doubtedClaims.length === 1 ? "" : "s"}): their views show it as doubted.`;

export const distrust = Command.make(
  "distrust",
  {
    holder: Argument.String("holder").pipe(
      Argument.withDescription("Who doubts: a character or NPC"),
    ),
    target: Argument.String("claim-or-teller").pipe(
      Argument.withDescription(
        "A claim id they hold, or a teller: everything that one told them",
      ),
    ),
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const store = yield* open;
        yield* waitsForSetup(store, "distrust");
        const { map } = yield* store.entities;
        const knowledge = map.has(input.holder)
          ? yield* store.knowledge(input.holder)
          : { path: "", holder: input.holder, text: null, claims: [] };
        const { events } = yield* store.logs;
        const r = yield* store.commitProbed((ctx) =>
          decideDistrust(
            { holder: input.holder, target: input.target },
            {
              entities: map,
              knowledge,
              fromTeller: givenBy(events.lines, input.holder),
            },
            ctx,
          ),
        );
        const noop = "noop" in r;
        const o = noop ? r.output : r.plan.output;
        return {
          command: "distrust",
          revision: r.seq,
          warnings: noop ? [...r.warnings] : [...r.plan.warnings],
          ...erased(o, (d) => distrustText(d, noop)),
        } satisfies Success;
      }),
    ),
).pipe(
  Command.withDescription(
    "A character or NPC doubts a claim, or everything one teller told them",
  ),
);
