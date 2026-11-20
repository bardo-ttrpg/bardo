import {
  type CheckInput,
  checkCampaign,
  decideAccept,
  defaultEngine,
  ERROR_CODES,
  historyView,
  PACK_PATH,
  parseEngine,
  plan,
  type SceneView,
  sceneView,
  sha256Hex,
  standingAt,
  TRACKED_FOLDERS,
  type WorldLineView,
} from "@bardo/core";
import { Effect } from "effect";
import { Command, Flag } from "effect/cli";
import { add } from "./commands/add.ts";
import { condition, counter } from "./commands/counter.ts";
import { fight } from "./commands/fight.ts";
import { init } from "./commands/init.ts";
import { learn } from "./commands/learn.ts";
import { move, travel } from "./commands/move.ts";
import { record } from "./commands/record.ts";
import { roll } from "./commands/roll.ts";
import { rules } from "./commands/rules.ts";
import {
  asFlag,
  bardo,
  gmFlag,
  gmMark,
  open,
  openWith,
  run,
  viewSpec,
} from "./commands/shared.ts";
import { time } from "./commands/time.ts";
import { undo } from "./commands/undo.ts";
import { world } from "./commands/world.ts";
import {
  loadWorld,
  placesOf,
  worldLinesAt,
  worldLineText,
} from "./commands/worldLines.ts";
import { BardoError, bardoError } from "./errors.ts";
import { lensOf, lensSource, viewLens } from "./lens.ts";
import type { Success } from "./output.ts";
import type { Store } from "./store.ts";

// ---- scene -----------------------------------------------------------------------------
const facts = (o: Record<string, unknown>) =>
  Object.entries(o)
    .map(
      ([k, v]) =>
        `${k}=${typeof v === "string" ? JSON.stringify(v) : String(v)}`,
    )
    .join(", ");

type SceneShown = SceneView & { readonly world?: readonly WorldLineView[] };
function sceneText(v: SceneShown): string {
  const ref = (r: { id?: string; name: string }) =>
    r.id && r.id !== r.name ? `${r.name} [${r.id}]` : r.name;
  const out: string[] = [];
  if (v.viewer !== null && v.sheet) {
    out.push(
      `Viewing as ${v.sheet.name} [${v.sheet.id}] (${v.view === "gm" ? "what they know; GM information" : "player-safe"}).`,
    );
    const f = facts({ ...v.sheet.facts, ...v.sheet.counters });
    if (f) out.push(`Sheet: ${f}`);
    if (v.sheet.carrying.length)
      out.push(`Carrying: ${v.sheet.carrying.map(ref).join(", ")}`);
  } else
    out.push(
      `${v.view === "gm" ? "GM view" : "Party view (player-safe)"}. Party: ${v.party.map((p) => `${p.name} [${p.id}]${p.at ? ` at ${p.at}` : " (nowhere)"}`).join(", ") || "none"}`,
    );
  if (!v.scenes.length)
    out.push("", "No scene: nobody in the party stands at a place yet.");
  for (const s of v.scenes) {
    out.push("");
    if (!s.place) {
      out.push("Nowhere: this character is not at a place.");
      continue;
    }
    out.push(`== ${ref(s.place)} ==`);
    if (s.place.text) out.push(s.place.text);
    if (s.place.gmText)
      out.push(`GM only: ${s.place.gmText.replace(/\s*\n\s*/g, " ")}`);
    if (s.place.secret) out.push(`Secret: ${facts(s.place.secret)}`);
    if (s.exits.length)
      out.push(
        `Exits: ${s.exits.map((x) => `${ref(x)}${x.minutes !== null ? ` (${x.minutes} min)` : ""}`).join(", ")}`,
      );
    for (const p of s.present) {
      out.push(
        `Here: ${ref(p)} (${p.kind})${p.text ? ` — ${p.text.replace(/\n+/g, " ")}` : ""}`,
      );
      if (p.gmText)
        out.push(`  GM only: ${p.gmText.replace(/\s*\n\s*/g, " ")}`);
      if (p.secret) out.push(`  Secret: ${facts(p.secret)}`);
    }
    if (s.things.length) out.push(`Things: ${s.things.map(ref).join(", ")}`);
  }
  if (v.world?.length) out.push("", ...v.world.map(worldLineText));
  if (v.knowledge) {
    out.push("", v.knowledge.length ? "Knows:" : "Knows nothing yet.");
    for (const k of v.knowledge)
      out.push(`- ${k.text}${k.distrusted ? " (doubted)" : ""} [${k.id}]`);
  }
  return gmMark(v.view, out.join("\n"));
}

