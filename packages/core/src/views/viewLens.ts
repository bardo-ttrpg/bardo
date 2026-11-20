// The lens of a view, from what the store loaded: who views, with which knowledge and which
// retired protections, and whether the view is refused. The CLI fetches the data
// (packages/cli/src/lens.ts); this module decides. Every view gets its lens here.
import type { CampaignConfig } from "../campaign/config.ts";
import { parseEntityFile } from "../entity/entityFile.ts";
import { type Refusal, refuse } from "../errors.ts";
import type { Claim } from "../knowledge/knowledge.ts";
import type { EventLine } from "../log/events.ts";
import type { Entity } from "../world.ts";
import {
  type Lens,
  makeLens,
  type Protected,
  protectedOf,
  type ViewSpec,
} from "./lens.ts";

/** What a view's lens is built from. */
export interface LensSource {
  readonly config: CampaignConfig;
  readonly entities: ReadonlyMap<string, Entity>;
  /** The knowledge of the viewers `lensViewers` names. */
  readonly claims: readonly Claim[];
  /** What the event log says entities hid, including entities that are gone now. */
  readonly retired: readonly Protected[];
}

/** Whose knowledge a view's lens needs: its viewers that are entities ([] for the GM). */
export function lensViewers(
  spec: ViewSpec,
  config: CampaignConfig,
  entities: ReadonlyMap<string, Entity>,
): readonly string[] {
  const viewers =
    spec.kind === "party"
      ? config.party
      : spec.kind === "character"
        ? [spec.id]
        : [];
  return viewers.filter((id) => entities.has(id));
}

/** What the event log says entities hid. */
export const retiredOf = (events: readonly EventLine[]): Protected[] =>
  events.flatMap((e) => e.protect ?? []);

/**
 * Refuses a view the caller may not take. A plain --as takes a party character only, and every
 * other id gets the same USAGE answer, so the refusal does not tell an NPC from a typo. With
 * --gm, --as takes any character or NPC.
 */
function viewRefusal(spec: ViewSpec, source: LensSource): Refusal | null {
  if (spec.kind !== "character") return null;
  const me = source.entities.get(spec.id);
  if (!spec.gm)
    return source.config.party.includes(spec.id) &&
      me?.header.kind === "character"
      ? null
      : refuse(
          "USAGE",
          "--as takes a character in the party. To see what anyone else knows, use --gm --as <id> (GM information: never show it to the player).",
        );
  if (!me)
    return refuse("UNKNOWN_ENTITY", `No character has the id “${spec.id}”.`);
  if (me.header.kind !== "character" && me.header.kind !== "npc")
    return refuse("NOT_A_CHARACTER", `“${spec.id}” is not a character or NPC.`);
  return null;
}

/** The lens of a view, or why the caller may not take it. */
export function lensFor(spec: ViewSpec, source: LensSource): Lens | Refusal {
  return viewRefusal(spec, source) ?? makeLens(spec, source);
}

/**
 * The entities of whatever entity files parse, for check's lens: a file that does not parse is
 * left out, and so is one without a header. Every header that parses adds its protections, also
 * one whose id an earlier file already holds (review m2 r3 F2): those come back as
 * `duplicates`, to be hidden like retired protections.
 */
export function tolerantEntities(
  files: readonly { readonly path: string; readonly text: string }[],
): { entities: Map<string, Entity>; duplicates: Protected[] } {
  const entities = new Map<string, Entity>();
  const duplicates: Protected[] = [];
  for (const { path, text } of files)
    try {
      const { header, body } = parseEntityFile(text);
      if (!header) continue;
      if (!entities.has(header.id))
        entities.set(header.id, { path, header, body });
      else {
        const p = protectedOf(header);
        if (p) duplicates.push(p);
      }
    } catch {
      // check reports it.
    }
  return { entities, duplicates };
}
