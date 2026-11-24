import { readFileSync } from "node:fs";
import {
  type Claim,
  decideSessionEnd,
  decideSessionStart,
  defaultEngine,
  eventContext,
  eventFor,
  gmOnlyProse,
  gmOnlyWords,
  HIDDEN,
  type Lens,
  lensViewers,
  PLAY_SESSIONS_DIR,
  type PlaySession,
  parseEngine,
  parsePlaySession,
  questVisible,
  recapLeaks,
  refuse,
  runningSession,
  type SessionDraft,
  type SessionOutput,
  sessionDraft,
  stripGmOnly,
  undoneSeqs,
} from "@bardo/core";
import { Effect, type Option } from "effect";
import { Command, Flag } from "effect/cli";
import { bardoError, fromRefusal } from "../errors.ts";
import { viewLens } from "../lens.ts";
import { erased, type Success } from "../output.ts";
import type { Store } from "../store.ts";
import { questsOf } from "./quest.ts";
import { gmFlag, gmMark, open, opt, run, waitsForSetup } from "./shared.ts";
import { cluesOf, threadsOf } from "./storyFiles.ts";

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
 * What the recap leak check reads: the texts only the GM knows (GM-only threads, clues no party
 * member found, secret quests the party does not see, GM-only notes, secret values and names the
 * party view hides, GM-only scheduled events and records) and the texts the party may see.
 */
export const leakCheck = (store: Store) =>
  Effect.gen(function* () {
    const { lens, claims } = yield* viewLens(
      store,
      { kind: "party" },
      "fail-closed",
    );
    const config = yield* store.config;
    const { map } = yield* store.entities;
    const { events } = yield* store.logs;
    const threads = yield* threadsOf(store);
    const clues = yield* cluesOf(store);
    const quests = yield* questsOf(store);
    const engine = parseEngine(yield* store.state) ?? defaultEngine;
    const party = lensViewers({ kind: "party" }, config, map);
    const gm: string[] = [];
    const seen: string[] = [];
    for (const t of threads)
      (t.gm ? gm : seen).push(t.text, ...(t.outcome ? [t.outcome] : []));
    for (const c of clues)
      (c.found.some((f) => party.includes(f.who)) ? seen : gm).push(c.text);
    for (const q of quests) {
      const texts = [
        q.title,
        q.goal,
        ...(q.stakes ? [q.stakes] : []),
        ...(q.outcome ? [q.outcome] : []),
        ...q.steps.map((s) => s.text),
      ];
      (questVisible(q, lens, claims as readonly Claim[]) ? seen : gm).push(
        ...texts,
      );
      for (const c of q.clues) if (c.kind === "text" && c.gm) gm.push(c.text);
    }
    for (const e of map.values()) {
      gm.push(gmOnlyProse(e.body));
      seen.push(stripGmOnly(e.body));
      for (const v of Object.values(e.header.secret))
        if (
          lens.redactValue(v) === HIDDEN ||
          lens.redact(String(v)).includes(HIDDEN)
        )
          gm.push(String(v));
      if (!lens.knows(e.header.id))
        gm.push(e.header.name, ...(e.header.aliases ?? []));
      else seen.push(e.header.name);
      if (e.header.shownAs) seen.push(e.header.shownAs);
    }
    for (const c of engine.schedule.pending) (c.gm ? gm : seen).push(c.text);
    const undone = undoneSeqs(events.lines);
    const context = eventContext(events.lines, claims as readonly Claim[]);
    for (const e of events.lines) {
      if (undone.has(e.seq)) continue;
      const shown = eventFor(lens, e, context);
      if (shown !== null) seen.push(shown);
      else if (e.data.gm === true && typeof e.data.text === "string")
        gm.push(e.data.text);
    }
    for (const c of claims) if (c.asserts) seen.push(c.asserts);
    const words = gmOnlyWords(gm, seen);
    return (text: string) => recapLeaks(text, lens, words);
  });

const sessionText = (o: SessionOutput) =>
  o.action === "start"
    ? `Session ${o.sessionNo} begins${o.sessionTitle ? `: ${o.sessionTitle}` : ""}. End it with bardo session draft, then bardo session end --recap "…".`
    : `Session ${o.sessionNo} ends. Recap kept: ${o.sessionRecap ?? ""}${o.gmRecapKept ? "\n(A GM recap is kept too: bardo brief --gm shows it.)" : ""}`;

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
        const r = yield* store.commit((ctx) =>
          decideSessionStart(
            { title: opt(input.title)?.trim() ?? null },
            sessions,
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
    `${d.sessionNo === null ? "No session is running: what happened" : `Session ${d.sessionNo} so far: what happened`} since event ${d.sinceEvent}${d.view === "gm" ? "" : ", as the party saw it"}. Summarise it in your own words for the recap.`,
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
        `${r.id} ${r.who ?? "GM"} ${r.expr} = ${r.total}${r.band ? ` (${r.band})` : ""}${r.reason ? `: ${r.reason}` : ""}`,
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
export const draftSince = (sessions: readonly PlaySession[]) => {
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