const scene = Command.make("scene", { as: asFlag, gm: gmFlag }, (input) =>
  run(
    Effect.gen(function* () {
      const spec = yield* viewSpec(input);
      const store = yield* open;
      // The lens data is read first, then the state and the world, and only then is a view
      // refused: an unreadable file wins over a refusal, as in history.
      const read = yield* lensSource(store, spec, { gm: "log" });
      const st = yield* store.state;
      const clock = (parseEngine(st) ?? defaultEngine).clock;
      const w = yield* loadWorld(store, store.readRaw, { history: false });
      const { lens, config, entities, claims } = yield* lensOf(read);
      // NPCs stand where their routines put them now (world/whereabouts.ts).
      const standing = standingAt(entities, w.world.calendar, clock);
      const v = sceneView({ config, entities: standing, claims }, lens);
      const world = worldLinesAt(
        w,
        standing,
        placesOf(
          spec.kind === "character" ? [spec.id] : config.party,
          standing,
        ),
        clock,
        lens,
      );
      return {
        command: "scene",
        revision: st.revision,
        data: world.length ? { ...v, world } : v,
        warnings: w.warnings,
        text: "",
        render: (d) => sceneText(d as SceneShown),
      } satisfies Success;
    }),
    { gm: input.gm },
  ),
).pipe(
  Command.withDescription(
    "Show where the party is, as the party knows it; --as <character> for one character, --gm for everything",
  ),
);

