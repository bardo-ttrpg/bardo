import {
  type Claim,
  type ClueView,
  clueList,
  decideClueAdd,
  decideClueFound,
  decideThreadAdd,
  decideThreadStatus,
  type StoryChangeOutput,
  type StoryWorld,
  type ThreadView,
  threadList,
  threadView,
  type Warning,
} from "@bardo/core";
import { Effect, type Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { type BardoError, bardoError } from "../errors.ts";
import { lensOf, lensSource } from "../lens.ts";
import { erased, type Success } from "../output.ts";
import type { Store } from "../store.ts";
import { clocksSeen, clockText } from "./clock.ts";
import { questsOf } from "./quest.ts";
import {
  asFlag,
  gmFlag,
  gmMark,
  many,
  open,
  opt,
  run,
  splitList,
  viewSpec,
  waitsForSetup,
} from "./shared.ts";
import { cluesOf, threadsOf } from "./storyFiles.ts";

/** The threads, clues and quests through the view's lens. */
export const storyInView = (
  store: Store,
  input: { as: Option.Option<string>; gm: boolean },
) =>
  Effect.gen(function* () {
    const spec = yield* viewSpec(input);
    const read = yield* lensSource(store, spec);
    const { lens, claims } = yield* lensOf(read);
    const st = yield* store.state;
    const world: StoryWorld = {
      threads: yield* threadsOf(store),
      clues: yield* cluesOf(store),
      quests: yield* questsOf(store),
      claims: claims as readonly Claim[],
    };
    return { lens, revision: st.revision, world };
  });

const sentence = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);

const changeText = (o: StoryChangeOutput) => {
  if (o.clueId !== undefined) {
    if (o.action === "add")
      return o.gmOnly
        ? `GM-only clue ${o.clueId} added: the party may find it, never what it points to. bardo clue --gm shows it; never show it to the player.`
        : `Clue ${o.clueId} added: ${sentence(o.storyText ?? "")} No player view shows it until a character finds it (bardo clue found ${o.clueId} --by <id>).`;
    return o.partyFound
      ? `${o.clueFinder} found clue ${o.clueId}: ${sentence(o.storyText ?? "")}`
      : `${o.clueFinder} found clue ${o.clueId}. No party member found it, so no player view shows it (bardo clue --gm does).`;
  }
  const what =
    o.action === "add" ? "added" : o.action === "close" ? "closed" : "reopened";
  return o.gmOnly
    ? `GM-only thread ${o.threadId} ${what}. bardo thread show ${o.threadId} --gm shows it; never show it to the player.`
    : `Thread ${o.threadId} ${what}: ${sentence(o.storyText ?? "")}`;
};

interface Changed {
  readonly output: StoryChangeOutput;
  readonly seq: number;
  readonly warnings: readonly Warning[];
}

const changing = (
  command: string,
  body: (store: Store) => Effect.Effect<Changed, BardoError>,
) =>
  run(
    Effect.gen(function* () {
      const store = yield* open;
      const r = yield* body(store);
      return {
        command,
        revision: r.seq,
        warnings: [...r.warnings],
        ...erased(r.output, changeText),
      } satisfies Success;
    }),
  );

/** A committed plan as `changing` shows it. */
const changed = (r: {
  readonly seq: number;
  readonly plan: {
    readonly output: StoryChangeOutput;
    readonly warnings: readonly Warning[];
  };
}): Changed => ({
  output: r.plan.output,
  seq: r.seq,
  warnings: r.plan.warnings,
});

const textArg = (description: string) =>
  Argument.String("text").pipe(Argument.withDescription(description));
const idArg = (name: string, description: string) =>
  Argument.String(name).pipe(Argument.withDescription(description));
const gmOnlyFlag = (description: string) =>
  Flag.Boolean("gm").pipe(
    Flag.withDescription(description),
    Flag.withDefault(false),
  );

const threadAdd = Command.make(
  "add",
  {
    text: textArg("The open question, promise or foreshadowing, in one line"),
    about: many("about", "An entity it is about (repeatable)"),
    quest: Flag.String("quest").pipe(
      Flag.withDescription("The quest it belongs to"),
      Flag.optional,
    ),
    gm: gmOnlyFlag("Foreshadowing only the GM knows: no player view shows it"),
  },
  (input) =>
    changing("thread", (store) =>
      Effect.gen(function* () {
        const threads = yield* threadsOf(store);
        const quests = yield* questsOf(store);
        const { map } = yield* store.entities;
        return changed(
          yield* store.commit((ctx) =>
            decideThreadAdd(
              {
                text: input.text.trim(),
                about: splitList(input.about),
                quest: opt(input.quest),
                gm: input.gm,
              },
              { threads, quests, entities: map },
              ctx,
            ),
          ),
        );
      }),
    ),
).pipe(
  Command.withDescription(
    "Add a thread: an open question, a promise or foreshadowing that is not a quest (--gm: the GM's alone)",
  ),
);

