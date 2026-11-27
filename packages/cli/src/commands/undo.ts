import {
  decideUndo,
  defaultEngine,
  gmLoggedTables,
  isGmTableText,
  parseEngine,
  standingAt,
  type UndoView,
  undoTarget,
  undoView,
} from "@bardo/core";
import { Effect } from "effect";
import { Command } from "effect/cli";
import { sha256Hex } from "../hash.ts";
import { viewLens } from "../lens.ts";
import { erased, type Success } from "../output.ts";
import {
  calendarOf,
  gmMark,
  gmReplyFlag,
  open,
  partyShows,
  run,
} from "./shared.ts";

const undoText = (d: UndoView) =>
  `Undid event ${d.undid} (${d.command === null ? "an event hidden from the party" : `${d.command}${d.summary === null ? ", hidden from the party" : `: ${d.summary}`}`}).${d.files.length ? ` Restored: ${d.files.map((f) => f.name).join(", ")}.` : ""}${d.voided.length ? ` Voided: ${d.voided.join(", ")}.` : ""}`;

export const undo = Command.make("undo", { gmReply: gmReplyFlag }, (input) =>
  run(
    Effect.gen(function* () {
      const store = yield* open;
      const prior = new Map<string, string | null>();
      const r = yield* store.commit((ctx) =>
        Effect.gen(function* () {
          const { events } = yield* store.logs;
          const target = undoTarget(events.lines);
          const blob = target ? yield* store.undoBlob(target.seq) : null;
          const hashes = new Map<string, string | null>();
          for (const f of blob?.files ?? []) {
            const text = yield* store.read(f.path);
            prior.set(f.path, text);
            hashes.set(f.path, text === null ? null : sha256Hex(text));
          }
          const logged = gmLoggedTables(events.lines);
          const gmTablePaths = new Set(
            [...prior].flatMap(([path, text]) => {
              const id = /^tables\/([^/]+)\.md$/.exec(path)?.[1];
              return id !== undefined &&
                (logged.has(id) || (text !== null && isGmTableText(text)))
                ? [path]
                : [];
            }),
          );
          return decideUndo(
            {
              events: events.lines,
              blob: () => blob,
              currentHash: (p) => hashes.get(p) ?? null,
              gmTablePaths,
              shows: yield* partyShows(store),
            },
            ctx,
          );
        }),
      );
      const { events, dice } = yield* store.logs;
      const lensed = yield* viewLens(
        store,
        input.gmReply ? { kind: "gm" } : { kind: "party" },
        "optional",
      );
      // who is near a restored file is decided as people stand now, routines included
      const { clock } = parseEngine(yield* store.state) ?? defaultEngine;
      const { calendar } = yield* calendarOf(store);
      const view = lensed && {
        ...lensed,
        entities: standingAt(lensed.entities, calendar, clock),
      };
      const data = undoView(
        r.plan.output,
        view,
        events.lines,
        prior,
        dice.lines,
      );
      return {
        command: r.plan.command,
        revision: r.seq,
        warnings: r.plan.warnings,
        ...erased(data, (d) =>
          gmMark(input.gmReply ? "gm" : "party", undoText(d)),
        ),
      } satisfies Success;
    }),
  ),
).pipe(
  Command.withDescription(
    "Undo the latest event: its files, the clock, the fight and the schedule (its rolls stay in the log, voided)",
  ),
);
