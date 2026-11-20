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

export interface Viewing extends LensSource {
  readonly lens: Lens;
}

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
export interface LensRead {
  readonly [lensReadBrand]: true;
}
const reads = new WeakMap<LensRead, { spec: ViewSpec; source: LensSource }>();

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
