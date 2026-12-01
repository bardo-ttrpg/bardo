import { serializeEntityFile } from "../entity/entityFile.ts";
import { isRefusal, type Refusal, refuse } from "../errors.ts";
import { PEOPLE_KEY } from "../playerView/tongues.ts";
import type { CalendarDef } from "../time/calendar.ts";
import { minutesPerDay } from "../time/calendar.ts";
import type { Lens } from "../views/lens.ts";
import { bornName, deepDna } from "../world/deepWorld.ts";
import {
  keepWorldWords,
  PACK_PATH,
  packIssueText,
  serializePack,
} from "../world/pack.ts";
import { BUILT_IN_PACKS } from "../world/packs.ts";
import { readWorld } from "../world/reader.ts";
import {
  formatSlot,
  parseSlot,
  type RoutineSlotText,
  routineOf,
} from "../world/routineText.ts";
import { structureOf } from "../world/structure.ts";
import { regionOfPlace, type WorldData } from "../world/view.ts";
import { GEOGRAPHY_PATH, MARKETS_PATH } from "../world/worldFiles.ts";
import type { CommitContext, Entity } from "../world.ts";
import { type AddOutput, type AddWorld, decideAdd } from "./add.ts";
import { type Plan, plan } from "./plan.ts";

export interface PackUseOutput {
  readonly action: "pack";
  readonly pack: string;
  readonly path: string;
  readonly kept: {
    readonly goods: readonly string[];
    readonly terrains: readonly string[];
    /** The place, route and history kinds kept (M17). */
    readonly kinds?: readonly string[];
  };
}

export type RoutineOutput =
  | { readonly action: "resume"; readonly npc: string; readonly pinned: false }
  | {
      readonly action: "routine";
      readonly npc: string;
      readonly home: string;
      readonly slots: readonly string[];
      readonly pinned: boolean;
    };

/** A routine as the view may see it: the NPC and its home named as the view knows them. */
export const routineView = (o: RoutineOutput, lens: Lens) => ({
  action: o.action,
  npc: lens.display(o.npc),
  ...("home" in o ? { home: lens.display(o.home) } : {}),
  ...("slots" in o ? { slots: o.slots } : {}),
  pinned: o.pinned,
});
export type RoutineView = ReturnType<typeof routineView>;

/** What `world pack use` reads: the pack as it is, and the seeded world's files (null: absent). */
export interface PackUseWorld {
  readonly packText: string | null;
  readonly marketsText: string | null;
  readonly geographyText: string | null;
  /** history.md: its kinds are kept too (M17); absent in older callers. */
  readonly historyText?: string | null;
}

const listed = (words: readonly string[]) =>
  words.slice(0, 8).join(", ") + (words.length > 8 ? ", ..." : "");

/**
 * Copies a built-in pack into rules/world/pack.json. A seeded world's files keep the words
 * they were made with, so the new pack also keeps the goods and terrains they name that it
 * lacks, taken from the current pack; when it cannot, nothing is written (PACK_IN_USE).
 */
