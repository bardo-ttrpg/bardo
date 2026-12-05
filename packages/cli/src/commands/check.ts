import {
  ATLAS_PATH,
  beliefWithoutTruthWarnings,
  type CheckedText,
  type CheckInput,
  type CheckReport,
  CLUES_DIR,
  type Claim,
  checkCampaign,
  clockWarnings,
  decideAccept,
  defaultEngine,
  type Entity,
  ERROR_CODES,
  type EventLine,
  eventContext,
  GM_TABLE,
  isCurrentGuide,
  isModuleOn,
  isRecord,
  itemWarnings,
  knowledgePath,
  knownEntities,
  lastSeq,
  lastTouches,
  limitsNotices,
  lineWarnings,
  MAX_CLAIMS_PER_HOLDER,
  MAX_KNOWLEDGE_FILE_BYTES,
  minutesPerDay,
  modulesOn,
  NOTES_HEADING,
  openMainQuest,
  PACK_PATH,
  PLAY_SESSIONS_DIR,
  parseAtlas,
  parseClue,
  parseConfig,
  parseDiceLine,
  parseEngine,
  parseEventLine,
  parseLog,
  parsePlaySession,
  parseQuests,
  parseThread,
  plan,
  profileWarnings,
  QUESTS_PATH,
  questIssues,
  SESSION_ZERO_PATH,
  type StoryParse,
  seenSince,
  seenStalls,
  sessionZeroIssues,
  setupRecordIssues,
  standingAt,
  stateEditedAt,
  THREADS_DIR,
  TRACKED_FOLDERS,
  storyIssues as threadIssues,
  UNDO_KEEP,
  type UndoBlob,
  undoneSeqs,
  type Warning,
} from "@bardo/core";
import { Effect } from "effect";
import { Command, Flag } from "effect/cli";
import { type BardoError, bardoError, ReportedError } from "../errors.ts";
import { sha256Hex } from "../hash.ts";
import { viewLens } from "../lens.ts";
import { erased, type Success } from "../output.ts";
import type { RepairedLog, Store } from "../store.ts";
import { GUIDE_PATH, guideBody, readGuideFile } from "../templates/guide.ts";
import { limitsOfCampaign } from "./safety.ts";
import {
  calendarOf,
  gmMark,
  open,
  openUnrecovered,
  partySeen,
  partySightLog,
  run,
} from "./shared.ts";

/**
 * check's report: checkCampaign over what can be read, with errors first for what makes every
 * changing command refuse: Bardo's own .bardo files (a link, a hard-linked log), a log over its
 * ceiling, a folder linked out of the campaign. Their messages name only Bardo's own folders
 * and files, never what lies outside. When a folder or a log could not be read, the party view
 * also lacks the protections they carry, so the party report holds those errors alone.
 */
const campaignReport = (store: Store, gm: boolean) =>
  Effect.gen(function* (): Effect.fn.Return<CheckReport, BardoError> {
    const refused: { code: string; message: string }[] = [];
    const note = (e: BardoError) => {
      if (!refused.some((r) => r.message === e.message))
        refused.push({ code: e.code, message: e.message });
    };
    const configText = yield* store.read("bardo.json");
    const files: CheckInput["files"][number][] = [];
    for (const folder of TRACKED_FOLDERS) {
      const listed = yield* Effect.result(store.listMarkdown(folder));
      if (listed._tag === "Failure") {
        if (listed.failure.code !== "BAD_FILE") return yield* listed.failure;
        note(listed.failure);
        continue;
      }
      for (const name of listed.success) {
        const rel = `${folder}/${name}`;
        const text = yield* store.read(rel);
        if (text !== null)
          files.push({ path: rel, text, hash: sha256Hex(text) });
      }
    }
    if (configText !== null)
      files.push({
        path: "bardo.json",
        text: configText,
        hash: sha256Hex(configText),
      });
    const logs = yield* Effect.result(store.logs);
    if (logs._tag === "Failure") {
      if (logs.failure.code !== "BAD_FILE") return yield* logs.failure;
      note(logs.failure);
    }
    if (refused.length && !gm)
      return {
        errors: refused,
        warnings: [],
        counts: {},
        handEdits: [],
        gmTablePaths: [],
      };
    for (const e of yield* store.ownFileProblems) note(e);
    const { events, dice } =
      logs._tag === "Success"
        ? logs.success
        : {
            events: parseLog("", parseEventLine),
            dice: parseLog("", parseDiceLine),
          };
    const packText = yield* store.read(PACK_PATH);
    const report = checkCampaign({
      configText,
      files,
      events,
      dice,
      packText,
      gm,
      ...(gm ? {} : { seen: yield* partySeen(store) }),
    } satisfies CheckInput);
    const story = yield* storyIssues(store, files, gm);
    const state = yield* stateIssues(store, events.lines);
    return {
      ...report,
      counts: gm ? report.counts : yield* partyCounts(store, report.counts),
      errors: [...refused, ...report.errors, ...story.errors],
      warnings: [
        ...report.warnings,
        ...story.warnings,
        ...state,
        ...(yield* guideIssues(store, configText)),
      ],
    };
  });

