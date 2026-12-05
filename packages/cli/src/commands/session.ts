import { readFileSync } from "node:fs";
import {
  type Claim,
  decideSessionEnd,
  decideSessionStart,
  defaultEngine,
  EMPTY_ATLAS,
  eventContext,
  factHistory,
  knownSets,
  type Lens,
  PLAY_SESSIONS_DIR,
  type PlaySession,
  parseEngine,
  parsePlaySession,
  realmNames,
  recapChecker,
  recapSources,
  refuse,
  runningSession,
  type SessionDraft,
  type SessionOutput,
  sessionDraft,
  sessionSummary,
  standingAt,
  type ViewSpec,
} from "@bardo/core";
import { Effect, type Option } from "effect";
import { Command, Flag } from "effect/cli";
import { bardoError, fromRefusal } from "../errors.ts";
import { viewLens } from "../lens.ts";
import { erased, type Success } from "../output.ts";
import type { Store } from "../store.ts";
import { questsOf } from "./quest.ts";
import {
  calendarOf,
  gmFlag,
  gmMark,
  open,
  opt,
  run,
  waitsForSetup,
} from "./shared.ts";
import { cluesOf, threadsOf } from "./storyFiles.ts";
import { loadWorld } from "./worldLines.ts";

/** The campaign's play sessions, by number. */
export const sessionsOf = (store: Store) =>
  Effect.gen(function* () {
    const out: PlaySession[] = [];
    for (const name of yield* store.listMarkdown(PLAY_SESSIONS_DIR)) {
      const path = `${PLAY_SESSIONS_DIR}/${name}`;
      const text = yield* store.read(path);
      if (text === null) continue;
      const p = parsePlaySession(text);
      if (!p.ok)
        return yield* fromRefusal(
          refuse(
            "BAD_FILE",
            `${path} cannot be read (${p.issues.join(", ")}).`,
            "Fix it by hand, then run bardo check.",
          ),
        );
      out.push(p.value);
    }
    return out.sort((a, b) => a.no - b.no);
  });

/**
 * The recap leak check (core recapChecker): the GM's texts, what the party may see, and the party
 * lens, all from the files and the log.
 */
export const leakCheck = (store: Store, spec: ViewSpec = { kind: "party" }) =>
  Effect.gen(function* () {
    const { lens, claims, entities } = yield* viewLens(
      store,
      spec,
      "fail-closed",
    );
    const { events } = yield* store.logs;
    const { calendar } = yield* calendarOf(store);
    const engine = parseEngine(yield* store.state) ?? defaultEngine;
    const party = claims as readonly Claim[];
    const context = eventContext(events.lines, party);
    const { known, nameOnly } = knownSets(
      {
        entities: standingAt(entities, calendar, engine.clock),
        events: events.lines,
        context,
        claims: party,
      },
      lens,
    );
    const sources = recapSources(
      {
        threads: yield* threadsOf(store),
        clues: yield* cluesOf(store),
        quests: yield* questsOf(store),
        entities,
        known,
        nameOnly,
        events: events.lines,
        context,
        claims: party,
        facts: factHistory(events.lines),
        // a clock's name is the party's when the clock is public, the GM's when it is a GM clock
        schedule: [
          ...engine.schedule.pending,
          ...(engine.clocks ?? []).map((c) => ({
            gm: c.gm === true,
            text: c.name,
          })),
        ],
        sessions: yield* sessionsOf(store),
        puzzles: engine.puzzles ?? [],
        realm: realmNames(
          (yield* loadWorld(store, store.readRaw, { history: false })).world
            .atlas ?? EMPTY_ATLAS,
        ),
      },
      lens,
    );
    return recapChecker(sources, lens);
  });