const threadClose = Command.make(
  "close",
  {
    id: idArg("id", "The thread's id (th<n>)"),
    outcome: Flag.String("outcome").pipe(
      Flag.withDescription("What came of it, in one line"),
      Flag.optional,
    ),
  },
  (input) =>
    changing("thread", (store) =>
      Effect.gen(function* () {
        yield* waitsForSetup(store, "thread", { action: "close" });
        const threads = yield* threadsOf(store);
        return changed(
          yield* store.commit((ctx) =>
            decideThreadStatus(
              {
                id: input.id,
                close: true,
                outcome: opt(input.outcome)?.trim() ?? null,
              },
              threads,
              ctx,
            ),
          ),
        );
      }),
    ),
).pipe(
  Command.withDescription('Close a thread with what came of it: --outcome "…"'),
);

const threadReopen = Command.make(
  "reopen",
  { id: idArg("id", "The thread's id (th<n>)") },
  (input) =>
    changing("thread", (store) =>
      Effect.gen(function* () {
        yield* waitsForSetup(store, "thread", { action: "reopen" });
        const threads = yield* threadsOf(store);
        return changed(
          yield* store.commit((ctx) =>
            decideThreadStatus(
              { id: input.id, close: false, outcome: null },
              threads,
              ctx,
            ),
          ),
        );
      }),
    ),
).pipe(Command.withDescription("Open a closed thread again"));

const threadText = (v: ThreadView) => {
  const out = [
    `${v.threadId} [${v.threadStatus}${v.gmOnly ? ", GM only" : ""}] ${v.threadText}`,
  ];
  if (v.threadAbout.length)
    out.push(`  About: ${v.threadAbout.map((a) => a.name).join(", ")}`);
  if (v.threadQuest)
    out.push(`  Quest: ${v.threadQuest.name} (${v.threadQuest.questId})`);
  for (const c of v.threadClues) out.push(`  Clue: ${c}`);
  if (v.threadOutcome) out.push(`  Outcome: ${v.threadOutcome}`);
  return out.join("\n");
};

const allFlag = Flag.Boolean("all").pipe(
  Flag.withDescription("Closed threads too"),
  Flag.withDefault(false),
);

const threadListBody = (input: {
  as: Option.Option<string>;
  gm: boolean;
  all: boolean;
}) =>
  run(
    Effect.gen(function* () {
      const store = yield* open;
      const { lens, revision, world } = yield* storyInView(store, input);
      const data = {
        view: lens.view,
        threadList: threadList(lens, world, { all: input.all }),
      };
      return {
        command: "thread",
        revision,
        warnings: [],
        ...erased(data, (d) =>
          gmMark(
            d.view,
            d.threadList.length
              ? d.threadList.map(threadText).join("\n")
              : input.all
                ? "No threads yet."
                : "No open threads.",
          ),
        ),
      } satisfies Success;
    }),
    { gm: input.gm },
  );

const threadListCommand = Command.make(
  "list",
  { as: asFlag, gm: gmFlag, all: allFlag },
  threadListBody,
).pipe(
  Command.withDescription(
    "The open threads the party knows; --gm for the GM's too, --all for closed ones",
  ),
);

const threadShow = Command.make(
  "show",
  { id: idArg("id", "The thread's id (th<n>)"), as: asFlag, gm: gmFlag },
  (input) =>
    run(
      Effect.gen(function* () {
        const store = yield* open;
        const { lens, revision, world } = yield* storyInView(store, input);
        const t = world.threads.find((x) => x.id === input.id);
        const v = t ? threadView(t, lens, world) : null;
        if (v === null)
          return yield* bardoError(
            "UNKNOWN_THREAD",
            `No thread has the id “${input.id}”.`,
            "bardo thread lists the open threads.",
          );
        // the clocks attached to it, in the views that see both
        const threadClocks = (yield* clocksSeen(
          store,
          yield* viewSpec(input),
        )).clocks.filter((c) => c.clockThread === input.id);
        return {
          command: "thread",
          revision,
          warnings: [],
          ...erased(threadClocks.length ? { ...v, threadClocks } : v, (d) =>
            gmMark(
              lens.view,
              [
                threadText(d),
                ...threadClocks.map((c) => `Clock ${clockText(c)}`),
              ].join("\n"),
            ),
          ),
        } satisfies Success;
      }),
      { gm: input.gm },
    ),
).pipe(Command.withDescription("One thread, its clues and its outcome"));

export const thread = Command.make(
  "thread",
  { as: asFlag, gm: gmFlag, all: allFlag },
  threadListBody,
).pipe(
  Command.withDescription(
    "Threads: open questions, promises and foreshadowing; add, close, reopen, list, show",
  ),
  Command.withSubcommands([
    threadAdd,
    threadClose,
    threadReopen,
    threadListCommand,
    threadShow,
  ]),
);