/** How many of the latest events' undo images check reads for STATE_EDITED: each may be large. */
const STATE_CHECK_EVENTS = 25;

/**
 * STATE_EDITED when .bardo/state.json changed outside Bardo, as the undo images of the latest
 * STATE_CHECK_EVENTS events show it (stateEditedAt): what makes undo refuse, and what
 * INTERNAL_STATE's hint sends the agent here to find (review m10-fixes-5 P3-2). None while a
 * stopped command's journal waits (PENDING_RECOVERY), whose state the next command rewrites.
 */
const stateIssues = (store: Store, events: readonly EventLine[]) =>
  Effect.gen(function* () {
    // a stopped command's journal is not yet in the log: its state is Bardo's, not a hand edit
    if ((yield* store.journalIssue) !== null) return [];
    const st = yield* Effect.result(store.state);
    const engine = st._tag === "Success" ? parseEngine(st.success) : null;
    if (engine === null || events.length === 0) return [];
    const last = lastSeq(events);
    const read = new Map<number, UndoBlob | null>();
    for (const e of events) {
      const seq = e.undoes ?? e.seq;
      if (
        seq <= last - Math.min(UNDO_KEEP, STATE_CHECK_EVENTS) ||
        read.has(seq)
      )
        continue;
      const blob = yield* Effect.result(store.undoBlob(seq));
      read.set(seq, blob._tag === "Success" ? blob.success : null);
    }
    const at = stateEditedAt(events, (seq) => read.get(seq) ?? null, engine);
    return at === null
      ? []
      : [
          {
            code: "STATE_EDITED",
            message: `This file was changed outside Bardo ${at.before === null ? "after the last event" : `before event ${at.before}`}: it is not the state the event log says Bardo left. Put back what was there (from a copy or version control); until then undo may refuse (UNDO_CONFLICT), and a command may refuse with INTERNAL_STATE.`,
            path: ".bardo/state.json",
          },
        ];
  });

/**
 * The counts a player view of check prints: the entities the party knows of and the claims its
 * members hold, never how many there are in all, which a hidden add or an NPC's knowledge would
 * move (review m10, noninterference). Without a party lens neither count is shown.
 */
const partyCounts = (store: Store, counts: CheckReport["counts"]) => {
  const { entities: _all, claims: _held, ...rest } = counts;
  // check reports a campaign that does not read: then neither count is shown
  return Effect.result(knownCounts(store)).pipe(
    Effect.map((r) =>
      r._tag === "Success" && r.success ? { ...r.success, ...rest } : rest,
    ),
  );
};

const knownCounts = (store: Store) =>
  Effect.gen(function* () {
    const party = yield* viewLens(store, { kind: "party" }, "optional");
    const logs = yield* Effect.result(store.logs);
    if (party === null || logs._tag === "Failure") return null;
    const { clock } = parseEngine(yield* store.state) ?? defaultEngine;
    const { calendar } = yield* calendarOf(store);
    const claims = (party.claims as readonly Claim[]).filter(
      (c) => party.lens.viewers.includes(c.holder) && !c.gmOnly,
    );
    const events = logs.success.events.lines;
    const known = knownEntities(
      {
        entities: standingAt(party.entities, calendar, clock),
        events,
        context: eventContext(events, claims),
        claims,
      },
      party.lens,
    );
    return { entities: known.size, claims: claims.length };
  });

/**
 * A guide Bardo wrote for other modules than the ones on now (a command stopped before it wrote
 * AGENTS.md again, or it was left because of hand edits), or none at all: GUIDE_STALE.
 */
