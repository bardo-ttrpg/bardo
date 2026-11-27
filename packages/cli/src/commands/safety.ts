import {
  bardoWrote,
  decideLimitAdd,
  decideLimitRemove,
  decidePause,
  decideResume,
  isRefusal,
  LIMITS_PATH,
  type Limit,
  type Limits,
  limitsNow,
  limitsShownText,
  limitsUnreadableLine,
  limitText,
  PAUSE_HINT,
  pauseOf,
  readSessionZero,
} from "@bardo/core";
import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { fromRefusal } from "../errors.ts";
import type { Success } from "../output.ts";
import type { Store } from "../store.ts";
import { committed, open, opt, run } from "./shared.ts";

/** The campaign's limits, or why its limits file cannot be read. */
export const limitsRead = (store: Store) =>
  Effect.gen(function* () {
    const text = yield* store.read(LIMITS_PATH);
    const gate = yield* store.setupWorld;
    const zero = readSessionZero(gate.sessionZeroText, gate.phase);
    return limitsNow(
      text,
      isRefusal(zero) ? null : zero,
      bardoWrote(gate.events, LIMITS_PATH),
    );
  });

/** The campaign's limits: its limits file, or an older campaign's session-zero answer as one line. */
export const limitsOfCampaign = (store: Store) =>
  Effect.gen(function* () {
    const now = yield* limitsRead(store);
    if (isRefusal(now)) return yield* fromRefusal(now);
    return now;
  });

/**
 * The limits as every session shows them first; null for none. Never fails a view, and never
 * shows nothing for a limits file it cannot read: it says so where the limits go.
 */
export const limitsShown = (store: Store) =>
  Effect.gen(function* () {
    const text = yield* Effect.result(store.read(LIMITS_PATH));
    if (text._tag === "Failure") return limitsUnreadableLine([]);
    const gate = yield* Effect.result(store.setupWorld);
    const zero =
      gate._tag === "Success"
        ? readSessionZero(gate.success.sessionZeroText, gate.success.phase)
        : null;
    return limitsShownText(
      text.success,
      zero === null || isRefusal(zero) ? null : zero,
      gate._tag === "Success" && bardoWrote(gate.success.events, LIMITS_PATH),
    );
  });

/** Whether the game is paused now, for the views that say so. */
export const pausedNow = (store: Store) =>
  Effect.gen(function* () {
    const r = yield* Effect.result(store.setupWorld);
    return r._tag === "Success" ? pauseOf(r.success.events) : null;
  });

export const PAUSED_LINE =
  "The game is paused (a safety stop): stop the scene and check in with the players; bardo resume when the table is ready.";

const KIND_WORD = {
  line: "never appears in the story",
  veil: "happens only off-screen",
} as const;

const listText = (now: Limits) =>
  [
    now.limits.length === 0
      ? 'No limits yet. Add one at any time: bardo limits add line|veil "<text>".'
      : "Limits (lines never appear; veils happen only off-screen; keep to them always):",
    ...now.limits.map((l) => `  ${limitText(l)}`),
    ...(now.fromAnswer
      ? [
          'This is the session-zero answer, read as one line. Split it with the player: bardo limits add line|veil "<text>" for each, then bardo limits remove 1.',
        ]
      : []),
  ].join("\n");

const listed = (store: Store, now: Limits): Effect.Effect<Success, never> =>
  Effect.gen(function* () {
    return {
      command: "limits",
      revision: (yield* store.state.pipe(
        Effect.orElseSucceed(() => ({ revision: 0 })),
      )).revision,
      data: { limitList: now.limits, limitsFromAnswer: now.fromAnswer },
      warnings: [],
      text: listText(now),
    } satisfies Success;
  });

