import {
  BRIEF_WORDS,
  type BriefSection,
  believedFacts,
  bondsIn,
  bondText,
  briefText,
  type Claim,
  clockView,
  clueList,
  composeBrief,
  defaultEngine,
  type Entity,
  eventContext,
  eventFor,
  FACTIONS,
  factHistory,
  fightStatus,
  fightView,
  formatDuration,
  gmFiredOf,
  gmOnlyProse,
  HIDDEN,
  hasWord,
  heldHistory,
  hiddenFactions,
  isModuleOn,
  knownSets,
  LONG_BRIEF_WORDS,
  lastRecapped,
  MAX_SEARCH_TEXT,
  minutesPerDay,
  misconceptionsOf,
  modulesOn,
  PARTY_KEY,
  PLAYERS,
  PRESENT_PROFILE,
  parseEngine,
  perceivedBy,
  perceivedClaimOrder,
  perceiveFight,
  perceivePresent,
  placeOf,
  playerFight,
  playerNow,
  profileLine,
  questLine,
  questList,
  runningSession,
  SEARCH_KINDS,
  type SearchDoc,
  type SearchKind,
  search,
  seenBondFacts,
  seenHistory,
  seenSinceLines,
  shownEvent,
  sightLogOf,
  spotlightText,
  standingAt,
  stripForPlayer,
  stripGmOnly,
  threadList,
  towardParty,
  undoneSeqs,
} from "@bardo/core";
import { Effect, type Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { bardoError } from "../errors.ts";
import { lensOf, lensSource } from "../lens.ts";
import { erased, type Success } from "../output.ts";
import type { Store } from "../store.ts";
import { clocksSeen, clockText } from "./clock.ts";
import { fightLines } from "./fight.ts";
import { peopleView } from "./people.ts";
import { spotlightNow } from "./players.ts";
import { questsOf } from "./quest.ts";
import { limitsShown, PAUSED_LINE, pausedNow } from "./safety.ts";
import { sessionsOf } from "./session.ts";
import {
  calendarOf,
  gmFlag,
  gmMark,
  open,
  opt,
  run,
  viewSpec,
} from "./shared.ts";
import { cluesOf, threadsOf } from "./storyFiles.ts";
import { tableFiles } from "./table.ts";

const forFlag = Flag.String("for").pipe(
  Flag.withDescription(
    "As one party character knows it (with --gm: what any character or NPC knows)",
  ),
  Flag.optional,
);

const value = (v: unknown) => (typeof v === "string" ? v : String(v));
const kv = (o: Readonly<Record<string, unknown>>) =>
  Object.entries(o)
    .map(([k, v]) => `${k} ${value(v)}`)
    .join(", ");

/** Everything the view may read, for the brief and for search. */
const viewed = (
  store: Store,
  input: { for: Option.Option<string>; gm: boolean },
) =>
  Effect.gen(function* () {
    const as = opt(input.for);
    if (as !== null && !input.gm && !(yield* store.config).party.includes(as))
      return yield* bardoError(
        "USAGE",
        "--for takes a character in the party. To see what anyone else knows, use --gm --for <id> (GM information: never show it to the player).",
      );
    const spec = yield* viewSpec({ as: input.for, gm: input.gm });
    const read = yield* lensSource(store, spec);
    const { lens, config, entities, claims } = yield* lensOf(read);
    const st = yield* store.state;
    const engine = parseEngine(st) ?? defaultEngine;
    const { calendar } = yield* calendarOf(store);
    const gate = yield* store.setupWorld;
    const { events, dice } = yield* store.logs;
    return {
      spec,
      lens,
      config,
      entities,
      claims: claims as readonly Claim[],
      st,
      engine,
      calendar,
      gate,
      events: events.lines,
      dice: dice.lines,
      quests: yield* questsOf(store),
      threads: yield* threadsOf(store),
      clues: yield* cluesOf(store),
      sessions: yield* sessionsOf(store),
    };
  });

export const brief = Command.make(
  "brief",
  {
    gm: gmFlag,
    for: forFlag,
    long: Flag.Boolean("long").pipe(
      Flag.withDescription(
        `About ${LONG_BRIEF_WORDS} words instead of ${BRIEF_WORDS}`,
      ),
      Flag.withDefault(false),
    ),
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const store = yield* open;
        const v = yield* viewed(store, input);
        const { lens, config, engine, calendar } = v;
        const gm = lens.kind === "gm";
        const standing = standingAt(v.entities, calendar, engine.clock);
        const held = heldHistory(v.gate.events);
        const viewers =
          v.spec.kind === "character" ? [v.spec.id] : config.party;
        const sections: BriefSection[] = [];
        const limits = yield* limitsShown(store);
        const paused = yield* pausedNow(store);
        if (limits || paused)
          sections.push({
            title: "Limits (lines and veils, always)",
            lines: [
              ...(paused ? [PAUSED_LINE] : []),
              ...(limits ? [limits] : []),
            ],
            priority: 0,
          });
        // the players module: who has had the spotlight, from the party's sight log alone
        if (isModuleOn(config, PLAYERS)) {
          const spot = yield* Effect.result(spotlightNow(store));
          if (spot._tag === "Success" && spot.success.spotlightLines.length > 1)
            sections.push({
              title: "Spotlight",
              lines: spotlightText(spot.success),
              priority: 1,
            });
        }
        // now: the time, where the party is, the party, the people there
        const now: string[] = [];
        if (v.gate.phase === "setup")
          now.push(
            "Session zero is not finished: run bardo setup before play.",
          );
        const running = runningSession(v.sessions);
        now.push(
          `${clockView(engine.clock, calendar).text}.${running ? ` Play session ${running.no}${running.title ? ` (${running.title})` : ""} is running.` : v.gate.phase === "setup" ? "" : " No play session is running: bardo session start."}`,
        );
        const places = [
          ...new Set(
            viewers.flatMap((id) => {
              const e = standing.get(id);
              const p = e ? placeOf(e, standing) : null;
              return p ? [p] : [];
            }),
          ),
        ];
        const name = (id: string) => lens.display(id).name;
        const present = [...standing.values()]
          .filter(
            (e) =>
              e.header.kind === "npc" &&
              perceivedBy(viewers, e, standing, config.party),
          )
          .sort((a, b) => (a.header.id < b.header.id ? -1 : 1));
        // a player view's "Now" is its sight of the present and the beliefs its sights fold to
        // (ADR 0007); the GM's is the truth
        const seen = gm
          ? {
              party: viewers.flatMap((id) => {
                const e = standing.get(id);
                return e
                  ? [
                      {
                        id,
                        at: placeOf(e, standing),
                        counters: Object.fromEntries(
                          Object.entries(e.header.counters).map(([k, c]) => [
                            k,
                            lens.hides(id, k) ? HIDDEN : c,
                          ]),
                        ),
                        conditions: e.header.conditions,
                      },
                    ]
                  : [];
              }),
              here: present.map((e) => ({
                id: e.header.id,
                conditions: e.header.conditions,
                ...(() => {
                  const bonds = towardParty(
                    bondsIn(e.header.facts, config.party),
                    config.party,
                  );
                  return bonds.length ? { bonds } : {};
                })(),
              })),
            }
          : playerNow(
              perceivePresent(
                {
                  config,
                  entities: standing,
                  claims: v.claims,
                  facts: factHistory(v.gate.events),
                  held,
                  timing: { engine, minutesPerDay: minutesPerDay(calendar) },
                },
                lens,
              ),
              sightLogOf(lens, {
                events: v.events,
                dice: v.dice,
                claims: v.claims,
              }),
              viewers,
              config.party,
            );
        for (const p of seen.party) {
          const cs = p.conditions;
          now.push(
            `${name(p.id)}${p.at ? ` at ${name(p.at)}` : " (nowhere)"}${Object.keys(p.counters).length ? `: ${kv(p.counters)}` : ""}${cs.length ? ` [${cs.join(", ")}]` : ""}`,
          );
        }
        for (const h of seen.here)
          now.push(
            `Here: ${name(h.id)}${h.conditions.length ? ` [${h.conditions.join(", ")}]` : ""}${h.bonds?.length ? `, ${h.bonds.map((b) => bondText(b, (t) => (t === PARTY_KEY ? "the party" : name(t)))).join("; ")}` : ""}`,
          );
        // what the factions the view knows think of the party: its reputation
        if (isModuleOn(config, FACTIONS)) {
          const people = yield* peopleView(store, v.spec);
          for (const f of people.factions) {
            const rep = people
              .bondsOf(f.header.id)
              .filter(
                (b) =>
                  b.toward === PARTY_KEY || config.party.includes(b.toward),
              );
            if (rep.length)
              now.push(
                `Reputation: ${people.name(f.header.id)} is ${rep.map((b) => bondText(b, people.name)).join("; ")}`,
              );
          }
        }
        sections.push({ title: "Now", lines: now, priority: 1 });
        // a player view's fight is its sight of the present, as bardo fight shows it (ADR 0007)
        const fight =
          !engine.fight || !isModuleOn(config, "combat")
            ? null
            : gm
              ? fightView(lens, v.entities, {
                  action: "status",
                  ...fightStatus(engine.fight),
                })
              : (() => {
                  const seen = perceiveFight(
                    { config, entities: standing, engine, events: v.events },
                    lens,
                  );
                  return seen === null ? null : playerFight(seen, lens);
                })();
        if (fight !== null)
          sections.push({
            title: "The fight",
            lines: fightLines(fight),
            priority: 2,
          });
        const recap = lastRecapped(v.sessions);
        if (recap)
          sections.push({
            title: `Last recap (session ${recap.no})`,
            lines: [
              (recap.recap ?? "").replace(/\s+/g, " "),
              ...(gm && recap.gmRecap
                ? [`GM recap: ${recap.gmRecap.replace(/\s+/g, " ")}`]
                : []),
            ],
            priority: 3,
          });
        const story = {
          threads: v.threads,
          clues: v.clues,
          quests: v.quests,
          claims: v.claims,
        };
        sections.push({
          title: "Open quests",
          lines: questList(
            v.quests,
            lens,
            { claims: v.claims, engine, calendar, clues: v.clues },
            { open: true },
          ).map(questLine),
          priority: 4,
        });
        // the progress clocks the view knows of, near full first
        const clocks = [...(yield* clocksSeen(store, v.spec)).clocks].sort(
          (a, b) =>
            b.clockValue / b.clockSegments - a.clockValue / a.clockSegments ||
            (a.clockId < b.clockId ? -1 : 1),
        );
        sections.push({
          title: "Clocks",
          lines: clocks.map(clockText),
          priority: 5,
        });
        sections.push({
          title: "Open threads",
          lines: threadList(lens, story).map(
            (t) =>
              `${t.threadId}${t.gmOnly ? " [GM only]" : ""}: ${t.threadText}`,
          ),
          priority: 5,
        });
        // what happened since the last session began, newest first
        const since = running?.start ?? v.sessions.at(-1)?.start ?? 0;
        const undone = undoneSeqs(v.events);
        const sinceStart = v.events.filter(
          (e) => e.seq >= since && e.undoes === null && !undone.has(e.seq),
        );
        if (gm) {
          // the people here: their profile, what they know that matters, what they believe wrongly
          const facts = factHistory(v.gate.events);
          const people: string[] = [];
          // what matters: what they know of the party, the people and things here, this place and
          // the open quests; a claim of an event counts when it names one of them
          const around = new Set([
            ...viewers,
            ...places,
            ...present.map((e) => e.header.id),
          ]);
          const open = new Set(
            v.quests.filter((q) => q.status === "open").map((q) => q.id),
          );
          const names = [...around].flatMap((id) => {
            const h = v.entities.get(id)?.header;
            return h ? [h.name, ...(h.aliases ?? [])] : [];
          });
          const matters = (c: Claim) =>
            c.about.kind === "fact"
              ? around.has(c.about.id.split("#")[0] ?? "")
              : c.about.kind === "quest"
                ? open.has(c.about.id)
                : c.about.kind === "event"
                  ? names.some((n) => hasWord(c.asserts ?? "", n))
                  : around.has(c.about.id);
          for (const e of present) {
            const k = yield* store.knowledge(e.header.id);
            const profile = [
              kv(e.header.facts),
              ...(Object.keys(e.header.secret).length
                ? [`secret ${kv(e.header.secret)}`]
                : []),
            ]
              .filter(Boolean)
              .join("; ");
            const known = [...k.claims]
              .filter((c) => c.state !== "forgotten" && c.asserts && matters(c))
              .sort((a, b) => b.at - a.at)
              .slice(0, 3)
              .map((c) => c.asserts);
            const notes = gmOnlyProse(e.body).replace(/\s+/g, " ").trim();
            const plays = profileLine(e.header.profile, PRESENT_PROFILE);
            people.push(
              `${name(e.header.id)}${profile ? `: ${profile}` : ""}${plays ? `. Profile: ${plays}` : ""}${notes ? `. GM notes: ${notes}` : ""}${known.length ? `. Knows: ${known.join(" ")}` : ""}`,
            );
            for (const m of misconceptionsOf(
              e.header.id,
              k.claims,
              v.entities,
              facts,
            ))
              people.push(
                `${name(e.header.id)} wrongly believes: ${m.text} (the truth: ${m.fact} = ${value(m.truth)})`,
              );
          }
          sections.push({
            title: "The people here (GM)",
            lines: people,
            priority: 6,
          });
          const here = new Set([...places, ...present.map((e) => e.header.id)]);
          const things = [...standing.values()]
            .filter(
              (e) =>
                e.header.kind === "thing" &&
                e.header.at !== null &&
                here.has(e.header.at),
            )
            .map((e) => e.header.id);
          for (const t of things) here.add(t);
          const day = minutesPerDay(calendar);
          sections.push({
            title: "Hidden here and ahead (GM)",
            lines: [
              ...v.clues
                .filter(
                  (c) =>
                    c.at !== null &&
                    here.has(c.at) &&
                    !c.found.some((f) => config.party.includes(f.who)),
                )
                .map(
                  (c) =>
                    `Unfound clue ${c.id} at ${name(c.at ?? "")}: ${c.text}`,
                ),
              // the GM-only consequences that fired: no player reply mentions them
              ...sinceStart.flatMap((e) =>
                gmFiredOf(e.data).map(
                  (f) =>
                    `Fired (GM only) ${f.id}: ${f.text} (ev-${e.seq}${f.place ? `, at ${name(f.place)}` : ""})`,
                ),
              ),
              ...[...engine.schedule.pending]
                .sort((a, b) => a.due - b.due)
                .slice(0, 5)
                .map(
                  (c) =>
                    `${c.id} in ${formatDuration(Math.max(0, c.due - engine.clock), day)}${c.gm ? " [GM]" : ""}: ${c.text}`,
                ),
            ],
            priority: 7,
          });
        }
        const context = eventContext(v.events, v.claims);
        sections.push({
          // with no session running, it reads from the last one's start, or the campaign's (#77)
          title: running
            ? "Since the session began"
            : v.sessions.length
              ? "Since the last session began"
              : "Since the campaign began",
          // a player view's, from its sight log alone
          lines:
            lens.kind === "gm"
              ? sinceStart
                  .flatMap((e) => {
                    const s = shownEvent(lens, e, context);
                    return s === null
                      ? []
                      : [`ev-${e.seq} ${s.command}: ${s.summary}`];
                  })
                  .reverse()
                  .slice(0, 40)
              : seenSinceLines(
                  sightLogOf(lens, {
                    events: v.events,
                    dice: v.dice,
                    claims: v.claims,
                  }),
                  since,
                  lens,
                ),
          priority: 8,
        });
        const on = modulesOn(config);
        sections.push({
          title: "Modules",
          lines: [on.length ? `On: ${on.join(", ")}` : "The core alone."],
          priority: 9,
        });
        const b = composeBrief(
          lens.view,
          sections,
          input.long ? LONG_BRIEF_WORDS : BRIEF_WORDS,
        );
        return {
          command: "brief",
          revision: v.st.revision,
          warnings: [],
          ...erased(b, (d) => gmMark(d.view, briefText(d))),
        } satisfies Success;
      }),
      { gm: input.gm },
    ),
).pipe(
  Command.withDescription(
    "Your brief: limits, now, the fight, the last recap, quests, threads and what happened, capped in words; --gm adds what the party does not know",
  ),
);