const guideIssues = (store: Store, configText: string | null) =>
  Effect.gen(function* () {
    const c = configText === null ? null : parseConfig(configText);
    const text = yield* store.readRaw(GUIDE_PATH);
    if (!c?.ok) return [];
    if (text === null)
      return [
        {
          code: "GUIDE_STALE",
          message: `${GUIDE_PATH} is missing, so the agent has no guide for this campaign: run bardo check --fix or bardo guide --write.`,
          path: GUIDE_PATH,
        },
      ];
    const g = readGuideFile(text);
    const was = g.modules;
    const now = modulesOn(c.config);
    if (was === null) return [];
    const same = was.join(",") === now.join(",");
    if (same && isCurrentGuide(g, now, guideBody(c.config.name, now)))
      return [];
    const why = same
      ? "was written by an older Bardo (or for another campaign name), so it lacks what this Bardo's guide says"
      : `was written for ${was.length ? was.join(", ") : "the core only"}, but ${now.length ? now.join(", ") : "no module"} ${now.length === 1 ? "is" : "are"} on now`;
    // check --fix and guide --write leave a hand-edited guide as it is, so only --force fixes it
    const fix = g.intact
      ? same
        ? `: run bardo check --fix or bardo guide --write, which keep ${NOTES_HEADING}`
        : ": run bardo guide --write"
      : `, and it has hand edits outside ${NOTES_HEADING}, so Bardo leaves it as it is: move them under ${NOTES_HEADING} and run bardo guide --write, or run bardo guide --write --force, which keeps ${NOTES_HEADING} and saves a copy of the old file in .bardo/`;
    return [
      {
        code: "GUIDE_STALE",
        message: `${GUIDE_PATH} ${why}${fix}.`,
        path: GUIDE_PATH,
      },
    ];
  });

/**
 * check's story issues, from what can be read: session zero (sessionZeroIssues: its phase comes
 * from the log) and the quests (questIssues; none when the quests, the config or the entities
 * cannot be read, which checkCampaign reports). The party view leaves out every issue about a
 * secret quest, so its count gives none away.
 */