/** The replies word themselves with reserved words alone, so no secret can show in them. */
const sessionText = (o: SessionOutput) =>
  o.action === "start"
    ? `${sessionSummary("start", o.sessionNo, o.sessionTitle ?? null)}. End it with session draft and session end.`
    : `${sessionSummary("end", o.sessionNo, o.sessionRecap ?? null)}${o.gmRecapKept ? "\n(GM text kept: brief --gm.)" : ""}`;

const sessionStart = Command.make(
  "start",
  {
    title: Flag.String("title").pipe(
      Flag.withDescription("The session's title, in one line"),
      Flag.optional,
    ),
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const store = yield* open;
        yield* waitsForSetup(store, "session", { action: "start" });
        const sessions = yield* sessionsOf(store);
        const leaks = yield* leakCheck(store);
        const r = yield* store.commit((ctx) =>
          decideSessionStart(
            { title: opt(input.title)?.trim() ?? null },
            sessions,
            ctx,
            leaks,
          ),
        );
        return {
          command: "session",
          revision: r.seq,
          warnings: [...r.plan.warnings],
          ...erased(r.plan.output, sessionText),
        } satisfies Success;
      }),
    ),
).pipe(
  Command.withDescription(
    "Start a numbered play session (after brief --gm, read silently)",
  ),
);

const fileText = (path: Option.Option<string>) =>
  Effect.gen(function* () {
    const p = opt(path);
    if (p === null) return null;
    return yield* Effect.try({
      try: () => readFileSync(p, "utf8"),
      catch: () =>
        bardoError(
          "USAGE",
          "The recap file cannot be read.",
          "Pass a readable text file.",
        ),
    });
  });

const sessionEnd = Command.make(
  "end",
  {
    recap: Flag.String("recap").pipe(
      Flag.withDescription("The recap for the player, in your own words"),
      Flag.optional,
    ),
    recapFile: Flag.String("recap-file").pipe(
      Flag.withDescription("Read the recap from this file"),
      Flag.optional,
    ),
    gmRecap: Flag.String("gm-recap").pipe(
      Flag.withDescription(
        "A recap for the GM alone: what the party did not see",
      ),
      Flag.optional,
    ),
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const store = yield* open;
        yield* waitsForSetup(store, "session", { action: "end" });
        const fromFile = yield* fileText(input.recapFile);
        if (fromFile !== null && opt(input.recap) !== null)
          return yield* bardoError(
            "USAGE",
            "Give --recap or --recap-file, not both.",
          );
        const recap = opt(input.recap) ?? fromFile;
        const sessions = yield* sessionsOf(store);
        const leaks = yield* leakCheck(store);
        const r = yield* store.commit((ctx) =>
          decideSessionEnd(
            { recap, gmRecap: opt(input.gmRecap) },
            { sessions, leaks },
            ctx,
          ),
        );
        return {
          command: "session",
          revision: r.seq,
          warnings: [...r.plan.warnings],
          ...erased(r.plan.output, sessionText),
        } satisfies Success;
      }),
    ),
).pipe(
  Command.withDescription(
    "End the play session with a recap for the player (--recap or --recap-file; --gm-recap for you)",
  ),
);

const draftText = (d: SessionDraft) => {
  const out = [
    `${d.sessionNo === null ? "No session is running. Draft" : `Session ${d.sessionNo} draft`} (${d.view} view): events after event ${d.sinceEvent}.`,
  ];
  const list = (title: string, items: readonly string[], mark = "- ") => {
    if (items.length)
      out.push("", `${title}:`, ...items.map((i) => `${mark}${i}`));
  };
  list(
    "Events",
    d.draftEvents.map((e) => `${e.seq} ${e.command}: ${e.summary}`),
    "",
  );
  list(
    "Rolls",
    d.draftRolls.map(
      (r) =>
        `${r.id} ${r.who ?? "GM"} ${r.expr}${r.target ? ` about ${r.target}` : ""} = ${r.total}${r.band ? ` (${r.band})` : ""}${r.label ? ` — ${r.label}` : ""}${r.forced ? " [forced]" : r.reason ? `: ${r.reason}` : ""}`,
    ),
  );
  list(
    "Places visited",
    d.draftVisited.map((p) => p.name),
  );
  list(
    "People met",
    d.draftMet.map((p) => p.name),
  );
  list("Quests and threads", d.storyChanges);
  list("Clues found", d.cluesFound);
  if (d.unseenEvents)
    list(
      "Unseen by the party (GM only: never in the recap)",
      d.unseenEvents.map((e) => `${e.seq} ${e.command}: ${e.summary}`),
      "",
    );
  if (d.draftEvents.length === 0 && !d.unseenEvents?.length)
    out.push("", "Nothing has happened yet.");
  return out.join("\n");
};

