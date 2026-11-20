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
import { type BardoError, bardoError, fromRefusal } from "./errors.ts";
import type { Store } from "./store.ts";

export type LensMode = "fail-closed" | "tolerant" | "optional";

/** A view's lens, with what it was built from. */
export interface Viewing extends LensSource {
  readonly lens: Lens;
}

/**
 * What a GM view (--gm without --as) reads for its lens. A player view always reads the config,
 * the entities, the event log and its viewers' knowledge: it cannot redact without them.
 *   config    history --gm: it names no entity, so it works while an entity file is broken;
 *   entities  the default: its lens names entities;
 *   log       scene --gm: the entities and the event and dice logs, as scene always read them
 *             (an unreadable log fails it).
 */
export type GmReads = "config" | "entities" | "log";

export interface LensOptions {
  readonly gm?: GmReads;
}

const readSource = (store: Store, spec: ViewSpec, options: LensOptions) =>
  Effect.gen(function* () {
    const gm = spec.kind === "gm" ? (options.gm ?? "entities") : null;
    const config = yield* store.config;
    if (gm === "config")
      return {
        config,
        entities: new Map(),
        claims: [],
        retired: [],
      } satisfies LensSource;
    const { map } = yield* store.entities;
    const retired =
      gm === "entities" ? [] : retiredOf((yield* store.logs).events.lines);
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

declare const lensReadBrand: unique symbol;
/**
 * What lensSource read, together with the spec it read it for. It is opaque: only lensOf opens
 * it, so a source read for one view (a GM read that names nothing) never builds another's lens
 * (review m5-lens P3-4).
 */
export interface LensRead {
  readonly [lensReadBrand]: true;
}
const reads = new WeakMap<LensRead, { spec: ViewSpec; source: LensSource }>();

/**
 * Step 1 of viewLens in fail-closed mode: what the lens of `spec` is built from. With `lensOf`
 * it is for a caller that reads more before a view may be refused (scene).
 */
export const lensSource = (
  store: Store,
  spec: ViewSpec,
  options: LensOptions = {},
) =>
  Effect.map(readSource(store, spec, options), (source) => {
    const read = Object.freeze({}) as LensRead;
    reads.set(read, { spec, source });
    return read;
  });

/** Step 2: the lens of what lensSource read, or the view's refusal. */
export const lensOf = (read: LensRead) =>
  Effect.gen(function* () {
    const r = reads.get(read);
    if (r === undefined)
      return yield* bardoError(
        "INTERNAL",
        "A lens was asked for from a read that lensSource did not make.",
      );
    return yield* built(r.spec, r.source);
  });

/**
 * The lens of the view `spec`, from the files as they are now (see the top of this file).
 * Tolerant mode takes no options: check reads whatever it can.
 */
export function viewLens(
  store: Store,
  spec: ViewSpec,
  mode: "optional",
  options?: LensOptions,
): Effect.Effect<Viewing | null>;
export function viewLens(
  store: Store,
  spec: ViewSpec,
  mode: "fail-closed",
  options?: LensOptions,
): Effect.Effect<Viewing, BardoError>;
export function viewLens(
  store: Store,
  spec: ViewSpec,
  mode: "fail-closed" | "tolerant",
): Effect.Effect<Viewing, BardoError>;
export function viewLens(
  store: Store,
  spec: ViewSpec,
  mode: LensMode,
  options: LensOptions = {},
): Effect.Effect<Viewing | null, BardoError> {
  if (mode === "tolerant")
    return Effect.flatMap(tolerantSource(store, spec), (s) => built(spec, s));
  const strict = Effect.flatMap(readSource(store, spec, options), (s) =>
    built(spec, s),
  );
  return mode === "optional"
    ? Effect.orElseSucceed(strict, () => null)
    : strict;
}