const storyIssues = (store: Store, files: CheckInput["files"], gm: boolean) =>
  Effect.gen(function* () {
    const text = (path: string) =>
      files.find((f) => f.path === path)?.text ?? null;
    const questsText = text(QUESTS_PATH);
    const parsed = questsText === null ? null : parseQuests(questsText);
    const quests = parsed?.ok ? parsed.quests : [];
    const gate = yield* Effect.result(store.setupWorld);
    const phase = gate._tag === "Success" ? gate.success.phase : "legacy";
    const records =
      gate._tag === "Success"
        ? setupRecordIssues(
            gate.success.logPhase,
            gate.success.mirror,
            gate.success.revision,
            lastSeq(gate.success.events),
          )
        : [];
    const zero = sessionZeroIssues(
      phase,
      text(SESSION_ZERO_PATH),
      openMainQuest(quests) !== null,
    );
    const none = {
      errors: [...records, ...zero.errors],
      warnings: zero.warnings,
    };
    if (parsed !== null && !parsed.ok) return none;
    const loaded = yield* Effect.result(
      Effect.gen(function* () {
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const st = yield* store.state;
        const { calendar } = yield* calendarOf(store);
        const { events } = yield* store.logs;
        return { config, map, st, calendar, events };
      }),
    );
    if (loaded._tag === "Failure") return none;
    const { config, map, st, calendar, events } = loaded.success;
    // a player view counts only the events it sees, from the latest of them that touched the
    // quest or thread: a hidden one neither moves a stall count nor starts one
    // the party's from its sight log alone (playerView/stall.ts)
    const stalls = gm ? null : seenStalls(yield* partySightLog(store));
    const eventsSince =
      stalls?.eventsSince ?? seenSince(events.lines, () => true);
    const touched = stalls ?? lastTouches(events.lines, () => true);
    const issues = questIssues(quests, {
      setUp: phase !== "setup",
      eventsSince,
      touched: touched.quest,
      engine: parseEngine(st) ?? defaultEngine,
      calendar,
      config,
      entities: map,
    })
      .filter((i) => gm || !i.secret)
      .map(({ code, message, path }) => ({ code, message, path }));
    const parsedFiles = <T>(
      folder: string,
      parse: (t: string) => StoryParse<T>,
    ) =>
      files.flatMap((f) => {
        if (!f.path.startsWith(`${folder}/`)) return [];
        const p = parse(f.text);
        return p.ok ? [p.value] : [];
      });
    const story = threadIssues({
      threads: parsedFiles(THREADS_DIR, parseThread),
      clues: parsedFiles(CLUES_DIR, parseClue),
      quests,
      entities: map,
      eventsSince,
      touched: touched.thread,
      engine: parseEngine(st) ?? defaultEngine,
      calendar,
    })
      .filter((i) => gm || !i.secret)
      .map(({ code, message, path }) => ({ code, message, path }));
    // the GM's alone: whether an entity has a fact is the truth's
    const beliefs: Warning[] = [];
    if (gm)
      for (const e of map.values()) {
        if (e.header.kind !== "character" && e.header.kind !== "npc") continue;
        const k = yield* Effect.result(store.knowledge(e.header.id));
        if (k._tag === "Success") {
          beliefs.push(
            ...beliefWithoutTruthWarnings(e.header.id, k.success.claims, map),
          );
          // a full file learns nothing more of what it witnesses (round 3 F-2): the GM's alone
          if (
            k.success.claims.length >= MAX_CLAIMS_PER_HOLDER ||
            Buffer.byteLength(k.success.text ?? "", "utf8") >=
              MAX_KNOWLEDGE_FILE_BYTES - 1024
          )
            beliefs.push({
              code: "KNOWLEDGE_FULL",
              message: `${e.header.id}'s knowledge file is full: what they witness is no longer written. Have them forget what no longer matters (bardo learn ${e.header.id} --forget <claim>), or trim knowledge/${e.header.id}.md by hand and run bardo check --accept.`,
              path: knowledgePath(e.header.id),
            });
        }
      }
    if (gm) {
      beliefs.push(...profileWarnings(map, events.lines));
      if (isModuleOn(config, "items")) beliefs.push(...itemWarnings(map));
      // a secret place hides even with the exploration module off, and only it discovers one
      if (!isModuleOn(config, "exploration"))
        for (const e of map.values())
          if (e.header.kind === "place" && e.header.hidden === true)
            beliefs.push({
              code: "SECRET_PLACE_OFF",
              message: `${e.header.id} is a secret place (hidden: true) while the exploration module is off: no party character can reach or discover it. Switch the module on (bardo module on exploration), or remove the line.`,
              path: e.path,
            });
      // a deep world's polities own goal clocks as factions do
      const atlasText = yield* store.readRaw(ATLAS_PATH);
      const atlas = atlasText === null ? null : parseAtlas(atlasText);
      const atlasPolities = atlas?.ok
        ? atlas.doc.polities.map((p) => p.id)
        : [];
      beliefs.push(
        ...clockWarnings(parseEngine(st) ?? defaultEngine, {
          events: events.lines,
          quests,
          threads: parsedFiles(THREADS_DIR, parseThread),
          entities: map,
          minutesPerDay: minutesPerDay(calendar),
          polities: atlasPolities,
        }),
      );
    }
    const safety = yield* safetyIssues(store, files, events.lines, map, gm);
    return {
      errors: [...records, ...zero.errors],
      warnings: [...zero.warnings, ...safety, ...issues, ...story, ...beliefs],
    };
  });

/**
 * The limits' notices (any view: the limits are the table's), and for the GM the safety net: the
 * records, recaps, threads, clues and entity prose that hold a word of a line. It only warns.
 */
