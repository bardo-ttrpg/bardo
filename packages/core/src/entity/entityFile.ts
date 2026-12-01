import { isValidId } from "../campaign/path.ts";
import { groupAt, isMember, isStringArray } from "../guards.ts";
import {
  ATTITUDES,
  isAttitude,
  MAX_BOND_NOTE,
  parseBondKey,
} from "../playerView/bonds.ts";
import { hasControl, utf8Length } from "../text.ts";
import {
  formatSlot,
  parseSlot,
  type RoutineSlotText,
  type RoutineText,
} from "../world/routineText.ts";
import {
  isProfileField,
  PROFILE_FIELDS,
  type Profile,
  profileFieldError,
} from "./profile.ts";
export type Scalar = string | number | boolean;
export type EntityKind = "character" | "npc" | "place" | "thing" | "faction";
export const ENTITY_KINDS: readonly EntityKind[] = [
  "character",
  "npc",
  "place",
  "thing",
  "faction",
];

/** What kind of way an exit is: how fast it goes, and how much the weather slows it (travel/leg.ts). */
/** A kind of way: a route kind of the world pack (world/structure.ts); road, trail and river are the fantasy pack's. */
export type WayKind = string;
export const WAY_KINDS: readonly WayKind[] = ["road", "trail", "river"];
/** A crossing on the way, which adds its own time to the leg. */
export type WayCrossing = "ford" | "bridge" | "ferry" | "pass";
export const WAY_CROSSINGS: readonly WayCrossing[] = [
  "ford",
  "bridge",
  "ferry",
  "pass",
];

export interface Exit {
  readonly to: string;
  readonly minutes: number | null;
  readonly kind?: WayKind;
  readonly crossing?: WayCrossing;
  /** A hidden way: no player view shows it until one of its characters discovers it (world/ways.ts). */
  readonly hidden?: true;
}

export type EntityHeader = {
  kind: EntityKind;
  id: string;
  name: string;
  shownAs?: string;
  aliases?: string[];
  at: string | null;
  pinned?: true;
  /** A secret place: no player view shows it, or a way to it, until one of its characters discovers it. */
  hidden?: true;
  /** A thing's count, when it is more than one (a stack: "3 torches"). */
  quantity?: number;
  /** A container: how many things it holds, a stack counting by its quantity (inventory.ts). */
  capacity?: number;
  /** A thing worn or held ready by the one who carries it: the slot it is in, or true for none. */
  equipped?: string | true;
  exits: Exit[];
  routine?: RoutineText;
  /** How the GM plays them (a party character's: how the player plays them): profile.ts. */
  profile?: Profile;
  /**
   * A `profile:` block an older Bardo kept as an unknown line, which is not a profile this one
   * reads: kept as it is (in `extra`), and `bardo profile` will not write over it.
   */
  unreadProfile?: true;
  facts: Record<string, Scalar>;
  counters: Record<string, number>;
  conditions: string[];
  managed: Record<string, Scalar>;
  secret: Record<string, Scalar>;
  extra: string[];
};

export class EntityFileError extends Error {
  readonly code: string;
  readonly line: number | undefined;
  constructor(input: { code: string; message: string; line?: number }) {
    super(input.message);
    this.name = "EntityFileError";
    this.code = input.code;
    this.line = input.line;
  }
}

function fail(code: string, message: string, line?: number): never {
  throw new EntityFileError({
    code,
    message,
    ...(line === undefined ? {} : { line }),
  });
}

export const MAX_ENTITY_FILE_BYTES = 64 * 1024;
export const MAX_ENTITIES = 10_000;
export const MAX_EXITS = 64;
export const MAX_CONDITIONS = 32;
/** The largest stack a thing can be. */
export const MAX_QUANTITY = 1_000_000;
/** How many of a thing there are: 1 unless it is a stack. */
export const quantityOf = (h: Pick<EntityHeader, "quantity">) =>
  h.quantity ?? 1;
export const CONDITION = /^[a-z][a-z0-9_-]{0,39}$/;
/** The most things a container holds. */
export const MAX_CAPACITY = 1_000_000;
const MAX_MINUTES = 100_000;

const reserved =
  /^(check|location|holder|owner|inventory|status|mechanics|rule|awareness|knowledge|time|communication|dialogue|relationship|investigation|progress)(\.|$)/;
