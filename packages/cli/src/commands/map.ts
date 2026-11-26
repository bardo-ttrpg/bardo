import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import {
  type Claim,
  defaultEngine,
  eventContext,
  knownSets,
  mapSvg,
  mapText,
  mapView,
  parseEngine,
  perceiveMap,
  redactStrings,
  refuse,
  standingAt,
} from "@bardo/core";
import { Effect, Option } from "effect";
import { Command, Flag } from "effect/cli";
import { fromRefusal } from "../errors.ts";
import { lensOf, lensSource } from "../lens.ts";
import { erased, type Success } from "../output.ts";
import {
  asFlag,
  calendarOf,
  gmFlag,
  gmMark,
  open,
  requireModule,
  run,
  sightLogFor,
  viewSpec,
} from "./shared.ts";

/**
 * Where --svg may write: a .svg file inside the campaign folder, never in .bardo/, and never over
 * a file that is not an SVG. Null when it may; the refusal otherwise.
 */
const svgTarget = (root: string, path: string) => {
  const full = resolve(root, path);
  const rel = relative(root, full);
  if (
    rel === "" ||
    rel.startsWith("..") ||
    isAbsolute(rel) ||
    rel.split(sep)[0] === ".bardo" ||
    !full.toLowerCase().endsWith(".svg")
  )
    return {
      refusal: refuse(
        "NOT_SVG",
        `${path} is not a .svg file inside the campaign folder.`,
      ),
    };
  if (existsSync(full)) {
    const head = readFileSync(full, "utf8").trimStart().slice(0, 200);
    if (!/^(<\?xml[^>]*>\s*)?<svg[\s>]/.test(head))
      return {
        refusal: refuse(
          "NOT_SVG",
          `${path} exists and is not an SVG: Bardo will not write over it.`,
        ),
      };
  }
  return { full, rel };
};

export const map = Command.make(
  "map",
  {
    as: asFlag,
    gm: gmFlag,
    svg: Flag.String("svg").pipe(
      Flag.withDescription(
        "Also write the map as an SVG picture to this .svg file inside the campaign folder (it records nothing)",
      ),
      Flag.optional,
    ),
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const spec = yield* viewSpec(input);
        const store = yield* open;
        yield* requireModule(store, "exploration");
        const read = yield* lensSource(store, spec, { gm: "log" });
        const { lens, config, entities, claims } = yield* lensOf(read);
        const st = yield* store.state;
        const engine = parseEngine(st) ?? defaultEngine;
        const { calendar } = yield* calendarOf(store);
        const standing = standingAt(entities, calendar, engine.clock);
        const gm = lens.kind === "gm";
        const log = gm ? [] : yield* sightLogFor(store, lens, claims);
        const visited = new Set(log.flatMap((s) => s.sight.visits ?? []));
        const known = gm
          ? new Set(entities.keys())
          : knownSets(
              {
                entities: standing,
                events: (yield* store.logs).events.lines,
                log,
                context: eventContext(
                  (yield* store.logs).events.lines,
                  claims as readonly Claim[],
                ),
                claims: claims as readonly Claim[],
              },
              lens,
            ).known;
        // the map is what the view knows: the present and its sight log (perceive.ts perceiveMap)
        const view = redactStrings(
          lens,
          mapView(
            perceiveMap(
              { config, entities: standing, claims, known, visited },
              lens,
            ),
            lens.view,
            lens,
          ),
        );
        const svg = Option.getOrNull(input.svg);
        let written: string | null = null;
        if (svg !== null) {
          const t = svgTarget(store.root, svg);
          if ("refusal" in t && t.refusal) return yield* fromRefusal(t.refusal);
          if ("full" in t && t.full) {
            mkdirSync(dirname(t.full), { recursive: true });
            writeFileSync(
              t.full,
              mapSvg(view, config.world?.seed ?? config.name),
            );
            written = t.rel;
          }
        }
        const data = {
          ...view,
          ...(written === null ? {} : { mapSvg: written }),
        };
        return {
          command: "map",
          revision: st.revision,
          warnings: [],
          ...erased(data, (d) =>
            gmMark(
              lens.view,
              `${mapText(d)}${d.mapSvg ? `\nWrote the map as a picture: ${d.mapSvg}` : ""}`,
            ),
          ),
        } satisfies Success;
      }),
      { gm: input.gm },
    ),
).pipe(
  Command.withDescription(
    "The map of what the view knows: places, ways and times; --svg writes it as a picture (exploration module)",
  ),
);
