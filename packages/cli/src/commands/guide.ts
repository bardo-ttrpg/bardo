import { modulesOn, plan, refuse } from "@bardo/core";
import { Effect } from "effect";
import { Command, Flag } from "effect/cli";
import { bardoError } from "../errors.ts";
import { erased, type Success } from "../output.ts";
import {
  agentsGuide,
  GUIDE_BACKUP_PATH,
  GUIDE_PATH,
  readGuideFile,
} from "../templates/guide.ts";
import { open, run } from "./shared.ts";

/** What `bardo guide` shows: the modules it covers and the guide itself. Compound keys only. */
interface GuideShown {
  readonly modulesOn: readonly string[];
  readonly guideText: string;
}

/** `bardo guide --write`: the event that asks the store to write AGENTS.md again. */
interface GuideWritten {
  readonly modulesOn: readonly string[];
  readonly guideForced: boolean;
  readonly guideKept: string | null;
}

const show = () =>
  run(
    Effect.gen(function* () {
      const store = yield* open;
      const config = yield* store.config;
      const on = modulesOn(config);
      const text = yield* store.readRaw(GUIDE_PATH);
      const notes = text === null ? "" : readGuideFile(text).notes;
      const data: GuideShown = {
        modulesOn: on,
        guideText: agentsGuide(config.name, on, notes),
      };
      return {
        command: "guide",
        revision: (yield* store.state).revision,
        warnings: [],
        ...erased(data, (d) => d.guideText.trimEnd()),
      } satisfies Success;
    }),
  );

const write = (force: boolean) =>
  run(
    Effect.gen(function* () {
      const store = yield* open;
      const r = yield* store.commit(() =>
        Effect.gen(function* () {
          const config = yield* store.config;
          const on = modulesOn(config);
          const text = yield* store.readRaw(GUIDE_PATH);
          const g = text === null ? null : readGuideFile(text);
          const next = agentsGuide(config.name, on, g?.notes ?? "");
          const output: GuideWritten = {
            modulesOn: on,
            guideForced: false,
            guideKept: null,
          };
          if (next === text) return { noop: true as const, output };
          const edited = g !== null && !g.intact;
          if (edited && !force)
            return refuse(
              "GUIDE_EDITED",
              `${GUIDE_PATH} has hand edits outside its ## Your notes section, so Bardo will not write it again.`,
              `Move your own text under ## Your notes at the end of ${GUIDE_PATH} and run bardo guide --write again, or run bardo guide --write --force, which keeps a copy of the old file in ${GUIDE_BACKUP_PATH}.`,
            );
          return plan({
            command: "guide",
            summary: `Wrote ${GUIDE_PATH} again for ${on.length ? on.join(", ") : "the core only"}`,
            data: { action: "write", modules: on, forced: edited },
            // Written by the store after the event, never from the journal or an undo image.
            undoable: false,
            output: {
              ...output,
              guideForced: edited,
              guideKept: edited ? GUIDE_BACKUP_PATH : null,
            },
          });
        }),
      );
      const o = "noop" in r ? r.output : r.plan.output;
      const text = (d: GuideWritten) =>
        "noop" in r
          ? `Unchanged: ${GUIDE_PATH} already is the guide for ${d.modulesOn.length ? d.modulesOn.join(", ") : "the core only"}.`
          : `Wrote ${GUIDE_PATH} for ${d.modulesOn.length ? `the core and ${d.modulesOn.join(", ")}` : "the core only"}; your notes under ## Your notes are kept.${d.guideKept ? ` The hand-edited file is kept in ${d.guideKept}.` : ""}`;
      return {
        command: "guide",
        revision: r.seq,
        warnings: "noop" in r ? r.warnings : r.plan.warnings,
        ...erased(o, text),
      } satisfies Success;
    }),
  );

export const guide = Command.make(
  "guide",
  {
    write: Flag.Boolean("write").pipe(
      Flag.withDescription(
        "Write AGENTS.md again from the core and the modules that are on, keeping ## Your notes",
      ),
      Flag.withDefault(false),
    ),
    force: Flag.Boolean("force").pipe(
      Flag.withDescription(
        "With --write: replace an AGENTS.md edited by hand outside ## Your notes (a copy is kept)",
      ),
      Flag.withDefault(false),
    ),
  },
  (input) =>
    input.write
      ? write(input.force)
      : input.force
        ? run(
            Effect.fail(
              bardoError(
                "USAGE",
                "--force goes with --write: bardo guide --write --force",
              ),
            ),
          )
        : show(),
).pipe(
  Command.withDescription(
    "This campaign's guide (AGENTS.md) for the core and the modules that are on; --write writes it again",
  ),
);
