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
  viewClaims,
} from "@bardo/core";
import { Effect } from "effect";
import { type BardoError, bardoError, fromRefusal } from "./errors.ts";
import type { Store } from "./store.ts";

export type LensMode = "fail-closed" | "tolerant" | "optional";

export interface Viewing extends LensSource {
  readonly lens: Lens;
}

/**
 * How much of the campaign a lens reads. A GM lens may stop early: `config` reads bardo.json only,
 * `entities` adds the entity files, `log` adds the event log (the retired names). Any other view
 * reads everything, as `log` does.
 */
type GmReads = "config" | "entities" | "log";

export interface LensOptions {
  readonly gm?: GmReads;
}

const readSource = (store: Store, spec: ViewSpec, options: LensOptions) =>
  Effect.gen(function* () {
    const reads: GmReads =
      spec.kind === "gm" ? (options.gm ?? "entities") : "log";
    const config = yield* store.config;
    if (reads === "config")
      return {
        config,
        entities: new Map(),
        claims: [],
        retired: [],
      } satisfies LensSource;
    const { map } = yield* store.entities;
    const retired =
      reads === "entities" ? [] : retiredOf((yield* store.logs).events.lines);
    const known = new Map<string, readonly Claim[]>();
    for (const id of lensViewers(spec, config, map))
      known.set(id, (yield* store.knowledge(id)).claims);
    const claims = viewClaims(spec, config, map, (id) => known.get(id) ?? []);
    return { config, entities: map, claims, retired } satisfies LensSource;
  });

const tolerantSource = (store: Store, spec: ViewSpec) =>
  Effect.gen(function* () {
    const read = yield* Effect.result(store.config);
    const config: CampaignConfig =
      read._tag === "Success"
        ? read.success
        : { ...defaultConfig(""), party: [] };
    // A folder or log the store refuses (a link out of the campaign, a log over its ceiling)
    // is read as empty; check then reports only that refusal to the party (commands/check.ts).
    const refusedAsEmpty = <A>(e: Effect.Effect<A, BardoError>, empty: A) =>
      Effect.catchIf(
        e,
        (x) => x.code === "BAD_FILE",
        () => Effect.succeed(empty),
      );
    const files: { path: string; text: string }[] = [];
    for (const folder of ENTITY_FOLDERS)
      for (const name of yield* refusedAsEmpty(
        store.listMarkdown(folder),
        [],
      )) {
        const path = `${folder}/${name}`;
        const text = yield* Effect.orElseSucceed(store.read(path), () => null);
        if (text !== null) files.push({ path, text });
      }
    const { entities, duplicates, recovered } = tolerantEntities(files);
    const logged = yield* refusedAsEmpty(
      Effect.map(store.logs, (l) => l.events.lines),
      [],
    );
    const retired = [...retiredOf(logged), ...duplicates, ...recovered];
    const known = new Map<string, readonly Claim[]>();
    for (const id of lensViewers(spec, config, entities)) {
      const k = yield* Effect.result(store.knowledge(id));
      if (k._tag === "Success") known.set(id, k.success.claims);
    }
    const claims = viewClaims(
      spec,
      config,
      entities,
      (id) => known.get(id) ?? [],
    );
    return { config, entities, claims, retired } satisfies LensSource;
  });

const built = (spec: ViewSpec, source: LensSource) =>
  Effect.gen(function* () {
    const lens = lensFor(spec, source);
    if (isRefusal(lens)) return yield* fromRefusal(lens);
    return { ...source, lens } satisfies Viewing;
  });

/** A token for what `lensSource` read. Only `lensSource` makes one, and `lensOf` takes it back. */
export class LensRead {
  // biome-ignore lint/correctness/noUnusedPrivateClassMembers: a private field makes the class nominal, so no other object has this type
  readonly #token = true;
  static made(): LensRead {
    const read = new LensRead();
    Object.freeze(read);
    return read;
  }
}
const reads = new WeakMap<LensRead, { spec: ViewSpec; source: LensSource }>();

export const lensSource = (
  store: Store,
  spec: ViewSpec,
  options: LensOptions = {},
) =>
  Effect.map(readSource(store, spec, options), (source) => {
    const read = LensRead.made();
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
