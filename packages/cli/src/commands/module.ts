import {
  decideModuleSwitch,
  type ModuleLine,
  moduleListView,
} from "@bardo/core";
import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { erased, type Success } from "../output.ts";
import type { Committed, Unchanged } from "../store.ts";
import { open, run } from "./shared.ts";
import { tableFiles } from "./table.ts";
import { economySwitch } from "./worldLines.ts";

/** The line naming the starter tables a module switched on brought in; none when it brought none. */
export const tablesCopiedLine = (ids: readonly string[]) =>
  ids.length === 0
    ? []
    : [
        `Copied Bardo's starter ${ids.join(" and ")} into tables/ for the oracle's twist: edit ${ids.length > 1 ? "them" : "it"} to fit the setting, then run bardo check --accept.`,
      ];

export const moduleLinesText = (lines: readonly ModuleLine[]) =>
  lines.map(
    (m) =>
      `  [${m.isOn ? "on" : "off"}] ${m.moduleId} (${m.moduleName}): ${m.goodFor}`,
  );

const listText = (d: { moduleList: readonly ModuleLine[] }) =>
  [
    "Modules (the core is always on):",
    ...moduleLinesText(d.moduleList),
    "Switch them with bardo module on <id>... or bardo module off <id>... A module that is off keeps its files.",
  ].join("\n");

const ids = Argument.String("ids").pipe(
  Argument.withDescription("Module ids, as bardo module lists them"),
  Argument.atLeast(1),
);

/** For a command that switches modules: write AGENTS.md again over hand edits, keeping a copy. */
export const guideForce = Flag.Boolean("force").pipe(
  Flag.withDescription(
    "Write AGENTS.md again even with hand edits outside ## Your notes (a copy of the old file is kept)",
  ),
  Flag.withDefault(false),
);

/** Where a forced switch kept the hand-edited AGENTS.md it replaced (Committed.guide); null when it replaced none. */
export const guideKeptBy = (r: Committed<unknown> | Unchanged<unknown>) =>
  "noop" in r ? null : (r.guide?.kept ?? null);

export const guideKeptLine = (kept: string | null) =>
  kept === null ? [] : [`The hand-edited AGENTS.md is kept in ${kept}.`];

const switchCommand = (on: boolean) =>
  Command.make(on ? "on" : "off", { ids, force: guideForce }, (input) =>
    run(
      Effect.gen(function* () {
        const store = yield* open;
        const r = yield* store.commit((ctx) =>
          Effect.gen(function* () {
            return decideModuleSwitch(
              { on, ids: input.ids, force: input.force },
              yield* store.config,
              {
                fighting: (ctx.state?.fight ?? null) !== null,
                ...(yield* economySwitch(store, ctx)),
                tables: yield* tableFiles(store),
              },
            );
          }),
        );
        const o = {
          ...("noop" in r ? r.output : r.plan.output),
          guideKept: guideKeptBy(r),
        };
        const text = (d: typeof o) => {
          const changed = on ? d.switchedOn : d.switchedOff;
          return [
            changed.length === 0
              ? `Unchanged: ${input.ids.join(", ")} ${input.ids.length > 1 ? "were" : "was"} already ${on ? "on" : "off"}.`
              : on
                ? `Switched on: ${changed.join(", ")}. ${changed.length > 1 ? "Their" : "Its"} commands, view lines and guide section are back.`
                : `Switched off: ${changed.join(", ")}. ${changed.length > 1 ? "Their" : "Its"} commands, view lines and guide section are hidden; ${changed.length > 1 ? "their" : "its"} files are kept.`,
            ...tablesCopiedLine(d.tablesCopied),
            ...guideKeptLine(d.guideKept),
            ...moduleLinesText(d.moduleList),
          ].join("\n");
        };
        return {
          command: "module",
          revision: r.seq,
          warnings: "noop" in r ? r.warnings : r.plan.warnings,
          ...erased(o, text),
        } satisfies Success;
      }),
    ),
  ).pipe(
    Command.withDescription(
      on
        ? "Switch modules on: their commands, view lines and guide section"
        : "Switch modules off: hides their commands, view lines and guide section, keeps their files",
    ),
  );

export const module = Command.make("module", {}, () =>
  run(
    Effect.gen(function* () {
      const store = yield* open;
      const config = yield* store.config;
      return {
        command: "module",
        revision: (yield* store.state).revision,
        warnings: [],
        ...erased(moduleListView(config), listText),
      } satisfies Success;
    }),
  ),
).pipe(
  Command.withDescription(
    "The modules: which are on, and what each is good for; on|off <id>... switches them",
  ),
  Command.withSubcommands([switchCommand(true), switchCommand(false)]),
);