export const isManagedKey = (key: string) => reserved.test(key);
/** The kinds that have a profile (profile.ts). */
export const hasProfile = (kind: EntityKind) =>
  kind === "character" || kind === "npc" || kind === "faction";

export const validKey = (key: string) => /^[a-z][a-z0-9_.-]{0,79}$/.test(key);
const bare = /^[a-z][a-z0-9_.-]{0,79}$/;
const MAX_STRING = 500;

function scalar(raw: string, line: number): Scalar {
  const text = raw.trim();
  if (text === "true") return true;
  if (text === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(text)) {
    const n = Number(text);
    if (!Number.isFinite(n))
      fail("BAD_VALUE", "That number is not valid.", line);
    return n;
  }
  if (text.startsWith('"')) {
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      value = undefined;
    }
    if (typeof value === "string") {
      if (value.length > MAX_STRING)
        fail("VALUE_TOO_LONG", "A value is longer than 500 characters.", line);
      return value;
    }
  }
  return fail(
    "BAD_VALUE",
    'Values must be "text in quotes", a number, true or false.',
    line,
  );
}

const INVISIBLE_HINT =
  "holds a control or invisible character (such as a zero-width space, a bidi control or a soft hyphen). Retype it without one.";
const refuseInvisible = (field: string, line: number) =>
  fail("INVISIBLE_CHARACTER", `${field} ${INVISIBLE_HINT}`, line);

/** A `capacity:` value this Bardo reads: a whole number from 1; null for any other. */
const capacityOf = (value: string): number | null =>
  /^\d{1,7}$/.test(value) && Number(value) >= 1 && Number(value) <= MAX_CAPACITY
    ? Number(value)
    : null;

/** An `equipped:` value this Bardo reads: true, or a quoted slot name; null for any other. */
const equippedOf = (value: string): string | true | null => {
  if (value === "true") return true;
  if (!value.startsWith('"')) return null;
  try {
    const v: unknown = JSON.parse(value);
    return typeof v === "string" && CONDITION.test(v) ? v : null;
  } catch {
    return null;
  }
};

export const quote = (value: Scalar) =>
  typeof value === "string" ? JSON.stringify(value) : String(value);