/** The event a draft starts after: the running session's start, else the last session's end. */
const draftSince = (sessions: readonly PlaySession[]) => {
  const open = runningSession(sessions);
  if (open) return { since: open.start, no: open.no };
  const last = sessions.at(-1);
  return { since: last?.end ?? 0, no: null };
};

const sessionDraftCommand = Command.make("draft", { gm: gmFlag }, (input) =>
  run(
    Effect.gen(function* () {
      const store = yield* open;
      const st = yield* store.state;
      const sessions = yield* sessionsOf(store);
      const { since, no } = draftSince(sessions);
      const { events, dice } = yield* store.logs;
      const { lens, claims, entities } = yield* viewLens(
        store,
        input.gm ? { kind: "gm" } : { kind: "party" },
        "fail-closed",
      );
      const party: Lens = input.gm
        ? (yield* viewLens(store, { kind: "party" }, "fail-closed")).lens
        : lens;
      const draft = sessionDraft(
        {
          events: events.lines,
          dice: dice.lines,
          since,
          sessionNo: no,
          entities,
        },
        lens,
        eventContext(events.lines, claims as readonly Claim[]),
        party,
      );
      return {
        command: "session",
        revision: st.revision,
        warnings: [],
        ...erased(draft, (d) => gmMark(d.view, draftText(d))),
      } satisfies Success;
    }),
    { gm: input.gm },
  ),
).pipe(
  Command.withDescription(
    "What happened this session as the party saw it, to summarise for the recap; --gm adds what they did not see",
  ),
);

const sessionList = (input: { gm: boolean }) =>
  run(
    Effect.gen(function* () {
      const store = yield* open;
      const st = yield* store.state;
      const sessions = yield* sessionsOf(store);
      const data = {
        view: input.gm ? "gm" : "party",
        sessionList: sessions.map((s) => ({
          sessionNo: s.no,
          sessionTitle: s.title,
          sessionRunning: s.end === null,
          sessionRecap: s.recap,
          ...(input.gm ? { gmRecap: s.gmRecap } : {}),
        })),
      };
      return {
        command: "session",
        revision: st.revision,
        warnings: [],
        ...erased(data, (d) =>
          gmMark(
            d.view,
            d.sessionList.length
              ? d.sessionList
                  .map(
                    (s) =>
                      `Session ${s.sessionNo}${s.sessionTitle ? `: ${s.sessionTitle}` : ""}${s.sessionRunning ? " (running)" : ""}${s.sessionRecap ? `\n  ${s.sessionRecap.replace(/\n+/g, "\n  ")}` : ""}${"gmRecap" in s && s.gmRecap ? `\n  GM only: ${s.gmRecap.replace(/\n+/g, " ")}` : ""}`,
                  )
                  .join("\n")
              : "No play sessions yet. Start one with bardo session start.",
          ),
        ),
      } satisfies Success;
    }),
    { gm: input.gm },
  );

export const session = Command.make(
  "session",
  { gm: gmFlag },
  sessionList,
).pipe(
  Command.withDescription(
    "Play sessions: the numbered sessions and their recaps; start, draft, end",
  ),
  Command.withSubcommands([sessionStart, sessionDraftCommand, sessionEnd]),
);
