import type { CampaignConfig } from "../campaign/config.ts";
import { parseEntityFile } from "../entity/entityFile.ts";
import { type Refusal, refuse } from "../errors.ts";
import type { Claim } from "../knowledge/knowledge.ts";
import type { EventLine } from "../log/events.ts";
import { eventSpecOf } from "../log/registry.ts";
import { isHandoutClaim } from "../players/players.ts";
import type { Entity } from "../world.ts";
import {
  type Lens,
  makeLens,
  type Protected,
  protectedOf,
  type ViewSpec,
} from "./lens.ts";
import { recoverProtected } from "./recover.ts";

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

/**
 * The knowledge a view reads: its viewers' claims. The party's view leaves out what a handout
 * taught one player's characters, which is that player's alone.
 */
export function viewClaims(
  spec: ViewSpec,
  config: CampaignConfig,
  entities: ReadonlyMap<string, Entity>,
  claimsOf: (id: string) => readonly Claim[],
): Claim[] {
  const all = lensViewers(spec, config, entities).flatMap(claimsOf);
  return spec.kind === "party" ? all.filter((c) => !isHandoutClaim(c)) : all;
}

/**
 * What the event log says entities hid. The protection of a part split off a stack whose split
 * was undone (EventSpec.derives) never stood apart from its stack: from the split to its undo
 * it lifts as the stack's does (`of`), so the undo gives back the views of before the split,
 * the stack's learned name and secrets too (review m7-fixes P2-1). For a part of such a part,
 * `of` is the root stack, however deep (review m7-fixes-2 P2-1).
 */
export function retiredOf(events: readonly EventLine[]): Protected[] {
  const undoneBy = new Map(
    events.flatMap((e) => (e.undoes === null ? [] : [[e.undoes, e.seq]])),
  );
  const windows = events.flatMap((e) => {
    const made = eventSpecOf(e)?.derives?.(e.data) ?? null;
    const end = undoneBy.get(e.seq);
    return made && end !== undefined ? [{ ...made, start: e.seq, end }] : [];
  });
  const within = (id: string, from: number, to: number) =>
    windows.find((x) => x.to === id && x.start <= from && to <= x.end);
  // a part split off a part whose own split was undone too lifts as the root stack's does
  const root = (w: (typeof windows)[number]) => {
    let at = w;
    for (let up = within(at.from, at.start, at.end); up; ) {
      at = up;
      up = within(at.from, at.start, at.end);
    }
    return at.from;
  };
  return events.flatMap((e) =>
    (e.protect ?? []).map((p) => {
      const w = within(p.id, e.seq, e.seq);
      return w ? { ...p, of: root(w) } : p;
    }),
  );
}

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
 * `duplicates`, to be hidden like retired protections. A file that does not parse is left out
 * too, but what it still says to hide comes back in `recovered` (review m5-format #3): its path
 * may hold the name it hides. So does what a file says that Bardo takes for no entity at all (a
 * blank line before its header, an indented one): check names its path in a warning.
 */
export function tolerantEntities(
  files: readonly { readonly path: string; readonly text: string }[],
): {
  entities: Map<string, Entity>;
  duplicates: Protected[];
  recovered: Protected[];
} {
  const entities = new Map<string, Entity>();
  const duplicates: Protected[] = [];
  const recovered: Protected[] = [];
  for (const { path, text } of files)
    try {
      const { header, body } = parseEntityFile(text);
      if (!header) {
        const p = recoverProtected(text);
        if (p) recovered.push(p);
        continue;
      }
      if (!entities.has(header.id))
        entities.set(header.id, { path, header, body });
      else {
        const p = protectedOf(header);
        if (p) duplicates.push(p);
      }
    } catch {
      const p = recoverProtected(text);
      if (p) recovered.push(p);
    }
  return { entities, duplicates, recovered };
}