export function decidePackUse(
  name: string,
  world: PackUseWorld,
): Plan<PackUseOutput> | Refusal {
  const pack = Object.hasOwn(BUILT_IN_PACKS, name)
    ? BUILT_IN_PACKS[name]
    : undefined;
  if (!pack)
    return refuse(
      "USAGE",
      `There is no built-in pack called “${name}”.`,
      `Built-in packs: ${Object.keys(BUILT_IN_PACKS).join(", ")}.`,
    );
  const { world: read, parsed } = readWorld(
    {
      pack: world.packText,
      markets: world.marketsText,
      geography: world.geographyText,
      history: world.historyText ?? null,
    },
    undefined,
  );
  const current = parsed.pack?.ok === false ? null : read.pack;
  const { markets, geography, history } = parsed;
  const kept = keepWorldWords(pack, current, {
    goods: markets?.ok
      ? markets.doc.flatMap((m) => [...m.produces, ...m.needs])
      : [],
    terrains: geography?.ok ? geography.doc.places.map((p) => p.terrain) : [],
    places: geography?.ok
      ? geography.doc.places.flatMap((p) => p.type ?? [])
      : [],
    routes: geography?.ok ? geography.doc.routes.map((r) => r.mode) : [],
    history: history?.ok ? history.doc.map((e) => e.kind) : [],
  });
  const hint =
    "Set the pack before bardo world seed. To re-word a seeded world, bardo undo the seed and seed again; or add the goods to rules/world/pack.json by hand (any price) and run bardo check.";
  if (!kept.ok)
    return "missing" in kept
      ? refuse(
          "PACK_IN_USE",
          `The seeded world's markets (${MARKETS_PATH}) name goods the ${name} pack lacks (${listed(kept.missing)}), and ${current ? "the current pack does not hold them either" : "the current pack does not read"}, so they cannot be kept. Nothing was changed.`,
          hint,
        )
      : refuse(
          "PACK_IN_USE",
          `The ${name} pack cannot also hold the goods and terrains the seeded world's markets and map (${MARKETS_PATH}, ${GEOGRAPHY_PATH}) use: ${packIssueText(kept.issues)}. Nothing was changed.`,
          hint,
        );
  const words = [
    ...kept.kept.goods,
    ...kept.kept.terrains,
    ...(kept.kept.kinds ?? []),
  ];
  return plan({
    command: "world",
    summary: `World pack: ${name}${words.length ? ` (keeps ${listed(words)})` : ""}`,
    data: { action: "pack", pack: name, kept: kept.kept },
    changes: [{ path: PACK_PATH, content: serializePack(kept.pack) }],
    output: { action: "pack", pack: name, path: PACK_PATH, kept: kept.kept },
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
): Plan<RoutineOutput> | Refusal {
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

export interface WorldNpcInput {
  /** A polity's id (its ruler) or a faith's (one of its clergy). */
  readonly of: string;
  readonly at?: string | undefined;
  readonly id?: string | undefined;
  readonly shownAs?: string | undefined;
}

export interface WorldNpcWorld extends AddWorld {
  readonly world: WorldData;
}

/**
 * `bardo world npc <polity|faith>`: a polity's ruler at its seat, or one of a faith's clergy at
 * `--at` (else its first holy place), named by the people of the region they are born in
 * (their naming, else the region's own sounds). It is an `add` of that NPC, with facts that say
 * whom they serve: `title` and `rules` for a ruler, `role` and `faith` for clergy.
 */
/** The people an NPC is born to, as the languages module reads it (`people`: its tongue by default). */
const peopleFact = (people: string | null) =>
  people === null ? [] : [`${PEOPLE_KEY}=${people}`];

/** What world npc confirms: add's output, and whether it made a ruler or one of a faith's clergy. */
export type WorldNpcOutput = AddOutput & { readonly role: "ruler" | "clergy" };

const withRole = (
  p: Plan<AddOutput> | Refusal,
  role: WorldNpcOutput["role"],
): Plan<WorldNpcOutput> | Refusal =>
  isRefusal(p) ? p : { ...p, output: { ...p.output, role } };

export function decideWorldNpc(
  input: WorldNpcInput,
  w: WorldNpcWorld,
  ctx: CommitContext,
): Plan<WorldNpcOutput> | Refusal {
  const atlas = w.world.atlas;
  if (!atlas || w.world.seed === null) return refuse("NO_REALM");
  const dna = deepDna(w.world.seed);
  const npcs = [...w.entities.values()].filter((e) => e.header.kind === "npc");
  const peopleAt = (place: string) => {
    const region = regionOfPlace(w.world, place);
    return {
      region: region ?? place,
      people: atlas.regions.find((r) => r.id === region)?.people ?? null,
    };
  };
  const polity = atlas.polities.find((p) => p.id === input.of);
  if (polity) {
    if (npcs.some((e) => e.header.facts.rules === polity.name))
      return refuse(
        "ID_TAKEN",
        `${polity.name} has a ruler already.`,
        "bardo world --gm names them.",
      );
    return withRole(
      decideAdd(
        {
          kind: "npc",
          name: polity.ruler,
          id: input.id,
          shownAs: input.shownAs,
          at: input.at ?? polity.seat,
          facts: [
            `title=${polity.title}`,
            `rules=${polity.name}`,
            ...peopleFact(peopleAt(polity.seat).people),
          ],
        },
        w,
        ctx,
      ),
      "ruler",
    );
  }
  const faith = atlas.faiths.find((f) => f.id === input.of);
  if (!faith)
    return refuse(
      "UNKNOWN_REALM",
      `The atlas has no polity or faith “${input.of}”.`,
    );
  const at = input.at ?? faith.holy[0];
  if (at === undefined)
    return refuse("USAGE", "This faith has no holy place: pass --at <place>.");
  const born = peopleAt(at);
  const n = npcs.filter((e) => e.header.facts.faith === faith.name).length;
  const clergy = structureOf(w.world.pack).faiths.clergy;
  const made = decideAdd(
    {
      kind: "npc",
      name: bornName(
        dna,
        w.world.pack,
        born.people,
        born.region,
        `${clergy}-${faith.id}-${n}`,
        false,
      ),
      id: input.id,
      shownAs: input.shownAs,
      at,
      facts: [
        `role=${clergy}`,
        `faith=${faith.name}`,
        ...peopleFact(born.people),
      ],
    },
    w,
    ctx,
  );
  return withRole(made, "clergy");
}
