import {
  decideGuide,
  GUIDE_PATH,
  guideBackupPath,
  guideEdited,
  modulesOn,
  NOTES_HEADING,
  plan,
} from "@bardo/core";
import { Effect } from "effect";
import { Command, Flag } from "effect/cli";
import { bardoError } from "../errors.ts";
import { erased, type Success } from "../output.ts";
import { agentsGuide, guideBody, readGuideFile } from "../templates/guide.ts";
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
  /** Whether there were notes under ## Your notes to carry over. */
  readonly notesKept: boolean;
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
      const r = yield* store.commit((ctx) =>
        Effect.gen(function* () {
          const config = yield* store.config;
          const on = modulesOn(config);
          const text = yield* store.readRaw(GUIDE_PATH);
          const g = decideGuide({
            text,
            on,
            body: guideBody(config.name, on),
            force,
            always: true,
          });
          const output: GuideWritten = {
            modulesOn: on,
            guideForced: false,
            guideKept: null,
            notesKept: text !== null && readGuideFile(text).notes !== "",
          };
          if (g.kind === "same") return { noop: true as const, output };
          if (g.kind === "edited") return guideEdited("write it again");
          return plan({
            command: "guide",
            summary: `Wrote ${GUIDE_PATH} again for ${on.length ? on.join(", ") : "the core only"}`,
            data: { action: "write", modules: on, forced: g.backup },
            // Written by the store after the event, never from the journal or an undo image.
            undoable: false,
            output: {
              ...output,
              guideForced: g.backup,
              guideKept: g.backup ? guideBackupPath(ctx.seq) : null,
              notesKept: g.notesKept,
            },
          });
        }),
      );
      const o = "noop" in r ? r.output : r.plan.output;
      const text = (d: GuideWritten) =>
        "noop" in r
          ? `Unchanged: ${GUIDE_PATH} already is the guide for ${d.modulesOn.length ? d.modulesOn.join(", ") : "the core only"}.`
          : `Wrote ${GUIDE_PATH} for ${d.modulesOn.length ? `the core and ${d.modulesOn.join(", ")}` : "the core only"}; ${d.notesKept ? `your notes under ${NOTES_HEADING} are kept` : `there were no notes under ${NOTES_HEADING} to carry over`}.${d.guideKept ? ` The hand-edited file is kept in ${d.guideKept}.` : ""}`;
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
