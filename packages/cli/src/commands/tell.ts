import {
  type DistrustOutput,
  decideDistrust,
  decideTell,
  defaultEngine,
  type EventLine,
  type Lens,
  parseEngine,
  standingAt,
  type TellOutput,
  undoneSeqs,
} from "@bardo/core";
import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { viewLens } from "../lens.ts";
import { erased, type Success } from "../output.ts";
import type { Store } from "../store.ts";
import { inFlag, tonguesFor } from "./lang.ts";
import { questsOf } from "./quest.ts";
import {
  calendarOf,
  clockNow,
  gmMark,
  gmReplyFlag,
  many,
  open,
  opt,
  partyReply,
  run,
  splitList,
  type UnseenReply,
  unseenText,
  waitsForSetup,
} from "./shared.ts";

/**
 * The unseen reply of a telling or doubting the party's view does not see (partyReply): a no-op
 * (no event) when `unseenNoop` says the party would not have seen it.
 */
const unseenOf = (
  store: Store,
  lens: Lens,
  r: { readonly seq: number } & (
    | { readonly noop: true }
    | { readonly plan: { readonly command: string } }
  ),
  unseenNoop: boolean,
) =>
  Effect.gen(function* () {
    if (lens.kind === "gm") return null;
    if ("noop" in r)
      return unseenNoop
        ? ({
            seen: false,
            line: null,
            clock: yield* clockNow(store),
          } satisfies UnseenReply)
        : null;
    return (yield* partyReply(store, lens, r.seq, r.plan.command)).unseen;
  });

const tellText = (
  o: TellOutput,
  name: (id: string) => string,
  noop: boolean,
) => {
  const who = `${name(o.toldBy)} to ${name(o.toldTo)}`;
  const heard = o.overheardBy.length
    ? ` Overheard by: ${o.overheardBy.map(name).join(", ")}.`
    : "";
  if (o.partyFollowed === false)
    return `${name(o.toldBy)} spoke to ${name(o.toldTo)} in ${o.languageName ?? o.inLanguage}: no party member follows it, so no player view shows what was said.`;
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
    in: inFlag,
    gmReply: gmReplyFlag,
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const store = yield* open;
        yield* waitsForSetup(store, "tell");
        const language = opt(input.in);
        const tongues = yield* tonguesFor(store, language);
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const { calendar } = yield* calendarOf(store);
        const quests = (yield* questsOf(store)).map((q) => ({
          id: q.id,
          title: q.title,
        }));
        const clocks =
          (parseEngine(yield* store.state) ?? defaultEngine).clocks ?? [];
        const r = yield* store.commitWitnessed(({ ctx, knowledge }) =>
          decideTell(
            {
              teller: input.teller,
              listener: input.listener,
              about: input.about,
              topics: splitList(input.topic).map((t) => t.toLowerCase()),
              reason: opt(input.reason),
              in: language,
            },
            {
              config,
              entities: standingAt(map, calendar, ctx.minute),
              knowledge,
              quests,
              clocks,
              ...(tongues ? { tongues } : {}),
            },
            ctx,
          ),
        );
        const { lens } = yield* viewLens(
          store,
          input.gmReply ? { kind: "gm" } : { kind: "party" },
          "fail-closed",
        );
        const name = (id: string) => lens.display(id).name;
        const noop = "noop" in r;
        const o = noop ? r.output : r.plan.output;
        const warnings = noop ? [...r.warnings] : [...r.plan.warnings];
        // a telling no party member heard shows the party nothing but the clock, not even that
        // it told nothing new (docs/perception.md, "Replies"); --gm-reply in full
        const unseen = yield* unseenOf(store, lens, r, !o.partyHeard);
        if (unseen !== null)
          return {
            command: "tell",
            revision: r.seq,
            warnings: [],
            ...erased(unseen, (d) => unseenText(d)),
          } satisfies Success;
        return {
          command: "tell",
          revision: r.seq,
          warnings,
          ...erased(o, (d) =>
            gmMark(input.gmReply ? "gm" : "party", tellText(d, name, noop)),
          ),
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
    gmReply: gmReplyFlag,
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
        const warnings = noop ? [...r.warnings] : [...r.plan.warnings];
        const { party } = yield* store.config;
        const { lens } = yield* viewLens(
          store,
          input.gmReply ? { kind: "gm" } : { kind: "party" },
          "fail-closed",
        );
        // an NPC's doubts are its own: the party's view sees only a party character's
        const unseen = yield* unseenOf(
          store,
          lens,
          r,
          !party.includes(input.holder),
        );
        if (unseen !== null)
          return {
            command: "distrust",
            revision: r.seq,
            warnings: [],
            ...erased(unseen, (d) => unseenText(d)),
          } satisfies Success;
        return {
          command: "distrust",
          revision: r.seq,
          warnings,
          ...erased(o, (d) =>
            gmMark(input.gmReply ? "gm" : "party", distrustText(d, noop)),
          ),
        } satisfies Success;
      }),
    ),
).pipe(
  Command.withDescription(
    "A character or NPC doubts a claim, or everything one teller told them",
  ),
);
