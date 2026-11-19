// Unlearned names. An entity with `shown_as` appears under that description to every
// character until the character holds a name claim for it (learn <who> ... --name <id>).
// The GM view always shows the real name.
import type { EntityHeader } from "../entity/entityFile.ts";
import { type Claim, knowsName } from "./knowledge.ts";

export interface Named {
  readonly name: string;
  // false: the viewer has not learned the real name, so the id must not be shown either.
  readonly known: boolean;
}

export function displayName(
  entity: Pick<EntityHeader, "id" | "name" | "shownAs">,
  viewer: string | null,
  viewerClaims: readonly Claim[],
): Named {
  if (viewer === null || entity.id === viewer || entity.shownAs === undefined)
    return { name: entity.name, known: true };
  return knowsName(viewerClaims, viewer, entity.id, entity.name, entity.name)
    ? { name: entity.name, known: true }
    : { name: entity.shownAs, known: false };
}
