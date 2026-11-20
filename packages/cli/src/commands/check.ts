// bardo check [--accept | --fix] [--gm].
import {
  type CheckInput,
  checkCampaign,
  decideAccept,
  ERROR_CODES,
  PACK_PATH,
  plan,
  sha256Hex,
  TRACKED_FOLDERS,
} from "@bardo/core";
import { Effect } from "effect";
import { Command, Flag } from "effect/cli";
import { BardoError, bardoError } from "../errors.ts";
import type { Success } from "../output.ts";
import type { Store } from "../store.ts";
import { gmMark, open, openWith, run } from "./shared.ts";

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

export const check = Command.make(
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
