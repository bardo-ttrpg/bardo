import {
  type Claim,
  decideQuestAdd,
  decideQuestClose,
  decideQuestClue,
  decideQuestDeadline,
  decideQuestStep,
  defaultEngine,
  lensViewers,
  openMainQuest,
  parseEngine,
  parseQuests,
  QUESTS_PATH,
  type Quest,
  type QuestChangeOutput,
  type QuestView,
  questList,
  questStatusLabel,
  questView,
  refuse,
  viewClaims,
} from "@bardo/core";
import { Effect, type Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { type BardoError, bardoError, fromRefusal } from "../errors.ts";
import { lensOf, lensSource } from "../lens.ts";
import { erased, type Success } from "../output.ts";
import type { Committed, Store } from "../store.ts";
import { clocksSeen, clockText } from "./clock.ts";
import {
  asFlag,
  calendarOf,
  gmFlag,
  gmMark,
  many,
  open,
  opt,
  run,
  viewSpec,
} from "./shared.ts";
import { cluesOf } from "./storyFiles.ts";

/** The campaign's quests: none when story/quests.md does not exist yet. */
export const questsOf = (store: Store) =>
  Effect.gen(function* () {
    const text = yield* store.read(QUESTS_PATH);
    if (text === null) return [] as readonly Quest[];
    const p = parseQuests(text);
    if (p.ok) return p.quests;
    return yield* fromRefusal(
      refuse(
        "BAD_FILE",
        `${QUESTS_PATH} cannot be read (${p.issues.join(", ")}).`,
        "Fix it by hand, then run bardo check.",
      ),
    );
  });

export const hasOpenMainQuest = (store: Store) =>
  Effect.map(questsOf(store), (qs) => openMainQuest(qs) !== null);

/** The claims the party holds, for tying a clue to one of them. */
const partyClaims = (store: Store) =>
  Effect.gen(function* () {
    const config = yield* store.config;
    const { map } = yield* store.entities;
    const known = new Map<string, readonly Claim[]>();
    for (const id of lensViewers({ kind: "party" }, config, map))
      known.set(id, (yield* store.knowledge(id)).claims);
    // the party's claims as its view holds them (viewClaims): no handout's
    return new Set(
      viewClaims(
        { kind: "party" },
        config,
        map,
        (id) => known.get(id) ?? [],
      ).map((c) => c.id),
    );
  });

const changedText = (o: QuestChangeOutput) => {
  const head =
    o.kind === "secret"
      ? `Secret quest ${o.questId}`
      : `Quest ${o.questId}${o.questTitle ? ` (${o.questTitle})` : ""}`;
  const what =
    o.action === "add"
      ? "added"
      : o.action === "step"
        ? `gained step ${o.stepNo}${o.text ? `: ${o.text}` : ""}`
        : o.action === "done-step"
          ? `step ${o.stepNo} done${o.text ? `: ${o.text}` : ""}`
          : o.action === "clue"
            ? `gained a clue${o.text ? `: ${o.text}` : ""}`
            : o.action === "deadline"
              ? `has deadline ${o.questDeadline}${o.text ? ` in ${o.text}` : ""}`
              : `is ${o.status === undefined ? "" : questStatusLabel(o.status)}${o.text ? `: ${o.text}` : ""}${o.questDeadline ? `${o.text && !/[.!?]$/.test(o.text) ? "." : ""} Its deadline ${o.questDeadline} is cancelled` : ""}`;
  const sentence = `${head} ${what}`;
  const tail =
    o.kind === "secret"
      ? ` GM only: bardo quest show ${o.questId} --gm; never show it to the player.`
      : o.status === "open"
        ? o.nextStep
          ? ` Next: ${o.nextStep}`
          : " It has no next step yet."
        : "";
  return `${sentence}${/[.!?]$/.test(sentence) ? "" : "."}${tail}`;
};

const changing = (
  body: (
    store: Store,
    quests: readonly Quest[],
  ) => Effect.Effect<Committed<QuestChangeOutput>, BardoError>,
) =>
  run(
    Effect.gen(function* () {
      const store = yield* open;
      const quests = yield* questsOf(store);
      const r = yield* body(store, quests);
      return {
        command: "quest",
        revision: r.seq,
        warnings: [...r.plan.warnings],
        ...erased(r.plan.output, changedText),
      } satisfies Success;
    }),
  );

const questArg = Argument.String("id").pipe(
  Argument.withDescription("The quest's id (q<n>)"),
);
const text = (name: string, description: string) =>
  Flag.String(name).pipe(Flag.withDescription(description), Flag.optional);

const questAdd = Command.make(
  "add",
  {
    title: Argument.String("title").pipe(
      Argument.withDescription("The quest's title"),
    ),
    kind: Flag.String("kind").pipe(
      Flag.withDescription("main (one at a time), side, secret or personal"),
    ),
    goal: text("goal", "What the story drives toward, in one sentence"),
    stakes: text("stakes", "What is at stake if it fails"),
    giver: text("giver", "Who gave it (an entity id)"),
    owner: text("owner", "The character a personal quest belongs to"),
    step: many("step", "A step on the way, in order (repeatable)"),
  },
  (input) =>
    changing((store, quests) =>
      Effect.gen(function* () {
        const { map } = yield* store.entities;
        return yield* store.commit((ctx) =>
          decideQuestAdd(
            {
              title: input.title.trim(),
              kind: input.kind,
              goal: opt(input.goal)?.trim() ?? null,
              stakes: opt(input.stakes)?.trim() ?? null,
              giver: opt(input.giver),
              owner: opt(input.owner),
              steps: input.step.map((s) => s.trim()),
            },
            { quests, entities: map },
            ctx,
          ),
        );
      }),
    ),
).pipe(
  Command.withDescription(
    "Add a quest: its kind, goal, stakes, giver and steps",
  ),
);

const questStep = Command.make(
  "step",
  {
    id: questArg,
    text: Argument.String("text").pipe(
      Argument.withDescription("A new step, added last"),
      Argument.optional,
    ),
    done: Flag.Int("done").pipe(
      Flag.withDescription(
        "Mark step <n> done (bardo quest show numbers them)",
      ),
      Flag.optional,
    ),
  },
  (input) =>
    changing((store, quests) =>
      store.commit((ctx) =>
        decideQuestStep(
          {
            id: input.id,
            text: opt(input.text)?.trim() ?? null,
            done: opt(input.done),
          },
          quests,
          ctx,
        ),
      ),
    ),
).pipe(
  Command.withDescription(
    "Add a step to a quest, or mark one done with --done <n>",
  ),
);

const questClue = Command.make(
  "clue",
  {
    id: questArg,
    clue: Argument.String("clue").pipe(
      Argument.withDescription("A claim id the party holds, or a line of text"),
    ),
    gm: Flag.Boolean("gm").pipe(
      Flag.withDescription("A clue only the GM sees"),
      Flag.withDefault(false),
    ),
  },
  (input) =>
    changing((store, quests) =>
      Effect.gen(function* () {
        const held = yield* partyClaims(store);
        return yield* store.commit((ctx) =>
          decideQuestClue(
            { id: input.id, clue: input.clue.trim(), gm: input.gm },
            quests,
            held,
            ctx,
          ),
        );
      }),
    ),
).pipe(
  Command.withDescription(
    "Tie a clue to a quest: a claim the party holds, or a line",
  ),
);

const questDeadline = Command.make(
  "deadline",
  {
    id: questArg,
    text: Argument.String("text").pipe(
      Argument.withDescription(
        "What happens when time runs out, in one sentence",
      ),
    ),
    in: Flag.String("in").pipe(
      Flag.withDescription("When, from now: 30m, 2h, 3d, 1d4h"),
    ),
    at: text("at", "Where it happens (default: where the party is)"),
  },
  (input) =>
    changing((store, quests) =>
      Effect.gen(function* () {
        const { map } = yield* store.entities;
        const { calendar } = yield* calendarOf(store);
        return yield* store.commit((ctx) =>
          decideQuestDeadline(
            {
              id: input.id,
              text: input.text.trim(),
              in: input.in,
              at: opt(input.at),
            },
            { quests, entities: map, calendar },
            ctx,
          ),
        );
      }),
    ),
).pipe(
  Command.withDescription(
    "Give a quest a deadline: a consequence scheduled on the world clock (secret quests: GM only)",
  ),
);

const questClose = Command.make(
  "close",
  {
    id: questArg,
    outcome: Argument.String("outcome").pipe(
      Argument.withDescription("How it ended, in one sentence"),
      Argument.optional,
    ),
    done: Flag.Boolean("done").pipe(
      Flag.withDescription("It succeeded"),
      Flag.withDefault(false),
    ),
    failed: Flag.Boolean("failed").pipe(
      Flag.withDescription("It failed"),
      Flag.withDefault(false),
    ),
    abandoned: Flag.Boolean("abandoned").pipe(
      Flag.withDescription("The party gave it up"),
      Flag.withDefault(false),
    ),
  },
  (input) =>
    changing((store, quests) => {
      const marks = (["done", "failed", "abandoned"] as const).filter(
        (m) => input[m],
      );
      return store.commit((ctx) =>
        decideQuestClose(
          {
            id: input.id,
            status: marks.length === 1 ? (marks[0] ?? "") : "",
            outcome: opt(input.outcome)?.trim() ?? null,
          },
          quests,
          ctx,
        ),
      );
    }),
).pipe(
  Command.withDescription(
    "Close a quest with its outcome: --done, --failed or --abandoned",
  ),
);

/** The quests through the view's lens, and what the lens needs to see them. */
export const questsInView = (
  store: Store,
  input: { as: Option.Option<string>; gm: boolean },
) =>
  Effect.gen(function* () {
    const spec = yield* viewSpec(input);
    const read = yield* lensSource(store, spec);
    const { lens, claims } = yield* lensOf(read);
    const st = yield* store.state;
    const engine = parseEngine(st) ?? defaultEngine;
    const { calendar } = yield* calendarOf(store);
    const quests = yield* questsOf(store);
    return {
      lens,
      revision: st.revision,
      quests,
      world: {
        claims: claims as readonly Claim[],
        engine,
        calendar,
        clues: yield* cluesOf(store),
      },
    };
  });

const kindLabel = (v: QuestView) =>
  v.kind === "main" ? "main quest" : `${v.kind} quest`;

export const questText = (v: QuestView) => {
  const out = [
    `${v.id} [${kindLabel(v)}, ${questStatusLabel(v.status)}] ${v.questTitle}`,
    `  Goal: ${v.questGoal}`,
  ];
  if (v.questStakes) out.push(`  Stakes: ${v.questStakes}`);
  if (v.givenBy) out.push(`  Given by: ${v.givenBy.name}`);
  if (v.ownedBy) out.push(`  Belongs to: ${v.ownedBy.name}`);
  for (const s of v.questSteps)
    out.push(`  ${s.stepNo}. [${s.isDone ? "x" : " "}] ${s.text}`);
  if (v.status === "open")
    out.push(v.nextStep ? `  Next: ${v.nextStep}` : "  No next step yet.");
  for (const c of v.questClues) out.push(`  Clue: ${c}`);
  const d = v.questDeadline;
  if (d) out.push(`  Deadline ${d.id} in ${d.in} (${d.due.text}): ${d.text}`);
  if (v.questOutcome) out.push(`  Outcome: ${v.questOutcome}`);
  return out.join("\n");
};

const listBody = (input: {
  as: Option.Option<string>;
  gm: boolean;
  all: boolean;
}) =>
  run(
    Effect.gen(function* () {
      const store = yield* open;
      const { lens, revision, quests, world } = yield* questsInView(
        store,
        input,
      );
      const shown = questList(quests, lens, world, { open: !input.all });
      const data = {
        view: lens.view,
        questList: shown,
        noMainQuest: openMainQuest(quests) === null,
      };
      return {
        command: "quest",
        revision,
        warnings: [],
        ...erased(data, (d) =>
          gmMark(
            d.view,
            [
              d.questList.length
                ? d.questList.map(questText).join("\n\n")
                : input.all
                  ? "No quests yet."
                  : "No open quests.",
              ...(d.noMainQuest
                ? [
                    'No main quest is open: agree the campaign\'s goal with the player and add it (bardo quest add "<title>" --kind main --goal "<goal>").',
                  ]
                : []),
            ].join("\n"),
          ),
        ),
      } satisfies Success;
    }),
    { gm: input.gm },
  );

const allFlag = Flag.Boolean("all").pipe(
  Flag.withDescription("Closed quests too"),
  Flag.withDefault(false),
);

const questListCommand = Command.make(
  "list",
  { as: asFlag, gm: gmFlag, all: allFlag },
  listBody,
).pipe(
  Command.withDescription(
    "The open quests the party knows (what are we doing?); --as <character>, --gm for all; --all closed ones too",
  ),
);

const questShow = Command.make(
  "show",
  { id: questArg, as: asFlag, gm: gmFlag },
  (input) =>
    run(
      Effect.gen(function* () {
        const store = yield* open;
        const { lens, revision, quests, world } = yield* questsInView(
          store,
          input,
        );
        const q = quests.find((x) => x.id === input.id);
        const v = q ? questView(q, lens, world) : null;
        if (v === null)
          return yield* bardoError(
            "UNKNOWN_QUEST",
            `No quest has the id “${input.id}”.`,
            "bardo quest list shows the quests.",
          );
        // the clocks attached to it, in the views that see both
        const questClocks = (yield* clocksSeen(
          store,
          yield* viewSpec(input),
        )).clocks.filter((c) => c.clockQuest === input.id);
        return {
          command: "quest",
          revision,
          warnings: [],
          ...erased(questClocks.length ? { ...v, questClocks } : v, (d) =>
            gmMark(
              lens.view,
              [
                questText(d),
                ...questClocks.map((c) => `Clock ${clockText(c)}`),
              ].join("\n"),
            ),
          ),
        } satisfies Success;
      }),
      { gm: input.gm },
    ),
).pipe(
  Command.withDescription(
    "One quest, its steps, clues and deadline, as the view knows it",
  ),
);

export const quest = Command.make(
  "quest",
  { as: asFlag, gm: gmFlag, all: allFlag },
  listBody,
).pipe(
  Command.withDescription(
    "Quests: what the story drives toward; add, step, clue, deadline, close, list, show",
  ),
  Command.withSubcommands([
    questAdd,
    questStep,
    questClue,
    questDeadline,
    questClose,
    questListCommand,
    questShow,
  ]),
);