const safetyIssues = (
  store: Store,
  files: CheckInput["files"],
  events: readonly EventLine[],
  entities: ReadonlyMap<string, Entity>,
  gm: boolean,
) =>
  Effect.gen(function* () {
    const now = yield* Effect.result(limitsOfCampaign(store));
    if (now._tag === "Failure") return [];
    const out = [...limitsNotices(now.success)];
    if (!gm) return out;
    const texts: CheckedText[] = [];
    const undone = undoneSeqs(events);
    for (const e of events)
      if (
        e.command === "record" &&
        e.undoes === null &&
        !undone.has(e.seq) &&
        typeof e.data.text === "string"
      )
        texts.push({ what: `The record of event ${e.seq}`, text: e.data.text });
    for (const f of files) {
      if (f.path.startsWith(`${PLAY_SESSIONS_DIR}/`)) {
        const p = parsePlaySession(f.text);
        if (!p.ok) continue;
        for (const t of [p.value.recap, p.value.gmRecap])
          if (t !== null)
            texts.push({
              what: `Session ${p.value.no}'s recap`,
              text: t,
              path: f.path,
            });
      } else if (f.path.startsWith(`${THREADS_DIR}/`)) {
        const p = parseThread(f.text);
        if (p.ok)
          texts.push({
            what: `Thread ${p.value.id}`,
            text: [p.value.text, p.value.outcome ?? ""].join("\n"),
            path: f.path,
          });
      } else if (f.path.startsWith(`${CLUES_DIR}/`)) {
        const p = parseClue(f.text);
        if (p.ok)
          texts.push({
            what: `Clue ${p.value.id}`,
            text: p.value.text,
            path: f.path,
          });
      }
    }
    for (const e of entities.values())
      if (e.body.trim() !== "")
        texts.push({
          what: `${e.header.name} [${e.header.id}]'s prose`,
          text: e.body,
          path: e.path,
        });
    out.push(...lineWarnings(now.success.limits, texts));
    return out;
  });

const reportLines = (
  report: Pick<
    ReturnType<typeof checkCampaign>,
    "errors" | "warnings" | "counts"
  >,
) => [
  `check: ${report.errors.length} error(s), ${report.warnings.length} warning(s). ${Object.entries(
    report.counts,
  )
    .map(([k, v]) => `${k} ${v}`)
    .join(", ")}`,
  ...report.errors.map(
    (e) => `error ${e.code}: ${e.message}${e.path ? ` (${e.path})` : ""}`,
  ),
  ...report.warnings.map(
    (w) => `warning ${w.code}: ${w.message}${w.path ? ` (${w.path})` : ""}`,
  ),
];

const fixLogs = (gm: boolean) =>
  Effect.gen(function* () {
    // a torn line is repaired before a stopped command is finished, whose lines would bury it
    // (commitRepairing does both, in that order, #73); with nothing to repair, finish it now
    const store = yield* openUnrecovered;
    const damage = yield* store.logDamage;
    if (!damage.length) yield* store.recover;
    let repaired: readonly RepairedLog[] = [];
    let revision = (yield* store.state).revision;
    if (damage.length) {
      const r = yield* store.commitRepairing((_ctx, done) =>
        plan({
          command: "repair",
          summary: `Repaired the torn last line of ${done.map((d) => d.path).join(" and ")}`,
          data: { repaired: done },
          undoable: false,
          output: null,
        }),
      );
      repaired = r.repaired;
      revision = r.committed.seq;
    }
    const up = yield* store.upgrade;
    const upgraded = !("noop" in up);
    if (!("noop" in up)) revision = up.seq;
    const guide = yield* store.repairGuide;
    const written = guide !== null && "kept" in guide ? guide : null;
    const cleared = yield* store.clearGuards;
    const report = yield* campaignReport(store, gm);
    type Fixed = Pick<typeof report, "errors" | "warnings" | "counts"> & {
      repaired: typeof repaired;
      cleared: typeof cleared;
      upgraded: boolean;
      guideWritten: boolean;
      /** When it wrote AGENTS.md: whether there were notes under ## Your notes to carry over. */
      notesKept?: boolean;
    };
    const lines = (d: Fixed) => [
      ...(d.repaired.length
        ? d.repaired.map(
            (x) =>
              `Repaired line ${x.line} of ${x.path}; the damaged bytes are in ${x.archive}.`,
          )
        : d.upgraded || d.guideWritten || d.cleared.length
          ? []
          : ["Nothing to repair."]),
      ...(d.upgraded
        ? [
            "Upgraded the campaign to format 2: every module it had stays on (bardo module lists them).",
          ]
        : []),
      ...(d.guideWritten
        ? [
            `Wrote AGENTS.md again for the modules that are on; ${d.notesKept === true ? `your notes under ${NOTES_HEADING} are kept` : `there were no notes under ${NOTES_HEADING} to carry over`}.`,
          ]
        : []),
      ...(d.cleared.length
        ? [
            `Removed ${d.cleared.length} leftover lock guard(s) whose command is gone.`,
          ]
        : []),
      ...reportLines(d),
    ];
    const data: Fixed = {
      errors: report.errors,
      warnings: report.warnings,
      counts: report.counts,
      repaired,
      cleared,
      upgraded,
      guideWritten: written !== null,
      ...(written === null ? {} : { notesKept: written.notesKept }),
    };
    return {
      command: "check",
      revision,
      warnings: guide !== null && !("kept" in guide) ? [guide] : [],
      ...erased(data, (d) => lines(d).join("\n")),
      ...(report.errors.length > 0 ? { exitCode: 2 } : {}),
    } satisfies Success;
  });