const clueAdd = Command.make(
  "add",
  {
    text: textArg("What the party may find, in one line"),
    pointsTo: Flag.String("points-to").pipe(
      Flag.withDescription(
        "What it is evidence of: a thread (th<n>), a quest (q<n>), an entity, or a fact (<entity>#<key>)",
      ),
      Flag.optional,
    ),
    at: Flag.String("at").pipe(
      Flag.withDescription("Where it can be found: a place, a thing or an NPC"),
      Flag.optional,
    ),
    gm: gmOnlyFlag(
      "Its link is the GM's alone: the party may find it, never what it points to",
    ),
  },
  (input) =>
    changing("clue", (store) =>
      Effect.gen(function* () {
        const clues = yield* cluesOf(store);
        const threads = yield* threadsOf(store);
        const quests = yield* questsOf(store);
        const { map } = yield* store.entities;
        return changed(
          yield* store.commit((ctx) =>
            decideClueAdd(
              {
                text: input.text.trim(),
                points: opt(input.pointsTo),
                at: opt(input.at),
                gm: input.gm,
              },
              { clues, threads, quests, entities: map },
              ctx,
            ),
          ),
        );
      }),
    ),
).pipe(
  Command.withDescription(
    "Add a clue the party may find, and what it points to (--gm: the link is the GM's alone)",
  ),
);

const clueFound = Command.make(
  "found",
  {
    id: idArg("clue", "The clue's id (cl<n>)"),
    by: Flag.String("by").pipe(
      Flag.withDescription("The character (or NPC) who finds it"),
    ),
    reason: Flag.String("reason").pipe(
      Flag.withDescription("How they found it"),
      Flag.optional,
    ),
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const store = yield* open;
        yield* waitsForSetup(store, "clue", { action: "found" });
        const clues = yield* cluesOf(store);
        const threads = yield* threadsOf(store);
        const { map } = yield* store.entities;
        const config = yield* store.config;
        const knowledge = map.has(input.by)
          ? yield* store.knowledge(input.by)
          : { path: "", holder: input.by, text: null, claims: [] };
        const r = yield* store.commitProbed((ctx) =>
          decideClueFound(
            { id: input.id, by: input.by, reason: opt(input.reason) },
            { clues, threads, entities: map, knowledge, party: config.party },
            ctx,
          ),
        );
        const o = "noop" in r ? r.output : r.plan.output;
        return {
          command: "clue",
          revision: r.seq,
          warnings: "noop" in r ? [...r.warnings] : [...r.plan.warnings],
          ...erased(o, (d) =>
            "noop" in r
              ? `Nothing new: ${d.clueFinder} found clue ${d.clueId} already.`
              : changeText(d),
          ),
        } satisfies Success;
      }),
    ),
).pipe(
  Command.withDescription(
    "A character finds a clue: they learn it, and the party's views show it",
  ),
);

const clueText = (v: ClueView, gm: boolean) => {
  const head = `${v.clueId}${v.gmOnly && gm ? " [GM only]" : ""}: ${v.clueText}`;
  const parts = [
    v.pointsTo
      ? `points to ${v.pointsTo.kind} ${v.pointsTo.name}${v.pointsTo.id && v.pointsTo.id !== v.pointsTo.name ? ` [${v.pointsTo.id}]` : ""}`
      : gm
        ? "points to nothing yet"
        : null,
    v.clueAt ? `lies at ${v.clueAt.name}` : null,
    v.foundBy.length
      ? `found by ${v.foundBy.map((f) => f.name).join(", ")}`
      : gm
        ? "not found"
        : null,
  ].filter((p): p is string => p !== null);
  return `${head}${parts.length ? `\n  ${parts.join("; ")}` : ""}`;
};

const clueListBody = (input: { as: Option.Option<string>; gm: boolean }) =>
  run(
    Effect.gen(function* () {
      const store = yield* open;
      const { lens, revision, world } = yield* storyInView(store, input);
      const data = { view: lens.view, clueList: clueList(lens, world) };
      const gm = lens.kind === "gm";
      return {
        command: "clue",
        revision,
        warnings: [],
        ...erased(data, (d) =>
          gmMark(
            d.view,
            d.clueList.length
              ? d.clueList.map((c) => clueText(c, gm)).join("\n")
              : gm
                ? "No clues yet."
                : "No clues found yet.",
          ),
        ),
      } satisfies Success;
    }),
    { gm: input.gm },
  );

export const clue = Command.make(
  "clue",
  { as: asFlag, gm: gmFlag },
  clueListBody,
).pipe(
  Command.withDescription(
    "Clues: what the party found and what it points to (--gm: every clue and its link); add, found",
  ),
  Command.withSubcommands([
    clueAdd,
    clueFound,
    Command.make("list", { as: asFlag, gm: gmFlag }, clueListBody).pipe(
      Command.withDescription("The clues the party found; --gm for every clue"),
    ),
  ]),
);
