// The lens of every view: what it is built from, fetched from the store, and the lens built by
// @bardo/core (views/viewLens.ts), which also refuses a view the caller may not take. What to
// do when the store data does not read is the caller's mode:
//
//   fail-closed  the command stops with the store's error (the guarded views, record, scene,
//                history, and the output boundary, which then shows no details).
//   tolerant     check: built from whatever still reads. An entity file that does not parse is
//                left out (what the event log recorded about it still hides its names and
//                secrets), and so is a knowledge file that does not parse, which can only hide
//                more. Without bardo.json the lens has no viewers, so it hides every protected
//                name and secret it can gather (review m2 r3 F6).
//   optional     undo: null, so the caller names nothing ("a file").
import {
  type CampaignConfig,
  type Claim,
  defaultConfig,
  ENTITY_FOLDERS,
  isRefusal,
  type Lens,
  type LensSource,
  lensFor,
  lensViewers,
  retiredOf,
  tolerantEntities,
  type ViewSpec,
} from "@bardo/core";
import { Effect } from "effect";
import { type BardoError, fromRefusal } from "./errors.ts";
import type { Store } from "./store.ts";

export type LensMode = "fail-closed" | "tolerant" | "optional";

/** A view's lens, with what it was built from. */
export interface Viewing extends LensSource {
  readonly lens: Lens;
}

export interface LensOptions {
  /**
   * false: a GM view that names no entity (history --gm) reads no entity file, so it works
   * while one is broken. A player view always reads them: it cannot redact without them.
   */
  readonly names?: boolean;
}

const strictSource = (store: Store, spec: ViewSpec, names: boolean) =>
  Effect.gen(function* () {
    const config = yield* store.config;
    if (spec.kind === "gm" && !names)
      return { config, entities: new Map(), claims: [], retired: [] };
    const { map } = yield* store.entities;
    const retired =
      spec.kind === "gm" ? [] : retiredOf((yield* store.logs).events.lines);
    const claims: Claim[] = [];
    for (const id of lensViewers(spec, config, map))
      claims.push(...(yield* store.knowledge(id)).claims);
    return { config, entities: map, claims, retired } satisfies LensSource;
  });

const tolerantSource = (store: Store, spec: ViewSpec) =>
  Effect.gen(function* () {
    const read = yield* Effect.result(store.config);
    const config: CampaignConfig =
      read._tag === "Success"
        ? read.success
        : { ...defaultConfig(""), party: [] };
    const files: { path: string; text: string }[] = [];
    for (const folder of ENTITY_FOLDERS)
      for (const name of yield* store.listMarkdown(folder)) {
        const path = `${folder}/${name}`;
        const text = yield* Effect.orElseSucceed(store.read(path), () => null);
        if (text !== null) files.push({ path, text });
      }
    const { entities, duplicates } = tolerantEntities(files);
    const retired = [
      ...retiredOf((yield* store.logs).events.lines),
      ...duplicates,
    ];
    const claims: Claim[] = [];
    for (const id of lensViewers(spec, config, entities)) {
      const k = yield* Effect.result(store.knowledge(id));
      if (k._tag === "Success") claims.push(...k.success.claims);
    }
    return { config, entities, claims, retired } satisfies LensSource;
  });

const built = (spec: ViewSpec, source: LensSource) =>
  Effect.gen(function* () {
    const lens = lensFor(spec, source);
    if (isRefusal(lens)) return yield* fromRefusal(lens);
    return { ...source, lens } satisfies Viewing;
  });

/** The lens of the view `spec`, from the files as they are now (see the top of this file). */
export function viewLens(
  store: Store,
  spec: ViewSpec,
  mode: "optional",
  options?: LensOptions,
): Effect.Effect<Viewing | null>;
export function viewLens(
  store: Store,
  spec: ViewSpec,
  mode: "fail-closed" | "tolerant",
  options?: LensOptions,
): Effect.Effect<Viewing, BardoError>;
export function viewLens(
  store: Store,
  spec: ViewSpec,
  mode: LensMode,
  options: LensOptions = {},
): Effect.Effect<Viewing | null, BardoError> {
  const names = options.names ?? true;
  if (mode === "tolerant")
    return Effect.flatMap(tolerantSource(store, spec), (s) => built(spec, s));
  const strict = Effect.flatMap(strictSource(store, spec, names), (s) =>
    built(spec, s),
  );
  return mode === "optional"
    ? Effect.orElseSucceed(strict, () => null)
    : strict;
}