/** Every piece of text the view may see, as search reads it (redacted for a player view). */
const docsOf = (store: Store, v: Effect.Success<ReturnType<typeof viewed>>) =>
  Effect.gen(function* () {
    const { lens } = v;
    const gm = lens.kind === "gm";
    const docs: SearchDoc[] = [];
    const add = (d: SearchDoc) =>
      docs.push(
        gm
          ? d
          : {
              ...d,
              title: lens.redact(d.title),
              text: lens.redact(d.text),
              ...(d.id === undefined
                ? {}
                : { id: lens.redact(d.id, { bookkeeping: true }) }),
            },
      );
    const undone = undoneSeqs(v.events);
    const context = eventContext(v.events, v.claims);
    const story = {
      threads: v.threads,
      clues: v.clues,
      quests: v.quests,
      claims: v.claims,
    };
    const quests = questList(
      v.quests,
      lens,
      {
        claims: v.claims,
        engine: v.engine,
        calendar: v.calendar,
        clues: v.clues,
      },
      {},
    );
    const threads = threadList(lens, story, { all: true });
    // a player view searches only the entities it knows of, as scene and the sheets show them
    const log = sightLogOf(lens, {
      events: v.events,
      dice: v.dice,
      claims: v.claims,
    });
    const { known, nameOnly } = knownSets(
      {
        entities: standingAt(v.entities, v.calendar, v.engine.clock),
        events: v.events,
        log,
        context,
        claims: v.claims,
        also: [
          ...quests.flatMap((q) => [q.givenBy?.id ?? "", q.ownedBy?.id ?? ""]),
          ...threads.flatMap((t) => t.threadAbout.map((a) => a.id ?? "")),
        ],
      },
      lens,
    );
    const history = factHistory(v.events);
    const hide = hiddenFactions(v.config, v.entities);
    const named = (t: string) =>
      t === PARTY_KEY ? "the party" : lens.display(t).name;
    // a person's bonds, as the view believes them; a profile, the GM's alone
    const bondWords = (e: Entity) =>
      bondsIn(
        gm
          ? e.header.facts
          : seenBondFacts(log, e.header.id, believedFacts(e, [], history, [])),
        [],
        hide,
      )
        .map((b) => bondText(b, named))
        .join("; ");
    for (const e of v.entities.values()) {
      if (!known.has(e.header.id) || hide.has(e.header.id)) continue;
      const shown = lens.display(e.header.id);
      add({
        kind: "entity",
        ...(shown.id === undefined ? {} : { id: shown.id }),
        title: shown.name,
        // a neighbour no viewer has been to: its name, as scene shows it, and nothing more
        text: nameOnly.has(e.header.id)
          ? ""
          : [
              gm ? e.body : stripGmOnly(e.body),
              bondWords(e),
              ...(gm
                ? [
                    kv(e.header.facts),
                    kv(e.header.secret),
                    profileLine(e.header.profile, Number.POSITIVE_INFINITY),
                  ]
                : []),
            ].join(" "),
      });
    }
    // a fixed title: the command's name would be one more word a secret could not hold
    if (lens.kind === "gm")
      for (const e of v.events) {
        if (undone.has(e.seq)) continue;
        const s = eventFor(lens, e, context);
        if (s !== null)
          add({ kind: "history", id: `ev-${e.seq}`, title: "event", text: s });
      }
    else
      for (const h of seenHistory(log, lens))
        add({ kind: "history", id: h.id, title: "event", text: h.text });
    const holders = gm
      ? [...v.entities.values()]
          .filter(
            (e) => e.header.kind === "character" || e.header.kind === "npc",
          )
          .map((e) => e.header.id)
      : [];
    const claims = gm
      ? (yield* Effect.forEach(holders, (h) => store.knowledge(h))).flatMap(
          (k) => k.claims,
        )
      : // a player view's claims in an order the party perceives, never by claim id
        v.claims
          .filter((c) => lens.viewers.includes(c.holder) && !c.gmOnly)
          .sort(perceivedClaimOrder);
    for (const c of claims)
      if (c.state !== "forgotten" && c.asserts)
        add({
          kind: "knowledge",
          id: c.id,
          title: lens.display(c.holder).name,
          text: c.asserts,
        });
    for (const q of quests)
      add({
        kind: "quest",
        id: q.id,
        title: q.questTitle,
        text: [
          q.questGoal,
          q.questStakes ?? "",
          ...q.questSteps.map((s) => s.text),
          ...q.questClues,
          q.questOutcome ?? "",
        ].join(" "),
      });
    for (const t of threads)
      add({
        kind: "thread",
        id: t.threadId,
        title: t.threadText,
        text: [t.threadOutcome ?? "", ...t.threadClues].join(" "),
      });
    for (const c of (yield* clocksSeen(store, v.spec)).clocks)
      add({ kind: "clock", id: c.clockId, title: c.clockName, text: "" });
    for (const c of clueList(lens, story))
      add({
        kind: "clue",
        id: c.clueId,
        title: c.clueText,
        text: c.pointsTo ? c.pointsTo.name : "",
      });
    // play sessions: the title and recap are the party's, the GM recap the GM's alone
    for (const s of v.sessions)
      add({
        kind: "session",
        id: `s${s.no}`,
        title: `Session ${s.no}${s.title ? `: ${s.title}` : ""}`,
        text: [s.recap ?? "", ...(gm && s.gmRecap ? [s.gmRecap] : [])].join(
          " ",
        ),
      });
    for (const [id, t] of yield* tableFiles(store)) {
      if (!t.parse.ok) continue;
      if (!gm && (t.parse.table.gm || t.gmLogged)) continue;
      add({
        kind: "table",
        id,
        title: t.parse.table.name,
        text: gm ? t.text : stripForPlayer(t.text),
      });
    }
    for (const name of yield* store.listMarkdown("rules")) {
      const text = yield* store.read(`rules/${name}`);
      if (text !== null)
        add({
          kind: "rule",
          id: name.slice(0, -".md".length),
          title: name.slice(0, -".md".length),
          text: gm ? text : stripForPlayer(text),
        });
    }
    return docs;
  });

