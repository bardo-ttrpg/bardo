// Error messages never quote the file's keys or values (they may be secret): codes and line
// numbers only.
//
// The text form of a campaign entity (character, NPC, place or thing), ported from the old
// storyteller package. The file is the canonical record: its header holds the mechanical
// facts, its body is free prose that players and agents may edit at will. The reader accepts
// a strict, small subset of YAML so ordinary editing stays safe; anything it does not
// understand is kept and written back unchanged.
//
//   ---
//   bardo: npc
//   id: ide
//   name: "Sister Ide"
//   shown_as: "a hooded pilgrim"
//   at: lantern-inn
//   facts:
//     mood: "wary"
//   counters:
//     hp: 8
//   secret:
//     carries: "the stolen bell"
//   ---
//   Prose…
//
//   ## GM only
//   Prose only the GM sees.
//
// Places list their exits in block form, each with an optional leg time in minutes:
//
//   exits:
//     - square
//     - old-mill: 20
import { hasControl, utf8Length } from "../text.ts";
import {
  formatSlot,
  parseSlot,
  type RoutineSlotText,
  type RoutineText,
} from "../world/routineText.ts";
export type Scalar = string | number | boolean;
export type EntityKind = "character" | "npc" | "place" | "thing";
export const ENTITY_KINDS: readonly EntityKind[] = [
  "character",
  "npc",
  "place",
  "thing",
];

export interface Exit {
  readonly to: string;
  readonly minutes: number | null;
}

