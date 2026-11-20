import type { CampaignConfig } from "../src/campaign/config.ts";
import { type FileWrite, isRemoval } from "../src/commands/plan.ts";
import { sceneView } from "../src/commands/scene.ts";
import { isRefusal } from "../src/errors.ts";
import type { Claim } from "../src/knowledge/knowledge.ts";
import type { Rng } from "../src/rng.ts";
import type { Protected, ViewSpec } from "../src/views/lens.ts";
import { lensFor } from "../src/views/viewLens.ts";
import type { Entity } from "../src/world.ts";

/** The scene as `spec` sees it, through the lens lensFor builds; a refused view throws. */
export const sceneAs = (
  world: {
    readonly config: CampaignConfig;
    readonly entities: ReadonlyMap<string, Entity>;
    readonly claims: readonly Claim[];
    readonly retired?: readonly Protected[];
  },
  spec: ViewSpec,
) => {
  const lens = lensFor(spec, { retired: [], ...world });
  if (isRefusal(lens)) throw new Error(lens.message);
  return sceneView(world, lens);
};

/** The text a command writes to a file; a missing write or a deletion throws. */
export const written = (w: FileWrite | undefined): string => {
  if (w === undefined) throw new Error("no such write");
  if (isRemoval(w)) throw new Error(`${w.path} is deleted, not written`);
  return w.content;
};

/** A small deterministic Rng for property-style loops (not for play: the CLI uses crypto). */
export const lcgRng = (seed: number): Rng => {
  let s = seed >>> 0;
  return {
    int: (n) => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return Math.floor((s / 2 ** 32) * n);
    },
  };
};
