// bardo world pack use <name> and bardo world routine <npc> (bardo world seed is in
// world/seed.ts, and the world views in world/view.ts).
//
//   world pack use default|neutral      copies a built-in pack into rules/world/pack.json
//   world routine <npc> --home <place> --slot "08:00-18:00 <place> [Weekday, Weekday]"...
//                                        writes the NPC's routine into its front matter
//   world routine <npc> --resume         clears pinned: the NPC keeps to its routine again
import { serializeEntityFile } from "../entity/entityFile.ts";
import { type Refusal, refuse } from "../errors.ts";
import type { CalendarDef } from "../time/calendar.ts";
import { minutesPerDay } from "../time/calendar.ts";
import { PACK_PATH, serializePack } from "../world/pack.ts";
import { BUILT_IN_PACKS } from "../world/packs.ts";
import {
  formatSlot,
  parseSlot,
  type RoutineSlotText,
  routineOf,
} from "../world/routineText.ts";
import type { Entity } from "../world.ts";
import { type Plan, plan } from "./plan.ts";

export function decidePackUse(name: string): Plan | Refusal {
  const pack = Object.hasOwn(BUILT_IN_PACKS, name)
    ? BUILT_IN_PACKS[name]
    : undefined;
  if (!pack)
    return refuse(
      "USAGE",
      `There is no built-in pack called “${name}”.`,
      `Built-in packs: ${Object.keys(BUILT_IN_PACKS).join(", ")}.`,
    );
  return plan({
    command: "world",
    summary: `World pack: ${name}`,
    data: { action: "pack", pack: name },
    changes: [{ path: PACK_PATH, content: serializePack(pack) }],
    output: { action: "pack", pack: name, path: PACK_PATH },
  });
}

const npcOf = (
  entities: ReadonlyMap<string, Entity>,
  id: string,
): Entity | Refusal => {
  const e = entities.get(id);
  if (!e) return refuse("UNKNOWN_ENTITY", `No NPC has the id “${id}”.`);
  if (e.header.kind !== "npc")
    return refuse("NOT_A_CHARACTER", `“${id}” is not an NPC.`);
  return e;
};

const ROUTINE_WHY: Record<string, string> = {
  BAD_SLOT: "a slot runs past the end of the day",
  OVERLAP: "two slots overlap on the same day",
  TOO_MANY_SLOTS: "it has more than 12 slots",
  BAD_ID: "a place id is not valid",
  BAD_CALENDAR: "the calendar's day cannot hold it",
  UNKNOWN_WEEKDAY: "a weekday is not one of the calendar's",
  NO_CALENDAR: "weekdays need a calendar (rules/world/calendar.md)",
};

export function decideRoutine(
  input: {
    readonly npc: string;
    readonly home: string | null;
    readonly slots: readonly string[];
    readonly resume: boolean;
  },
  world: {
    readonly entities: ReadonlyMap<string, Entity>;
    readonly calendar: CalendarDef | null;
  },
): Plan | Refusal {
  const e = npcOf(world.entities, input.npc);
  if ("_tag" in e) return e;
  if (input.resume) {
    if (input.home !== null || input.slots.length)
      return refuse("USAGE", "--resume takes no --home or --slot.");
    if (e.header.routine === undefined)
      return refuse(
        "NO_ROUTINE",
        `${e.header.name} has no routine to resume.`,
        "Give one with bardo world routine <npc> --home <place> --slot ...",
      );
    const { pinned: _pinned, ...header } = e.header;
    return plan({
      command: "world",
      summary: `${e.header.name} keeps to their routine again`,
      data: { action: "resume", npc: e.header.id },
      changes: [{ path: e.path, content: serializeEntityFile(header, e.body) }],
      output: { action: "resume", npc: e.header.id, pinned: false },
    });
  }
  if (input.home === null)
    return refuse("USAGE", "Give the routine's --home <place>.");
  const placeRefusal = (id: string) => {
    const p = world.entities.get(id);
    if (!p) return refuse("UNKNOWN_ENTITY", `No place has the id “${id}”.`);
    if (p.header.kind !== "place")
      return refuse("NOT_A_PLACE", `“${id}” is not a place.`);
    return null;
  };
  const bad = placeRefusal(input.home);
  if (bad) return bad;
  const slots: RoutineSlotText[] = [];
  for (const text of input.slots) {
    const s = parseSlot(text);
    if (!s)
      return refuse(
        "BAD_ROUTINE",
        "A --slot looks like 08:00-18:00 <place> or 08:00-18:00 <place> Moonday, Restday.",
      );
    const p = placeRefusal(s.place);
    if (p) return p;
    slots.push(s);
  }
  const routine = { home: input.home, slots };
  const checked = routineOf(e.header.id, routine, world.calendar);
  if (!checked.ok)
    return refuse(
      "BAD_ROUTINE",
      `The routine cannot be used: ${ROUTINE_WHY[checked.code] ?? checked.code} (a day has ${minutesPerDay(world.calendar) / 60} hours).`,
    );
  return plan({
    command: "world",
    summary: `Routine for ${e.header.name}: home ${input.home}${slots.length ? `; ${slots.map(formatSlot).join("; ")}` : ""}`,
    data: { action: "routine", npc: e.header.id, home: input.home },
    changes: [
      {
        path: e.path,
        content: serializeEntityFile({ ...e.header, routine }, e.body),
      },
    ],
    output: {
      action: "routine",
      npc: e.header.id,
      home: input.home,
      slots: slots.map(formatSlot),
      pinned: e.header.pinned === true,
    },
  });
}