export type EntityHeader = {
  kind: EntityKind;
  id: string;
  name: string;
  // What someone who has not learned the name sees instead ("a hooded pilgrim").
  shownAs?: string;
  aliases?: string[];
  // Where a character, NPC or thing is: a place id, or for a thing also its holder's id.
  at: string | null;
  // An NPC that keeps to its at: whatever its routine says (bardo move sets it).
  pinned?: true;
  exits: Exit[];
  // An NPC's usual day (world/routineText.ts).
  routine?: RoutineText;
  facts: Record<string, Scalar>;
  // Whole numbers commands change (hit points, supplies, ...).
  counters: Record<string, number>;
  // Conditions the rules give it (prone, frightened, ...): bardo condition adds and removes.
  conditions: string[];
  // Lines Bardo's rules own. Readable, but an edit to them is not trusted.
  managed: Record<string, Scalar>;
  // Facts only the GM may use; never shown in a player view.
  secret: Record<string, Scalar>;
  // Unrecognised lines, preserved verbatim.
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
export const MAX_ENTITIES = 2000;
export const MAX_EXITS = 64;
export const MAX_CONDITIONS = 32;
export const CONDITION = /^[a-z][a-z0-9_-]{0,39}$/;
const MAX_MINUTES = 100_000;

// Engine-owned fact keys. The key alone decides, so it cannot be gamed by a value.
const reserved =
  /^(check|location|holder|owner|inventory|status|mechanics|rule|awareness|knowledge|time|communication|dialogue|relationship|investigation|progress)(\.|$)/;
export const isManagedKey = (key: string) => reserved.test(key);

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

// Protected metadata (name, shown_as, aliases, secret: values) may not hold a control or
// invisible character: output strips them, so a protection that held one could never match what
// a player view prints (review m2 r4 F2). The message names the field and quotes no value.
const INVISIBLE_HINT =
  "holds a control or invisible character (such as a zero-width space, a bidi control or a soft hyphen). Retype it without one.";
const refuseInvisible = (field: string, line: number) =>
  fail("INVISIBLE_CHARACTER", `${field} ${INVISIBLE_HINT}`, line);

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
  // Ordinary notes may carry their own front matter; only a bardo: line makes a file
  // an entity.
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
    | "extra"
    | null = null;
  let routineHome: string | null = null;
  const routineSlots: RoutineSlotText[] = [];
  for (const [index, rawLine] of headLines.entries()) {
    const line = index + 2;
    if (rawLine.trim() === "" || rawLine.trimStart().startsWith("#")) continue;
    // A raw line or paragraph separator ends a line for the patterns below, which would call
    // the line not understood: in protected metadata, name the field instead (r4 F2).
    if (/[\u2028\u2029]/.test(rawLine)) {
      const field = /^(name|shown_as|aliases):/.exec(rawLine)?.[1];
      if (field) refuseInvisible(field, line);
      if (block === "secret" && rawLine.startsWith("  "))
        refuseInvisible("A secret: value", line);
    }
    if (block === "extra" && rawLine.startsWith(" ")) {
      header.extra.push(rawLine);
      continue;
    }
    if (block === "exits" && rawLine.startsWith("  ")) {
      const m = /^ {2}- ([a-z][a-z0-9_.-]{0,79})(?:: ?(\d{1,6}))?\s*$/.exec(
        rawLine,
      );
      if (!m)
        fail(
          "BAD_EXITS",
          "An exit looks like  - place-id  or  - place-id: 20",
          line,
        );
      const to = m[1] as string;
      if (header.exits.some((e) => e.to === to))
        fail("DUPLICATE_KEY", "An exit appears twice.", line);
      const minutes = m[2] === undefined ? null : Number(m[2]);
      if (minutes !== null && minutes > MAX_MINUTES)
        fail("BAD_EXITS", "A leg takes at most 100,000 minutes.", line);
      if (header.exits.length >= MAX_EXITS)
        fail("BAD_EXITS", "At most 64 exits.", line);
      header.exits.push({ to, minutes });
      continue;
    }
    if (block === "routine" && rawLine.startsWith("  ")) {
      const home = /^ {2}home: ([a-z][a-z0-9_-]{0,63})\s*$/.exec(rawLine);
      if (home) {
        if (routineHome !== null)
          fail("DUPLICATE_KEY", "The routine names its home twice.", line);
        routineHome = home[1] as string;
        continue;
      }
      const m = /^ {2}- (.+)$/.exec(rawLine);
      const slot = m ? parseSlot(m[1] as string) : null;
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
      if (!m || !CONDITION.test(m[1] as string))
        fail(
          "BAD_CONDITIONS",
          "A condition looks like  - prone  (lowercase letters, digits, - or _).",
          line,
        );
      const name = m[1] as string;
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
    const key = top[1] as string;
    const value = (top[2] ?? "").trim();
    block = null;
    switch (key) {
      case "bardo":
        if (!ENTITY_KINDS.includes(value as EntityKind))
          fail(
            "BAD_KIND",
            "bardo must be character, npc, place or thing.",
            line,
          );
        header.kind = value as EntityKind;
        kindSeen = true;
        break;
      case "id":
        if (!bare.test(value))
          fail("BAD_ID", "id must be lowercase letters, digits, . _ -", line);
        header.id = value;
        break;
      case "name":
      case "shown_as": {
        const v = scalar(value, line);
        if (typeof v !== "string" || v.trim() === "")
          fail("BAD_NAME", `${key} must be text in quotes.`, line);
        if (hasControl(v as string)) refuseInvisible(key, line);
        if (key === "name") header.name = v as string;
        else header.shownAs = v as string;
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
          !Array.isArray(aliases) ||
          aliases.length > 8 ||
          aliases.some(
            (alias) =>
              typeof alias !== "string" ||
              !alias.trim() ||
              alias.length > 80 ||
              // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are the point
              /[\u0000-\u001f]/.test(alias),
          )
        )
          fail("BAD_ALIASES", "Use up to eight short names.", line);
        header.aliases = (aliases as string[]).map((name) =>
          name.normalize("NFC"),
        );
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
        // The older inline form, [place-a, place-b], is still read.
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
      case "pinned":
        if (value !== "true")
          fail("BAD_VALUE", "pinned: is true or left out.", line);
        header.pinned = true;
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
  if (!kindSeen)
    fail("MISSING_KIND", "The header needs a line like  bardo: npc");
  if (!header.id) fail("MISSING_ID", "The header needs a line like  id: ide");
  if (!header.name) header.name = header.id;
  for (const key of Object.keys(header.facts))
    if (isManagedKey(key))
      fail("MANAGED_KEY", "A fact uses a key that Bardo manages.");
  if (header.routine !== undefined) {
    if (routineHome === null)
      fail("BAD_ROUTINE", "A routine needs a line like  home: place-id");
    header.routine = { home: routineHome, slots: routineSlots };
  }
  if (header.kind !== "npc" && (header.routine || header.pinned))
    fail("BAD_ROUTINE", "Only NPCs have a routine or pinned:.");
  if (header.kind !== "place" && header.exits.length > 0)
    fail("BAD_EXITS", "Only places have exits.");
  if (header.kind === "place" && header.at !== null)
    fail("BAD_REFERENCE", "A place has no at: line.");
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
  if (header.exits.length) {
    lines.push("exits:");
    for (const e of header.exits)
      lines.push(
        e.minutes === null ? `  - ${e.to}` : `  - ${e.to}: ${e.minutes}`,
      );
  }
  if (header.routine) {
    lines.push("routine:", `  home: ${header.routine.home}`);
    for (const s of header.routine.slots) lines.push(`  - ${formatSlot(s)}`);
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

const folders: Record<EntityKind, string> = {
  character: "characters",
  npc: "npcs",
  place: "places",
  thing: "things",
};
export const folderFor = (kind: EntityKind) => folders[kind];
export const ENTITY_FOLDERS = Object.values(folders);
export const kindForFolder = (folder: string): EntityKind | undefined =>
  ENTITY_KINDS.find((k) => folders[k] === folder);

export function fileNameFor(name: string, fallback: string, suffix = 0) {
  const clean =
    name
      .normalize("NFC")
      // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are the point
      .replace(/[/\\:*?"<>|\u0000-\u001f\u007f]/g, "-")
      .replace(/\s+/g, " ")
      .replace(/^[ .-]+|[ .]+$/g, "")
      .slice(0, 100) || fallback;
  const stem = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(clean)
    ? `${clean}-`
    : clean;
  return `${stem}${suffix ? ` (${suffix + 1})` : ""}.md`;
}
