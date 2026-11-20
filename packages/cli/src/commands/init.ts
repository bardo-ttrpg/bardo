// bardo init.
import {
  defaultConfig,
  MAX_CAMPAIGN_NAME,
  type Plan,
  serializeConfig,
  validLine,
} from "@bardo/core";
import { Effect, FileSystem, Path } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { emission } from "../boundary.ts";
import { bardoError } from "../errors.ts";
import { openStore } from "../store.ts";
import { agentsGuide, claudeGuide, readme } from "../templates/guide.ts";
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
        // The name must fit bardo.json (one line, at most 200 characters). A folder name that
        // does not fit is not an error: the campaign is just called "Campaign".
        const given = opt(input.name);
        if (given !== null && !validLine(given.trim(), MAX_CAMPAIGN_NAME))
          return yield* bardoError(
            "BAD_TEXT",
            `The campaign name must be one line of up to ${MAX_CAMPAIGN_NAME} characters.`,
          );
        const derived = path.basename(dir).trim();
        const name =
          given?.trim() ||
          (validLine(derived, MAX_CAMPAIGN_NAME) ? derived : "Campaign");
        for (const f of FOLDERS)
          yield* fs
            .makeDirectory(path.join(dir, ...f.split("/")), { recursive: true })
            .pipe(Effect.mapError((e) => bardoError("INTERNAL", String(e))));
        const store = yield* openStore(dir, storeOptions());
        emission.store = store;
        const warnings: { code: string; message: string; path?: string }[] = [];
        for (const [file, text] of [
          ["README.md", readme(name)],
          ["AGENTS.md", agentsGuide(name)],
          ["CLAUDE.md", claudeGuide],
        ] as const) {
          if ((yield* store.readRaw(file)) !== null)
            warnings.push({
              code: "KEPT_EXISTING",
              message: `${file} already exists and was kept.`,
              path: file,
            });
          else yield* store.writeAtomic(file, text);
        }
        const config = defaultConfig(name);
        const r = yield* store.commit(
          () =>
            ({
              command: "init",
              summary: `Created campaign ${name}`,
              data: { name },
              changes: [
                { path: "bardo.json", content: serializeConfig(config) },
              ],
              adopt: [],
              rolls: [],
              voids: [],
              undoes: null,
              undoable: false,
              output: {
                dir,
                name,
                files: ["bardo.json", "README.md", "AGENTS.md", "CLAUDE.md"],
                folders: FOLDERS,
              },
              warnings,
            }) satisfies Plan,
        );
        return committed(
          r,
          `Created campaign “${name}” in ${dir}.\nNext: bardo add place "<name>", then bardo add character "<name>" --at <place>.`,
        );
      }),
    ),
).pipe(
  Command.withDescription(
    "Create a campaign folder: bardo.json, AGENTS.md, CLAUDE.md and the folders",
  ),
);
