import { CONDITION, serializeEntityFile } from "../entity/entityFile.ts";
import { type Refusal, refuse } from "../errors.ts";
import type { CalendarDef } from "../time/calendar.ts";
import { presentAt } from "../world/perception.ts";
import type { CommitContext, Entity } from "../world.ts";
import { type Plan, plan } from "./plan.ts";

export interface EquipInput {
  readonly who: string;
  readonly thing: string;
  /** The slot it goes in (a free name from the campaign's rules), or null for none. */
  readonly slot: string | null;
  readonly op: "equip" | "unequip";
}

export interface EquipOutput {
  readonly who: string;
  readonly thing: string;
  readonly op: "equip" | "unequip";
  readonly slot: string | null;
  readonly witnesses: readonly string[];
}

const isPerson = (e: Entity | undefined): e is Entity =>
  e !== undefined && (e.header.kind === "character" || e.header.kind === "npc");

/** How an equipped thing's slot reads: its name, or null for none. */
export const slotOf = (e: Entity): string | null =>
  typeof e.header.equipped === "string" ? e.header.equipped : null;

/**
 * `bardo equip` and `unequip`: a thing the character carries in hand is worn or held ready, in a
 * slot of the campaign's rules or in none (equipped: in the thing's file). A slot holds one thing.
 * Those who perceive the character see it (presentAt).
 */
export function decideEquip(
  input: EquipInput,
  world: {
    readonly entities: ReadonlyMap<string, Entity>;
    readonly calendar?: CalendarDef | null;
    readonly party?: readonly string[];
    /** The GM's reply (--gm-reply): a refusal may name what an NPC wears. */
    readonly gm?: boolean;
  },
  ctx: CommitContext,
): Plan<EquipOutput> | Refusal {
  const who = world.entities.get(input.who);
  if (!who)
    return refuse("UNKNOWN_ENTITY", `Nothing has the id “${input.who}”.`);
  if (!isPerson(who))
    return refuse("USAGE", `“${input.who}” is not a character or an NPC.`);
  const t = world.entities.get(input.thing);
  if (!t)
    return refuse("UNKNOWN_ENTITY", `Nothing has the id “${input.thing}”.`);
  if (t.header.kind !== "thing" || t.header.at !== who.header.id)
    return refuse(
      "NOT_CARRIED",
      `${who.header.id} does not carry ${t.header.id} in hand.`,
      `Give it to them first: bardo give ${t.header.id} --to ${who.header.id}`,
    );
  const slot = input.slot === null ? null : input.slot.trim().toLowerCase();
  if (slot !== null && !CONDITION.test(slot))
    return refuse(
      "USAGE",
      "A slot is lowercase letters, digits, - or _ (for example hand, body, neck).",
    );
  if (input.op === "unequip") {
    if (slot !== null) return refuse("USAGE", "unequip takes no --slot.");
    if (t.header.equipped === undefined)
      return refuse("NOT_EQUIPPED", `${t.header.id} is not equipped.`);
  } else {
    if (t.header.equipped !== undefined && (slot ?? true) === t.header.equipped)
      return refuse(
        "ALREADY_THERE",
        `${t.header.id} is equipped${slot === null ? "" : ` in ${slot}`} already.`,
      );
    const taken =
      slot === null
        ? undefined
        : [...world.entities.values()].find(
            (e) =>
              e.header.id !== t.header.id &&
              e.header.at === who.header.id &&
              e.header.equipped === slot,
          );
    // what an NPC wears is named only to the GM's command, never in a refusal
    if (taken)
      return world.gm === true || (world.party ?? []).includes(who.header.id)
        ? refuse(
            "SLOT_TAKEN",
            `${taken.header.id} is equipped in ${slot} already.`,
            `Unequip it first: bardo unequip ${who.header.id} ${taken.header.id}`,
          )
        : refuse("SLOT_TAKEN");
  }
  const { equipped: _was, ...rest } = t.header;
  const worn: string | true = slot ?? true;
  const header = input.op === "equip" ? { ...rest, equipped: worn } : rest;
  const witnesses = presentAt(
    who,
    world.entities,
    world.calendar ?? null,
    ctx.minute,
    world.party ?? [],
  );
  const summary =
    input.op === "equip"
      ? `${who.header.name} equipped ${t.header.name}${slot === null ? "" : ` (${slot})`}`
      : `${who.header.name} unequipped ${t.header.name}`;
  return plan({
    command: "equip",
    summary,
    data: {
      action: input.op,
      who: who.header.id,
      id: t.header.id,
      slot,
      witnesses,
    },
    changes: [{ path: t.path, content: serializeEntityFile(header, t.body) }],
    output: {
      who: who.header.id,
      thing: t.header.id,
      op: input.op,
      slot,
      witnesses,
    },
  });
}
