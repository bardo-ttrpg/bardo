// Who learns what just happened. Rewritten for files: the characters and NPCs standing at the
// event's place witness it. A GM-only event (record --gm) has no witnesses. --who names the
// witnesses exactly and overrides both rules.
import { type Refusal, refuse } from "../errors.ts";
import type { Entity } from "../world.ts";

export const MAX_RECORD_WITNESSES = 32;

export interface WitnessInput {
  readonly place: string | null;
  readonly gm: boolean;
  readonly who: readonly string[] | null;
}

const isPerson = (e: Entity | undefined) =>
  e !== undefined && (e.header.kind === "character" || e.header.kind === "npc");

export function witnessesOf(
  entities: ReadonlyMap<string, Entity>,
  input: WitnessInput,
): { readonly holders: readonly string[] } | Refusal {
  let holders: string[];
  if (input.who !== null) {
    holders = [...new Set(input.who)];
    for (const id of holders) {
      const e = entities.get(id);
      if (!e)
        return refuse(
          "UNKNOWN_ENTITY",
          `No character or NPC has the id “${id}”.`,
        );
      if (!isPerson(e))
        return refuse("NOT_A_CHARACTER", `“${id}” is not a character or NPC.`);
    }
  } else if (input.gm) holders = [];
  else {
    if (input.place === null) return refuse("PLACE_REQUIRED");
    holders = [...entities.values()]
      .filter((e) => isPerson(e) && e.header.at === input.place)
      .map((e) => e.header.id)
      .sort();
  }
  if (holders.length > MAX_RECORD_WITNESSES)
    return refuse("TOO_MANY_WITNESSES");
  return { holders };
}