// ---- check -----------------------------------------------------------------------------
const loadCheckInput = (store: Store) =>
  Effect.gen(function* () {
    const configText = yield* store.read("bardo.json");
    const files: CheckInput["files"][number][] = [];
    for (const folder of TRACKED_FOLDERS)
      for (const name of yield* store.listMarkdown(folder)) {
        const rel = `${folder}/${name}`;
        const text = yield* store.read(rel);
        if (text !== null)
          files.push({ path: rel, text, hash: sha256Hex(text) });
      }
    if (configText !== null)
      files.push({
        path: "bardo.json",
        text: configText,
        hash: sha256Hex(configText),
      });
    const { events, dice } = yield* store.logs;
    const packText = yield* store.read(PACK_PATH);
    return { configText, files, events, dice, packText } satisfies CheckInput;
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

/**
 * check --fix: repairs a torn last log line, records a repair event, removes takeover guards
 * whose takers are gone, then checks.
 */
const fixLogs = Effect.gen(function* () {
  const store = yield* open;
  const damage = yield* store.logDamage;
  let repaired: { path: string; line: number; archive: string }[] = [];
  let revision = (yield* store.state).revision;
  if (damage.length) {
    const r = yield* store.commit(
      () =>
        plan({
          command: "repair",
          summary: `Repaired the torn last line of ${repaired.map((d) => d.path).join(" and ")}`,
          data: { repaired },
          undoable: false,
          output: null,
        }),
      (token) =>
        store.repairLogs(token).pipe(
          Effect.tap((done) =>
            Effect.sync(() => {
              repaired = done;
            }),
          ),
          Effect.asVoid,
        ),
    );
    revision = r.seq;
  }
  const cleared = yield* store.clearGuards;
  const report = checkCampaign(yield* loadCheckInput(store));
  type Fixed = Pick<typeof report, "errors" | "warnings" | "counts"> & {
    repaired: typeof repaired;
    cleared: typeof cleared;
  };
  const lines = (d: Fixed) => [
    ...(d.repaired.length
      ? d.repaired.map(
          (x) =>
            `Repaired line ${x.line} of ${x.path}; the damaged bytes are in ${x.archive}.`,
        )
      : ["Nothing to repair."]),
    ...(d.cleared.length
      ? [
          `Removed ${d.cleared.length} leftover lock guard(s) whose command is gone.`,
        ]
      : []),
    ...reportLines(d),
  ];
  return {
    command: "check",
    revision,
    data: {
      errors: report.errors,
      warnings: report.warnings,
      counts: report.counts,
      repaired,
      cleared,
    },
    warnings: [],
    text: "",
    render: (d) => lines(d as Fixed).join("\n"),
    // Like a plain check: errors that remain exit 2 (review r5 P2).
    ...(report.errors.length > 0 ? { exitCode: 2 } : {}),
  } satisfies Success;
});

const check = Command.make(
  "check",
  {
    accept: Flag.Boolean("accept").pipe(
      Flag.withDescription("Adopt hand edits once there are no errors"),
      Flag.withDefault(false),
    ),
    fix: Flag.Boolean("fix").pipe(
      Flag.withDescription(
        "Repair a torn last line of the event or dice log (the bytes are kept in .bardo/damaged/)",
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
        // check --gm is the GM's repair view: real paths and names, marked like any --gm
        // output (review m2 r3 F6).
        const gmView = (s: Success): Success => {
          if (!input.gm) return s;
          const { render } = s;
          return {
            ...s,
            data: { ...(s.data as object), view: "gm" },
            text: gmMark("gm", s.text),
            ...(render ? { render: (d) => gmMark("gm", render(d)) } : {}),
          };
        };
        if (input.fix && input.accept)
          return yield* bardoError(
            "USAGE",
            "Run check --fix and check --accept one at a time.",
          );
        if (input.fix) return gmView(yield* fixLogs);
        // A plain check changes nothing, so it does not replay a journal a crash left: it
        // reports it with everything else. --accept changes the campaign, so it replays first.
        const store = yield* openWith(input.accept);
        const pending = input.accept ? null : yield* store.journalIssue;
        const found = checkCampaign(yield* loadCheckInput(store));
        const report = pending
          ? { ...found, errors: [pending, ...found.errors] }
          : found;
        const lines = reportLines(report);
        const data = {
          errors: report.errors,
          warnings: report.warnings,
          counts: report.counts,
        };
        if (pending) {
          const shown = gmView({
            command: "check",
            revision: 0,
            data,
            warnings: [],
            text: lines.join("\n"),
          });
          return yield* new BardoError({
            code: "PENDING_RECOVERY",
            message: ERROR_CODES.PENDING_RECOVERY[1],
            hint: pending.message,
            report: { command: "check", data: shown.data, text: shown.text },
          });
        }
        if (!input.accept) {
          const st = yield* store.state;
          return gmView({
            command: "check",
            revision: st.revision,
            data,
            warnings: [],
            text: "",
            render: (d) => reportLines(d as typeof data).join("\n"),
            // Errors exit 2 (warnings alone exit 0), so agents can rely on the exit code.
            ...(report.errors.length > 0 ? { exitCode: 2 } : {}),
          } satisfies Success);
        }
        const r = yield* store.commit((ctx) => decideAccept(report, ctx));
        return gmView({
          command: "check",
          revision: r.seq,
          data: { ...data, accepted: report.handEdits.map((h) => h.path) },
          warnings: [],
          text: "",
          render: (d) =>
            `${reportLines(d as typeof data).join("\n")}\nAccepted ${(d as { accepted: string[] }).accepted.length} hand-edited file(s).`,
        } satisfies Success);
      }),
      { tolerant: true, gm: input.gm },
    ),
).pipe(
  Command.withDescription(
    "Check the campaign; --accept adopts hand edits; --gm shows real paths for repairs",
  ),
);

// ---- history ---------------------------------------------------------------------------
const history = Command.make(
  "history",
  {
    limit: Flag.Int("limit").pipe(
      Flag.withAlias("n"),
      Flag.withDescription("How many entries (default 20)"),
      Flag.withDefault(20),
    ),
    rolls: Flag.Boolean("rolls").pipe(
      Flag.withDescription("List rolls instead of events"),
      Flag.withDefault(false),
    ),
    as: asFlag,
    gm: gmFlag,
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const spec = yield* viewSpec(input);
        const store = yield* open;
        const { events, dice } = yield* store.logs;
        const st = yield* store.state;
        const limit = Math.max(1, Math.min(input.limit, 1000));
        const { lens } = yield* viewLens(store, spec, "fail-closed", {
          gm: "config",
        });
        const { data: v, warnings: flagged } = historyView(
          events.lines,
          dice.lines,
          { limit, rolls: input.rolls, lens },
        );
        type HistoryData = typeof v;
        const bodyOf = (v: HistoryData) =>
          "rolls" in v
            ? v.rolls
                .map(
                  (r) =>
                    `${r.id} ${r.who ?? "GM"} ${r.expr} = ${r.total}${r.reason ? ` (${r.reason})` : " (no reason)"}${r.voided ? " [voided]" : ""}${r.rerollOf ? ` [re-roll of ${r.rerollOf}]` : ""}`,
                )
                .join("\n") || "No rolls yet."
            : v.events
                .map(
                  (e) =>
                    `${e.seq} ${e.command}: ${e.summary}${e.undone ? " [undone]" : ""}${e.rerollOf ? ` [REROLL of ${e.rerollOf}]` : ""}`,
                )
                .join("\n") || "No events yet.";
        // A line that does not parse is reported, never silently left out.
        const badLines = (
          bad: readonly number[],
          path: string,
          what: string,
        ) =>
          bad.length
            ? [
                {
                  code: "BAD_LOG",
                  message: `Line(s) ${bad.join(", ")} of the ${what} log do not parse and are not shown. Run bardo check (check --fix repairs a torn last line).`,
                  path,
                },
              ]
            : [];
        const warnings = [
          ...flagged,
          ...badLines(events.bad, ".bardo/events.jsonl", "event"),
          ...badLines(dice.bad, ".bardo/dice.jsonl", "dice"),
        ];
        return {
          command: "history",
          revision: st.revision,
          data: v,
          warnings,
          text: "",
          render: (d) => gmMark(v.view, bodyOf(d as HistoryData)),
        } satisfies Success;
      }),
      { gm: input.gm },
    ),
).pipe(
  Command.withDescription(
    "Show what happened, newest last, as the party knows it; --as <character>, --gm; --rolls lists the dice log",
  ),
);

export const command = bardo.pipe(
  Command.withSubcommands([
    init,
    add,
    scene,
    roll,
    rules,
    time,
    move,
    travel,
    fight,
    counter,
    condition,
    record,
    learn,
    check,
    history,
    undo,
    world,
  ]),
);