export function parseEntityFile(text: string): {
  header: EntityHeader | null;
  body: string;
} {
  if (utf8Length(text) > MAX_ENTITY_FILE_BYTES)
    fail("TOO_LARGE", "The file is larger than 64 KB.");
  const normalized = text.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return { header: null, body: text };
  if (!/^bardo:/m.test(normalized.split("\n").slice(0, 200).join("\n")))
    return { header: null, body: text };
  const end = normalized.indexOf("\n---\n", 3);
  const closed =
    end >= 0 ? end : normalized.endsWith("\n---") ? normalized.length - 4 : -1;
  if (closed < 0)
    return fail(
      "UNTERMINATED_HEADER",
      "The header is missing its closing --- line.",
    );
  const headLines = normalized.slice(4, closed + 1).split("\n");
  if (headLines[headLines.length - 1] === "") headLines.pop();
  const body = normalized.slice(Math.min(closed + 5, normalized.length));
  const header: EntityHeader = {
    kind: "npc",
    id: "",
    name: "",
    at: null,
    exits: [],
    facts: {},
    counters: {},
    conditions: [],
    managed: {},
    secret: {},
    extra: [],
  };
  let kindSeen = false;
  let block:
    | "facts"
    | "counters"
    | "managed"
    | "secret"
    | "exits"
    | "conditions"
    | "routine"
    | "profile"
    | "extra"
    | null = null;
  let profileBlock: { raw: string; line: number }[] | null = null;
  // a profile: block is read whole when it ends: a block that is not a profile is an older
  // Bardo's unknown line, kept as it was
  const endProfile = () => {
    if (profileBlock === null) return;
    const [head, ...rows] = profileBlock;
    profileBlock = null;
    const profile: Record<string, string> = {};
    let readable = rows.length > 0;
    for (const r of rows) {
      const m = /^ {2}([a-z]+): (.*)$/.exec(r.raw);
      const field = m?.[1] ?? "";
      if (!m || !isProfileField(field) || Object.hasOwn(profile, field)) {
        readable = false;
        break;
      }
      let value: unknown;
      try {
        value = JSON.parse((m[2] ?? "").trim());
      } catch {
        value = undefined;
      }
      if (typeof value !== "string") {
        readable = false;
        break;
      }
      const bad = profileFieldError(value);
      if (bad !== null) fail("BAD_PROFILE", `profile ${field}: ${bad}`, r.line);
      profile[field] = value;
    }
    if (readable) header.profile = profile;
    else {
      header.unreadProfile = true;
      header.extra.push(...[head, ...rows].flatMap((r) => (r ? [r.raw] : [])));
    }
  };
  let routineHome: string | null = null;
  const routineSlots: RoutineSlotText[] = [];
  for (const [index, rawLine] of headLines.entries()) {
    const line = index + 2;
    if (rawLine.trim() === "" || rawLine.trimStart().startsWith("#")) continue;
    if (/[\u2028\u2029]/.test(rawLine)) {
      const field = /^(name|shown_as|aliases):/.exec(rawLine)?.[1];
      if (field) refuseInvisible(field, line);
      if (block === "secret" && rawLine.startsWith("  "))
        refuseInvisible("A secret: value", line);
    }
    if (block === "profile" && rawLine.startsWith(" ")) {
      profileBlock?.push({ raw: rawLine, line });
      continue;
    }
    if (block === "extra" && rawLine.startsWith(" ")) {
      header.extra.push(rawLine);
      continue;
    }
    if (block === "exits" && rawLine.startsWith("  ")) {
      const m =
        /^ {2}- ([a-z][a-z0-9_.-]{0,79})(?:: ?(\d{1,6}))?((?: +(?:way=)?[a-z][a-z0-9-]{0,23})*)\s*$/.exec(
          rawLine,
        );
      const marks = exitMarks((m?.[3] ?? "").trim());
      if (!m || marks === null)
        fail(
          "BAD_EXITS",
          "An exit looks like  - place-id  or  - place-id: 20, then its kind of way (road, trail, river, or way=<a kind of the world pack>), a crossing (ford, bridge, ferry or pass) and hidden, each at most once.",
          line,
        );
      const to = groupAt(m, 1);
      if (header.exits.some((e) => e.to === to))
        fail("DUPLICATE_KEY", "An exit appears twice.", line);
      const minutes = m[2] === undefined ? null : Number(m[2]);
      if (minutes !== null && minutes > MAX_MINUTES)
        fail("BAD_EXITS", "A leg takes at most 100,000 minutes.", line);
      if (header.exits.length >= MAX_EXITS)
        fail("BAD_EXITS", "At most 64 exits.", line);
      header.exits.push({ to, minutes, ...marks });
      continue;
    }
    if (block === "routine" && rawLine.startsWith("  ")) {
      const home = /^ {2}home: ([a-z][a-z0-9_-]{0,63})\s*$/.exec(rawLine);
      if (home) {
        if (routineHome !== null)
          fail("DUPLICATE_KEY", "The routine names its home twice.", line);
        routineHome = groupAt(home, 1);
        continue;
      }
      const m = /^ {2}- (.+)$/.exec(rawLine);
      const slot = m ? parseSlot(groupAt(m, 1)) : null;
      if (!slot)
        fail(
          "BAD_ROUTINE",
          "A routine holds  home: place-id  and slots like  - 08:00-18:00 place-id  or  - 08:00-18:00 place-id Moonday, Restday",
          line,
        );
      if (routineSlots.length >= 12)
        fail("BAD_ROUTINE", "A routine holds at most 12 slots.", line);
      routineSlots.push(slot);
      continue;
    }
    if (block === "conditions" && rawLine.startsWith("  ")) {
      const m = /^ {2}- (\S+)\s*$/.exec(rawLine);
      const name = m ? groupAt(m, 1) : "";
      if (!m || !CONDITION.test(name))
        fail(
          "BAD_CONDITIONS",
          "A condition looks like  - prone  (lowercase letters, digits, - or _).",
          line,
        );
      if (header.conditions.includes(name))
        fail("DUPLICATE_KEY", "A condition appears twice.", line);
      if (header.conditions.length >= MAX_CONDITIONS)
        fail("BAD_CONDITIONS", "At most 32 conditions.", line);
      header.conditions.push(name);
      continue;
    }
    if (rawLine.startsWith("  ") && !rawLine.startsWith("   ")) {
      const m = /^ {2}([^:\s][^:]*): ?(.*)$/.exec(rawLine);
      if (
        !block ||
        block === "exits" ||
        block === "conditions" ||
        block === "routine" ||
        block === "profile" ||
        block === "extra" ||
        !m
      )
        fail("BAD_LINE", "This line is not understood.", line);
      const key = (m[1] ?? "").trim();
      if (!validKey(key)) fail("BAD_KEY", "A key is not a valid name.", line);
      const target = header[block];
      if (key in target) fail("DUPLICATE_KEY", "A key appears twice.", line);
      const value = scalar(m[2] ?? "", line);
      if (block === "secret" && typeof value === "string" && hasControl(value))
        refuseInvisible("A secret: value", line);
      if (block === "counters") {
        if (typeof value !== "number" || !Number.isSafeInteger(value))
          fail("BAD_VALUE", "A counter must be a whole number.", line);
        header.counters[key] = value;
      } else header[block][key] = value;
      continue;
    }
    const top = /^([A-Za-z_][A-Za-z0-9_-]*):(?: (.*))?$/.exec(rawLine);
    if (!top) fail("BAD_LINE", "This line is not understood.", line);
    const key = groupAt(top, 1);
    const value = (top[2] ?? "").trim();
    endProfile();
    block = null;
    switch (key) {
      case "profile":
        if (value !== "" || header.profile !== undefined) {
          header.extra.push(rawLine);
          block = "extra";
          break;
        }
        profileBlock = [{ raw: rawLine, line }];
        block = "profile";
        break;
      case "bardo":
        if (!isMember(ENTITY_KINDS, value))
          fail(
            "BAD_KIND",
            "bardo must be character, npc, place, thing or faction.",
            line,
          );
        header.kind = value;
        kindSeen = true;
        break;
      case "id":
        if (!isValidId(value))
          fail(
            "BAD_ID",
            "id must be lowercase letters, digits, _ or -, start with a letter, be at most 64 characters, and not be a reserved device name.",
            line,
          );
        header.id = value;
        break;
      case "name":
      case "shown_as": {
        const v = scalar(value, line);
        if (typeof v !== "string" || v.trim() === "")
          fail("BAD_NAME", `${key} must be text in quotes.`, line);
        if (hasControl(v)) refuseInvisible(key, line);
        if (key === "name") header.name = v;
        else header.shownAs = v;
        break;
      }
      case "aliases": {
        let aliases: unknown;
        try {
          aliases = JSON.parse(value);
        } catch {
          fail(
            "BAD_ALIASES",
            "aliases must be a JSON list of quoted names.",
            line,
          );
        }
        if (
          Array.isArray(aliases) &&
          aliases.some((a) => typeof a === "string" && hasControl(a))
        )
          refuseInvisible("aliases", line);
        if (
          !isStringArray(aliases) ||
          aliases.length > 8 ||
          aliases.some((alias) => !alias.trim() || alias.length > 80)
        )
          fail("BAD_ALIASES", "Use up to eight short names.", line);
        header.aliases = aliases.map((name) => name.normalize("NFC"));
        break;
      }
      case "at":
        if (!bare.test(value))
          fail("BAD_REFERENCE", "at must be the id of another entity.", line);
        header.at = value;
        break;
      case "exits": {
        if (value === "") {
          block = "exits";
          break;
        }
        const m = /^\[(.*)\]$/.exec(value);
        if (!m)
          fail(
            "BAD_EXITS",
            "exits must be followed by indented - place-id lines.",
            line,
          );
        const items = (m[1] ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        if (items.some((s) => !bare.test(s)))
          fail("BAD_EXITS", "exits must list place ids.", line);
        if (new Set(items).size !== items.length)
          fail("DUPLICATE_KEY", "An exit appears twice.", line);
        header.exits = items.map((to) => ({ to, minutes: null }));
        break;
      }
      case "routine":
        if (value !== "")
          fail(
            "BAD_ROUTINE",
            "routine: must be followed by indented home: and - slot lines.",
            line,
          );
        if (
          header.routine !== undefined ||
          routineHome !== null ||
          routineSlots.length
        )
          fail("DUPLICATE_KEY", "routine: appears twice.", line);
        block = "routine";
        header.routine = { home: "", slots: [] };
        break;
      case "quantity": {
        const n = Number(value);
        if (!/^\d{1,7}$/.test(value) || n < 1 || n > MAX_QUANTITY)
          fail(
            "BAD_VALUE",
            `quantity: is a whole number from 1 to ${MAX_QUANTITY}.`,
            line,
          );
        if (header.quantity !== undefined)
          fail("DUPLICATE_KEY", "quantity: appears twice.", line);
        if (n > 1) header.quantity = n;
        else header.quantity = 1;
        break;
      }
      case "capacity":
      case "equipped": {
        // an older Bardo kept such a line as an unknown one: one this Bardo does not read as its
        // own stays as it was
        const read = key === "capacity" ? capacityOf(value) : equippedOf(value);
        if (
          read === null ||
          header[key] !== undefined ||
          (kindSeen && header.kind !== "thing")
        ) {
          header.extra.push(rawLine);
          block = "extra";
          break;
        }
        if (key === "capacity") header.capacity = read as number;
        else header.equipped = read as string | true;
        break;
      }
      case "pinned":
        if (value !== "true")
          fail("BAD_VALUE", "pinned: is true or left out.", line);
        header.pinned = true;
        break;
      case "hidden":
        // an older Bardo kept any hidden: line as an unknown one: only a place's own
        // hidden: true is read, and anything else stays as it was
        if (value !== "true" || header.hidden) {
          header.extra.push(rawLine);
          block = "extra";
          break;
        }
        header.hidden = true;
        break;
      case "conditions":
        if (value !== "")
          fail(
            "BAD_CONDITIONS",
            "conditions: must be followed by indented - name lines.",
            line,
          );
        block = "conditions";
        break;
      case "facts":
      case "counters":
      case "managed":
      case "secret":
        if (value !== "")
          fail(
            "BAD_BLOCK",
            `${key}: must be followed by indented lines.`,
            line,
          );
        block = key;
        break;
      default:
        header.extra.push(rawLine);
        block = "extra";
    }
  }
  endProfile();
  if (!kindSeen)
    fail("MISSING_KIND", "The header needs a line like  bardo: npc");
  if (!header.id) fail("MISSING_ID", "The header needs a line like  id: ide");
  if (!header.name) header.name = header.id;
  for (const [key, value] of Object.entries(header.facts)) {
    if (!isManagedKey(key)) continue;
    const bond = parseBondKey(key);
    if (bond === null)
      fail(
        "MANAGED_KEY",
        `A fact uses the key “${key}”, which Bardo manages: rename that fact.`,
      );
    if (
      bond.part === "attitude"
        ? !isAttitude(value)
        : bond.part === "note"
          ? typeof value !== "string" || value.length > MAX_BOND_NOTE
          : value !== true &&
            (typeof value !== "string" || value.length > MAX_BOND_NOTE)
    )
      fail(
        "BAD_VALUE",
        `${key} must be ${bond.part === "attitude" ? `an attitude (${ATTITUDES.join(", ")})` : bond.part === "note" ? "a quoted note" : "true or a quoted rank"}.`,
      );
  }
  if (header.routine !== undefined) {
    if (routineHome === null)
      fail("BAD_ROUTINE", "A routine needs a line like  home: place-id");
    header.routine = { home: routineHome, slots: routineSlots };
  }
  if (header.kind !== "npc" && (header.routine || header.pinned))
    fail("BAD_ROUTINE", "Only NPCs have a routine or pinned:.");
  if (header.kind !== "place" && header.exits.length > 0)
    fail("BAD_EXITS", "Only places have exits.");
  if (header.profile !== undefined && !hasProfile(header.kind))
    fail("BAD_PROFILE", "Only characters, NPCs and factions have a profile:.");
  if (header.quantity !== undefined && header.kind !== "thing")
    fail("BAD_VALUE", "Only things have a quantity:.");
  if (header.quantity === 1) delete header.quantity;
  if (header.kind !== "thing") {
    // only a thing holds things or is worn: another kind's line is an older Bardo's unknown one
    if (header.capacity !== undefined)
      header.extra.push(`capacity: ${header.capacity}`);
    if (header.equipped !== undefined)
      header.extra.push(`equipped: ${quote(header.equipped)}`);
    delete header.capacity;
    delete header.equipped;
  }
  if (header.hidden && header.kind !== "place") {
    delete header.hidden;
    header.extra.push("hidden: true");
  }
  if (header.kind === "place" && header.at !== null)
    fail("BAD_REFERENCE", "A place has no at: line.");
  if (header.kind === "faction" && header.at !== null)
    fail("BAD_REFERENCE", "A faction stands nowhere: it has no at: line.");
  return { header, body };
}

export function serializeEntityFile(
  header: EntityHeader,
  body: string,
): string {
  const lines = [
    "---",
    `bardo: ${header.kind}`,
    `id: ${header.id}`,
    `name: ${quote(header.name)}`,
    ...(header.shownAs !== undefined
      ? [`shown_as: ${quote(header.shownAs)}`]
      : []),
    ...(header.aliases?.length
      ? [`aliases: ${JSON.stringify(header.aliases)}`]
      : []),
  ];
  if (header.at !== null) lines.push(`at: ${header.at}`);
  if (header.pinned) lines.push("pinned: true");
  if (header.hidden) lines.push("hidden: true");
  if (header.quantity !== undefined && header.quantity > 1)
    lines.push(`quantity: ${header.quantity}`);
  if (header.capacity !== undefined) lines.push(`capacity: ${header.capacity}`);
  if (header.equipped !== undefined)
    lines.push(`equipped: ${quote(header.equipped)}`);
  if (header.exits.length) {
    lines.push("exits:");
    for (const e of header.exits) lines.push(exitLine(e));
  }
  if (header.routine) {
    lines.push("routine:", `  home: ${header.routine.home}`);
    for (const s of header.routine.slots) lines.push(`  - ${formatSlot(s)}`);
  }
  if (header.profile) {
    const fields = PROFILE_FIELDS.filter(
      (f) => header.profile?.[f] !== undefined,
    );
    if (fields.length) {
      lines.push("profile:");
      for (const f of fields)
        lines.push(`  ${f}: ${JSON.stringify(header.profile[f])}`);
    }
  }
  const block = (name: string, values: Record<string, Scalar>) => {
    const keys = Object.keys(values).sort();
    if (!keys.length) return;
    lines.push(`${name}:`);
    for (const key of keys)
      lines.push(`  ${key}: ${quote(values[key] as Scalar)}`);
  };
  block("facts", header.facts);
  block("counters", header.counters);
  if (header.conditions.length) {
    lines.push("conditions:");
    for (const c of header.conditions) lines.push(`  - ${c}`);
  }
  block("managed", header.managed);
  block("secret", header.secret);
  lines.push(...header.extra, "---");
  return `${lines.join("\n")}\n${body}`;
}

/** An exit's line in its place's header: `  - mill: 20 trail ford hidden`. */
export const exitLine = (e: Exit) =>
  [
    e.minutes === null ? `  - ${e.to}` : `  - ${e.to}: ${e.minutes}`,
    ...(e.kind ? [isMember(WAY_KINDS, e.kind) ? e.kind : `way=${e.kind}`] : []),
    ...(e.crossing ? [e.crossing] : []),
    ...(e.hidden ? ["hidden"] : []),
  ].join(" ");

/**
 * The words after an exit's minutes: its kind, crossing and hidden mark, each at most once; null
 * when they are not. A kind is its own field, `way=<kind>`, so a pack's kind named like a mark
 * (`way=ferry`, `way=hidden`) is never read as one; road, trail and river may stand bare, as
 * every file before M17 wrote them.
 */
function exitMarks(
  words: string,
): Pick<Exit, "kind" | "crossing" | "hidden"> | null {
  const out: { kind?: WayKind; crossing?: WayCrossing; hidden?: true } = {};
  for (const w of words === "" ? [] : words.split(/ +/)) {
    if (isMember(WAY_CROSSINGS, w)) {
      if (out.crossing !== undefined) return null;
      out.crossing = w;
    } else if (w === "hidden") {
      if (out.hidden !== undefined) return null;
      out.hidden = true;
    } else if (w.startsWith("way=") && out.kind === undefined)
      out.kind = w.slice(4);
    else if (isMember(WAY_KINDS, w) && out.kind === undefined) out.kind = w;
    else return null;
  }
  return out;
}

const folders: Record<EntityKind, string> = {
  character: "characters",
  npc: "npcs",
  place: "places",
  thing: "things",
  faction: "factions",
};
export const folderFor = (kind: EntityKind) => folders[kind];
/**
 * factions/ is where the factions module keeps its factions, and a campaign from before it may
 * hold a folder of its own there, which Bardo never read. Only a faction's file there reads as an
 * entity: one that does not parse, has no header, is another kind's, or has an id another file
 * holds is skipped (check names it), so a file there never fails a command (review m11 P3-1).
 * The other folders are read first, so they keep an id a file here shares.
 */
export const SHARED_FOLDER = "factions";
export const ENTITY_FOLDERS = Object.values(folders);
export const kindForFolder = (folder: string): EntityKind | undefined =>
  ENTITY_KINDS.find((k) => folders[k] === folder);
