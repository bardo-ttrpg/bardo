import {
  defaultConfig,
  LIMITS_PATH,
  MAX_CAMPAIGN_NAME,
  modulesOn,
  newSessionZero,
  type Plan,
  QUESTS_PATH,
  SESSION_ZERO_PATH,
  serializeConfig,
  serializeLimits,
  serializeSessionZero,
  validCampaignName,
} from "@bardo/core";
import { Effect, FileSystem, Path } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { emission } from "../boundary.ts";
import { bardoError } from "../errors.ts";
import { openStore } from "../store.ts";
import {
  agentsGuide,
  claudeGuide,
  geminiGuide,
  readme,
} from "../templates/guide.ts";
import {
  bardo,
  committed,
  explicitCampaign,
  opt,
  run,
  storeOptions,
} from "./shared.ts";

const FOLDERS = [
  "characters",
  "npcs",
  "places",
  "things",
  "rules",
  "rules/world",
  "knowledge",
  "sessions",
  "story",
  ".bardo",
];

export const init = Command.make(
  "init",
  {
    dir: Argument.String("dir").pipe(
      Argument.withDescription("Folder for the new campaign (default: here)"),
      Argument.optional,
    ),
    name: Flag.String("name").pipe(
      Flag.withDescription("Campaign name (default: the folder name)"),
      Flag.optional,
    ),
    here: Flag.Boolean("here").pipe(
      Flag.withDescription(
        "Make the campaign in a folder that already holds files",
      ),
      Flag.withDefault(false),
    ),
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const root = yield* bardo;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = path.resolve(
          process.cwd(),
          opt(input.dir) ?? explicitCampaign(root.campaign) ?? ".",
        );
        if (
          yield* fs
            .exists(path.join(dir, "bardo.json"))
            .pipe(Effect.orElseSucceed(() => false))
        )
          return yield* bardoError(
            "CAMPAIGN_EXISTS",
            `${dir} already holds bardo.json.`,
          );
        const found = yield* fs
          .stat(dir)
          .pipe(Effect.orElseSucceed(() => null));
        if (found !== null && found.type !== "Directory")
          return yield* bardoError(
            "USAGE",
            `${dir} is a file, and bardo init makes a campaign in a folder. Nothing was created.`,
            "Name a new folder: bardo init <dir>.",
          );
        const held = yield* fs
          .readDirectory(dir)
          .pipe(Effect.orElseSucceed((): string[] => []));
        if (!input.here && held.includes(".bardo"))
          return yield* bardoError(
            "USAGE",
            `${dir} holds a campaign whose bardo init stopped part-way: it has no bardo.json yet. Nothing was changed.`,
            "Run the same bardo init again with --here to finish it; the files it already wrote are kept.",
          );
        if (!input.here && held.length > 0)
          return yield* bardoError(
            "USAGE",
            `${dir} is not empty, and bardo init makes a campaign in a new or empty folder. Nothing was created.`,
            "Name a new folder (bardo init <dir>), or pass --here to make the campaign in this folder anyway.",
          );
        for (const f of FOLDERS) {
          const at = path.join(dir, ...f.split("/"));
          const info = yield* fs
            .stat(at)
            .pipe(Effect.orElseSucceed(() => null));
          if (info !== null && info.type !== "Directory")
            return yield* bardoError(
              "BAD_FILE",
              `${at} is a file where bardo init makes the ${f}/ folder. Nothing was created.`,
              "Run bardo init in an empty folder, or move that file out of the way first.",
            );
        }
        for (const planted of [SESSION_ZERO_PATH, QUESTS_PATH, LIMITS_PATH])
          if (
            yield* fs
              .exists(path.join(dir, ...planted.split("/")))
              .pipe(Effect.orElseSucceed(() => false))
          )
            return yield* bardoError(
              "CAMPAIGN_EXISTS",
              `${dir} already holds ${planted}, from another campaign. Nothing was created.`,
              "Run bardo init in an empty folder, or move that story/ folder out of the way first.",
            );
        const given = opt(input.name);
        if (given !== null && !validCampaignName(given.trim()))
          return yield* bardoError(
            "BAD_TEXT",
            `The campaign name must be one line of up to ${MAX_CAMPAIGN_NAME} characters, with no control characters.`,
          );
        const derived = path.basename(dir).trim();
        const name =
          given?.trim() || (validCampaignName(derived) ? derived : "Campaign");
        for (const f of FOLDERS)
          yield* fs
            .makeDirectory(path.join(dir, ...f.split("/")), { recursive: true })
            .pipe(Effect.mapError((e) => bardoError("INTERNAL", String(e))));
        const store = yield* openStore(dir, storeOptions());
        emission.opened(store);
        // an init that stopped after writing its journal is finished by the journal, not again
        yield* store.recover;
        if (
          yield* fs
            .exists(path.join(dir, "bardo.json"))
            .pipe(Effect.orElseSucceed(() => false))
        )
          return yield* bardoError(
            "CAMPAIGN_EXISTS",
            `${dir} already holds bardo.json: the bardo init that stopped part-way there is finished now.`,
          );
        const config = defaultConfig(name);
        const warnings: { code: string; message: string; path?: string }[] = [];
        for (const [file, text] of [
          ["README.md", readme(name)],
          ["AGENTS.md", agentsGuide(name, modulesOn(config))],
          ["CLAUDE.md", claudeGuide],
          ["GEMINI.md", geminiGuide],
        ] as const) {
          if ((yield* store.readRaw(file)) !== null)
            warnings.push({
              code: "KEPT_EXISTING",
              message: `${file} already exists and was kept.`,
              path: file,
            });
          else yield* store.writeAtomic(file, text);
        }
        const r = yield* store.commit(
          () =>
            ({
              command: "init",
              summary: `Created campaign ${name}`,
              data: { name, setup: true },
              changes: [
                { path: "bardo.json", content: serializeConfig(config) },
                {
                  path: SESSION_ZERO_PATH,
                  content: serializeSessionZero(newSessionZero()),
                },
                { path: LIMITS_PATH, content: serializeLimits([]) },
              ],
              adopt: [],
              rolls: [],
              voids: [],
              undoes: null,
              undoable: false,
              output: {
                dir,
                name,
                files: [
                  "bardo.json",
                  SESSION_ZERO_PATH,
                  LIMITS_PATH,
                  "README.md",
                  "AGENTS.md",
                  "CLAUDE.md",
                  "GEMINI.md",
                ],
                folders: FOLDERS,
              },
              warnings,
            }) satisfies Plan,
        );
        return committed(
          r,
          `Created campaign “${name}” in ${dir}. It starts in session zero: play waits until the player has answered the setup questions.\nNext: bardo setup, then ask the player its question.`,
        );
      }),
    ),
).pipe(
  Command.withDescription(
    "Create a campaign folder: bardo.json, AGENTS.md, CLAUDE.md, GEMINI.md and the folders",
  ),
);