const changed = (l: Limit, action: "add" | "remove", kept: boolean) =>
  [
    action === "add"
      ? `Limit added: ${limitText(l)}. A ${l.kind} ${KIND_WORD[l.kind]}: keep to it from now on, and say so to the table.`
      : `Limit removed: ${limitText(l)}.`,
    ...(kept
      ? [
          "The session-zero answer is kept as limit 1: split it with the player, then remove it.",
        ]
      : []),
  ].join("\n");

const add = Command.make(
  "add",
  {
    kind: Argument.Literals("kind", ["line", "veil"] as const).pipe(
      Argument.withDescription(
        "line (it never appears) or veil (it happens only off-screen)",
      ),
    ),
    text: Argument.String("text").pipe(
      Argument.withDescription("The limit, in a few words, in quotes"),
    ),
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const store = yield* open;
        const now = yield* limitsOfCampaign(store);
        const r = yield* store.commit(() =>
          decideLimitAdd({ kind: input.kind, text: input.text }, now),
        );
        return committed(
          r,
          changed(
            r.plan.output.limitChanged,
            "add",
            r.plan.output.limitAnswerKept,
          ),
        );
      }),
    ),
).pipe(
  Command.withDescription(
    "Add a line (never appears) or a veil (only off-screen), at any time",
  ),
);

const remove = Command.make(
  "remove",
  {
    id: Argument.String("id").pipe(
      Argument.withDescription("The limit's id, as bardo limits shows it"),
    ),
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const store = yield* open;
        const now = yield* limitsOfCampaign(store);
        const r = yield* store.commit(() =>
          decideLimitRemove({ id: input.id }, now),
        );
        return committed(
          r,
          changed(r.plan.output.limitChanged, "remove", false),
        );
      }),
    ),
).pipe(Command.withDescription("Remove a limit, by its id"));

export const limits = Command.make("limits", {}, () =>
  run(
    Effect.gen(function* () {
      const store = yield* open;
      return yield* listed(store, yield* limitsOfCampaign(store));
    }),
  ),
).pipe(
  Command.withDescription(
    "The table's limits: lines that never appear and veils kept off-screen",
  ),
  Command.withSubcommands([add, remove]),
);

const STOP_TEXT = [
  "The game is paused: a safety stop.",
  "Stop the scene now. Do not narrate further and do not ask anyone to explain why.",
  "Check in with the players: ask how everyone is and what they need.",
  "Then rewind (bardo undo takes back what happened, one event at a time) or skip past it, as they choose. Add a line or a veil if they want one (bardo limits add).",
  "Run bardo resume when the table is ready to go on. Until then nothing changes but undo and the limits.",
].join("\n");

export const pause = Command.make(
  "pause",
  {
    reason: Flag.String("reason").pipe(
      Flag.withDescription(
        "Why, if someone said: the GM's alone, never shown to the players (never ask for one)",
      ),
      Flag.optional,
    ),
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const store = yield* open;
        const { events } = yield* store.setupWorld;
        const r = yield* store.commit(() =>
          decidePause({ reason: opt(input.reason) }, events),
        );
        if ("noop" in r)
          return {
            command: "pause",
            revision: r.seq,
            data: r.output,
            warnings: [],
            text: `The game is already paused. ${PAUSE_HINT}`,
          } satisfies Success;
        return committed(r, STOP_TEXT);
      }),
    ),
).pipe(
  Command.withDescription(
    "A safety stop anyone at the table may call: the game pauses until bardo resume",
  ),
);

export const resume = Command.make("resume", {}, () =>
  run(
    Effect.gen(function* () {
      const store = yield* open;
      const { events } = yield* store.setupWorld;
      const r = yield* store.commit(() => decideResume(events));
      if ("noop" in r)
        return {
          command: "pause",
          revision: r.seq,
          data: r.output,
          warnings: [],
          text: "The game is not paused.",
        } satisfies Success;
      return committed(
        r,
        "The game resumes. Pick up where the table chose: from the rewind, past what was skipped, or where it stopped.",
      );
    }),
  ),
).pipe(Command.withDescription("End a safety stop: the game goes on"));
