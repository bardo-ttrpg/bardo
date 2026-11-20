// bardo undo.
import {
  decideUndo,
  sha256Hex,
  type UndoView,
  undoTarget,
  undoView,
} from "@bardo/core";
import { Effect } from "effect";
import { Command } from "effect/cli";
import { viewLens } from "../lens.ts";
import type { Success } from "../output.ts";
import { committed, open, run } from "./shared.ts";

const undoText = (d: UndoView) =>
  `Undid event ${d.undid} (${d.command}${d.summary === null ? ", hidden from the party" : `: ${d.summary}`}).${d.files.length ? ` Restored: ${d.files.map((f) => f.name).join(", ")}.` : ""}${d.voided.length ? ` Voided: ${d.voided.join(", ")}.` : ""}`;

export const undo = Command.make("undo", {}, () =>
  run(
    Effect.gen(function* () {
      const store = yield* open;
      // Everything is read under the lock: undo must see the latest log.
      // The files as they were before the undo, to name an entity the undo removes.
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
          return decideUndo(
            {
              events: events.lines,
              blob: () => blob,
              currentHash: (p) => hashes.get(p) ?? null,
            },
            ctx,
          );
        }),
      );
      // The player may read this output: undoView names the event and the files as the party
      // view would (nothing, when that view cannot be built).
      const { events } = yield* store.logs;
      const view = yield* viewLens(store, { kind: "party" }, "optional");
      const data = undoView(r.plan.output, view, events.lines, prior);
      return {
        ...committed(r, ""),
        data,
        render: (v) => undoText(v as UndoView),
      } satisfies Success;
    }),
  ),
).pipe(
  Command.withDescription(
    "Undo the latest event: its files, the clock, the fight and the schedule (its rolls stay in the log, voided)",
  ),
);