export const searchCommand = Command.make(
  "search",
  {
    text: Argument.String("text").pipe(
      Argument.withDescription(
        "The words to look for (each must start a word)",
      ),
    ),
    gm: gmFlag,
    for: forFlag,
    kind: Flag.String("kind").pipe(
      Flag.withDescription(`Only one kind: ${SEARCH_KINDS.join(", ")}`),
      Flag.optional,
    ),
    limit: Flag.Int("limit").pipe(
      Flag.withAlias("n"),
      Flag.withDescription("How many results (default 10, at most 50)"),
      Flag.optional,
    ),
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const kindText = opt(input.kind);
        const kind = SEARCH_KINDS.find((k) => k === kindText);
        if (kindText !== null && kind === undefined)
          return yield* bardoError(
            "USAGE",
            `--kind takes ${SEARCH_KINDS.join(", ")}.`,
          );
        if (input.text.length > MAX_SEARCH_TEXT)
          return yield* bardoError(
            "BAD_TEXT",
            `Search for at most ${MAX_SEARCH_TEXT} characters.`,
          );
        const store = yield* open;
        const v = yield* viewed(store, input);
        const docs = yield* docsOf(store, v);
        const limit = opt(input.limit);
        const hits = search(docs, input.text, {
          ...(kind ? { kind: kind as SearchKind } : {}),
          ...(limit === null ? {} : { limit }),
        });
        const data = { view: v.lens.view, searchHits: hits };
        return {
          command: "search",
          revision: v.st.revision,
          warnings: [],
          ...erased(data, (d) =>
            gmMark(
              d.view,
              d.searchHits.length
                ? d.searchHits
                    .map(
                      (h) =>
                        `${h.kind} ${h.id ?? "(unnamed)"}: ${h.hitTitle} [${h.hitMatched}]\n  ${h.hitSnippet}`,
                    )
                    .join("\n")
                : "Nothing found.",
            ),
          ),
        } satisfies Success;
      }),
      { gm: input.gm },
    ),
).pipe(
  Command.withDescription(
    "Search what the view may see: entities, history, knowledge, quests, threads, clues, tables and rules",
  ),
);