export const check = Command.make(
  "check",
  {
    accept: Flag.Boolean("accept").pipe(
      Flag.withDescription("Adopt hand edits once there are no errors"),
      Flag.withDefault(false),
    ),
    fix: Flag.Boolean("fix").pipe(
      Flag.withDescription(
        "Repair a torn last line of the event or dice log (the bytes are kept in .bardo/damaged/), upgrade an old campaign, and write AGENTS.md again when it is behind the modules or an older Bardo wrote it",
      ),
      Flag.withDefault(false),
    ),
    gm: Flag.Boolean("gm").pipe(
      Flag.withDescription(
        "GM repair view: real file paths and names (never show it to the player)",
      ),
      Flag.withDefault(false),
    ),
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const gmData = (d: unknown) =>
          input.gm ? { ...(isRecord(d) ? d : {}), view: "gm" } : d;
        const gmText = (text: string) => (input.gm ? gmMark("gm", text) : text);
        const gmView = (s: Success): Success =>
          s.render === undefined
            ? { ...s, data: gmData(s.data), text: gmText(s.text) }
            : {
                ...s,
                data: gmData(s.data),
                render: (d) => gmText(s.render(d)),
              };
        if (input.fix && input.accept)
          return yield* bardoError(
            "USAGE",
            "Run check --fix and check --accept one at a time.",
          );
        if (input.fix) return gmView(yield* fixLogs(input.gm));
        const store = yield* input.accept ? open : openUnrecovered;
        // under the lock: a command committing while check reads would look like damage (#74)
        const { pending, found } = yield* store.locked(
          Effect.gen(function* () {
            const pending = input.accept ? null : yield* store.journalIssue;
            const found = yield* campaignReport(store, input.gm);
            return { pending, found };
          }),
        );
        // a stopped command's files are half written until the next command finishes them: what
        // check would find in them (events missing, hand edits) is that, not damage to repair (#74)
        // A damaged journal the next command cannot finish is the person's to fix, with the rest.
        const report =
          pending === null
            ? found
            : pending.code === "PENDING_RECOVERY"
              ? { ...found, errors: [pending], warnings: [] }
              : {
                  ...found,
                  // the stopped command explains the log being behind: restoring a backup would
                  // lose what it wrote (PR #87 review)
                  errors: [
                    pending,
                    ...found.errors.filter(
                      (e) => e.code !== "LOG_BEHIND_STATE",
                    ),
                  ],
                };
        const lines = reportLines(report);
        const data = {
          errors: report.errors,
          warnings: report.warnings,
          counts: report.counts,
        };
        if (pending) {
          return yield* new ReportedError(
            {
              code: "PENDING_RECOVERY",
              message: ERROR_CODES.PENDING_RECOVERY[1],
              hint: pending.message,
            },
            {
              command: "check",
              data: gmData(data),
              text: gmText(lines.join("\n")),
            },
          );
        }
        if (!input.accept) {
          const st = yield* store.state;
          return gmView({
            command: "check",
            revision: st.revision,
            warnings: [],
            ...erased(data, (d) => reportLines(d).join("\n")),
            ...(report.errors.length > 0 ? { exitCode: 2 } : {}),
          } satisfies Success);
        }
        const r = yield* store.commit((ctx) => decideAccept(report, ctx));
        return gmView({
          command: "check",
          revision: r.seq,
          warnings: [],
          ...erased(
            {
              ...data,
              accepted: report.handEdits.map((h) =>
                !input.gm && report.gmTablePaths.includes(h.path)
                  ? GM_TABLE
                  : h.path,
              ),
            },
            (d) =>
              `${reportLines(d).join("\n")}\nAccepted ${d.accepted.length} hand-edited file(s).`,
          ),
        } satisfies Success);
      }),
      { tolerant: true, gm: input.gm },
    ),
).pipe(
  Command.withDescription(
    "Check the campaign; --accept adopts hand edits; --gm shows real paths for repairs",
  ),
);
