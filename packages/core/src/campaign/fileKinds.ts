import {
  EntityFileError,
  kindForFolder,
  MAX_ENTITY_FILE_BYTES,
  parseEntityFile,
} from "../entity/entityFile.ts";
import { type Refusal, refuse } from "../errors.ts";
import {
  MAX_KNOWLEDGE_FILE_BYTES,
  parseKnowledge,
} from "../knowledge/knowledge.ts";
import {
  HANDOUTS_DIR,
  isHandoutPath,
  MAX_HANDOUT_FILE_BYTES,
  MAX_PLAYERS_FILE_BYTES,
  PLAYERS,
  PLAYERS_PATH,
  parseHandout,
  parsePlayers,
  playersIssueText,
} from "../players/players.ts";
import { parseActivity } from "../rules/activity.ts";
import {
  parseAdvancement,
  parseCreation,
  ruleKindOf,
} from "../rules/growth.ts";
import { MAX_RULE_FILE_BYTES, parseRuleFile } from "../rules/rule.ts";
import { parseSupplies } from "../rules/supplies.ts";
import {
  LIMITS_PATH,
  limitsIssueText,
  MAX_LIMITS_FILE_BYTES,
  parseLimits,
} from "../safety/limits.ts";
import {
  CHRONICLE_PATH,
  MAX_CHRONICLE_BYTES,
  parseChronicle,
} from "../sim/chronicle.ts";
import { parseQuests, QUESTS_PATH } from "../story/quests.ts";
import {
  MAX_PLAY_SESSION_BYTES,
  PLAY_SESSIONS_DIR,
  parsePlaySession,
  playSessionPath,
} from "../story/sessions.ts";
import { parseSessionZero, SESSION_ZERO_PATH } from "../story/sessionZero.ts";
import {
  CLUES_DIR,
  MAX_CLUE_FILE_BYTES,
  MAX_THREAD_FILE_BYTES,
  parseClue,
  parseThread,
  THREADS_DIR,
} from "../story/threads.ts";
import {
  MAX_TABLE_FILE_BYTES,
  parseTableFile,
  tableIssueText,
} from "../tables/table.ts";
import { utf8Length } from "../text.ts";
import {
  CALENDAR_PATH,
  MAX_CALENDAR_FILE_BYTES,
} from "../time/calendarFile.ts";
import { ATLAS_PATH, MAX_ATLAS_BYTES, parseAtlas } from "../world/atlas.ts";
import {
  MAX_PACK_FILE_BYTES,
  PACK_PATH,
  packIssueText,
  parsePack,
} from "../world/pack.ts";
import {
  GEOGRAPHY_PATH,
  HISTORY_PATH,
  MARKETS_PATH,
  MAX_WORLD_FILE_BYTES,
  parseGeography,
  parseHistory,
  parseMarkets,
} from "../world/worldFiles.ts";
import { parseConfig } from "./config.ts";
import { isForeignFile, isSafePath, isValidId } from "./path.ts";

/** The most one part may hold, under the 16 MB its readers take: a write past it is refused. */
export const MAX_SESSION_LOG_BYTES = 8 * 1024 * 1024;

const MB = 1024 * 1024;

/**
 * How many bytes of a campaign file the store reads. `parsed`: the file's parser refuses
 * anything over `bytes` as too large before it looks at the text, so a file over the cap is
 * read as its first `bytes + 1` bytes and refused by its parser exactly as the whole file
 * would be. Otherwise a file over the cap is refused by the store without reading it.
 */
export interface Cap {
  readonly bytes: number;
  readonly parsed: boolean;
}

/** A file Bardo reads with no cap of its own: the store's ceiling for any other file. */
export const DEFAULT_CAP: Cap = { bytes: 16 * MB, parsed: false };

/**
 * One kind of campaign file: where it lives, the cap it is read with, whether Bardo may write
 * a given path of it, and how a write is checked to read back. Every file a command, a journal
 * replay or an undo writes is of one of these kinds; a module adds its own files here.
 */
export interface FileKind {
  readonly id: string;
  /** The module whose files these are ("core" for the files every campaign has). */
  readonly module: string;
  /** Whether a path is of this kind, as reads see it (any name in its folder). */
  readonly holds: (path: string) => boolean;
  /** Whether Bardo may write this path of the kind: its name is one Bardo itself gives. */
  readonly writable: (path: string) => boolean;
  readonly cap: Cap;
  /** Null when Bardo can read `content` back at `path` with the parser every later command uses. */
  readonly validate?: (path: string, content: string) => Refusal | null;
}

const bad = (path: string, why: string) =>
  refuse("BAD_INPUT", `${path} would not read back: ${why}.`);

const exact = (
  id: string,
  path: string,
  cap: Cap,
  validate?: FileKind["validate"],
  module = "core",
): FileKind => ({
  id,
  module,
  holds: (p) => p === path,
  writable: (p) => p === path,
  cap,
  ...(validate ? { validate } : {}),
});

/** A Markdown file directly in `folder`; writable when its name is a valid id. */
const inFolder = (folder: string) => (p: string) =>
  p.startsWith(`${folder}/`) &&
  p.endsWith(".md") &&
  !p.slice(folder.length + 1).includes("/");
const idIn = (folder: string) => (p: string) =>
  inFolder(folder)(p) && isValidId(p.slice(folder.length + 1, -".md".length));

const validateEntity = (path: string, content: string): Refusal | null => {
  const [folder = "", file = ""] = path.split("/");
  const name = file.slice(0, -".md".length);
  try {
    const { header } = parseEntityFile(content);
    if (!header) return bad(path, "it has no bardo: header");
    if (header.kind !== kindForFolder(folder))
      return bad(path, "its kind does not match its folder");
    if (header.id !== name) return bad(path, "its id does not match its name");
    return null;
  } catch (e) {
    if (!(e instanceof EntityFileError)) throw e;
    if (e.code === "TOO_LARGE")
      return refuse("TOO_LARGE", `${path} would be larger than 64 KB.`);
    return bad(path, `[${e.code}]${e.line ? ` (line ${e.line})` : ""}`);
  }
};

const entityKind = (folder: string): FileKind => ({
  id: folder,
  module: "core",
  holds: inFolder(folder),
  writable: idIn(folder),
  cap: { bytes: MAX_ENTITY_FILE_BYTES, parsed: true },
  validate: validateEntity,
});

const worldFile =
  (
    parse: (
      text: string,
    ) =>
      | { readonly ok: true }
      | { readonly ok: false; readonly issues: readonly string[] },
  ) =>
  (path: string, content: string): Refusal | null => {
    const w = parse(content);
    if (w.ok) return null;
    return w.issues.includes("TOO_LARGE")
      ? refuse("TOO_LARGE", `${path} would be larger than 1 MB.`)
      : bad(path, w.issues.join(", "));
  };

/** A story file of one id per file (a thread, a clue), whose parser gives its id back. */
const storyKind = (
  id: string,
  folder: string,
  bytes: number,
  parse: (
    text: string,
  ) =>
    | { readonly ok: true; readonly id: string }
    | { readonly ok: false; readonly issues: readonly string[] },
): FileKind => ({
  id,
  module: "core",
  holds: inFolder(folder),
  writable: idIn(folder),
  cap: { bytes, parsed: true },
  validate: (path, content) => {
    const r = parse(content);
    if (!r.ok)
      return r.issues.includes("TOO_LARGE")
        ? refuse(
            "TOO_LARGE",
            `${path} would be larger than ${bytes / 1024} KB.`,
          )
        : bad(path, r.issues.join(", "));
    return r.id === path.slice(folder.length + 1, -".md".length)
      ? null
      : bad(path, "its id does not match its name");
  },
});

const SESSION = /^sessions\/\d{4}-\d{2}-\d{2}(?:-[2-9]|-[1-9]\d{1,5})?\.md$/;

/** The files of the core and of today's modules, in the order a path is matched. */
export const FILE_KINDS: readonly FileKind[] = [
  exact("config", "bardo.json", { bytes: 4 * MB, parsed: false }, (p, t) => {
    const c = parseConfig(t);
    return c.ok ? null : bad(p, c.message.replace(/\.$/, ""));
  }),
  entityKind("characters"),
  entityKind("npcs"),
  entityKind("places"),
  entityKind("things"),
  entityKind("factions"),
  {
    id: "knowledge",
    module: "core",
    holds: inFolder("knowledge"),
    writable: idIn("knowledge"),
    cap: { bytes: MAX_KNOWLEDGE_FILE_BYTES, parsed: true },
    validate: (path, content) => {
      const k = parseKnowledge(content);
      if (!k.ok)
        return k.issues.some(
          (i) => i === "TOO_LARGE" || i === "TOO_MANY_CLAIMS",
        )
          ? refuse("TOO_MANY_CLAIMS", `${path} would pass its cap.`)
          : bad(path, k.issues.join(", "));
      return k.holder === path.slice("knowledge/".length, -".md".length)
        ? null
        : bad(path, "its holder does not match");
    },
  },
  {
    id: "rule",
    module: "core",
    holds: inFolder("rules"),
    writable: idIn("rules"),
    cap: { bytes: MAX_RULE_FILE_BYTES, parsed: true },
    validate: (path, content) => {
      const kind = ruleKindOf(content);
      if (
        kind === "advancement" ||
        kind === "creation" ||
        kind === "supplies" ||
        kind === "activity"
      ) {
        const g =
          kind === "advancement"
            ? parseAdvancement(content)
            : kind === "creation"
              ? parseCreation(content)
              : kind === "activity"
                ? parseActivity(content)
                : parseSupplies(content);
        if (!g.ok)
          return g.issue === "TOO_LARGE"
            ? refuse("TOO_LARGE", `${path} would be larger than 64 KB.`)
            : bad(path, `[${g.issue}]`);
        return g.rule.id === path.slice("rules/".length, -".md".length)
          ? null
          : bad(path, "its id does not match its name");
      }
      const r = parseRuleFile(content);
      if (!r.ok)
        return r.issue === "TOO_LARGE"
          ? refuse("TOO_LARGE", `${path} would be larger than 64 KB.`)
          : bad(path, `[${r.issue}]`);
      if (!r.rule) return bad(path, "it has no bardo: rule header");
      return r.rule.id === path.slice("rules/".length, -".md".length)
        ? null
        : bad(path, "its id does not match its name");
    },
  },
  {
    id: "table",
    module: "core",
    holds: inFolder("tables"),
    writable: idIn("tables"),
    cap: { bytes: MAX_TABLE_FILE_BYTES, parsed: true },
    validate: (path, content) => {
      const t = parseTableFile(content);
      if (!t.ok)
        return t.issue === "TOO_LARGE"
          ? refuse("TOO_LARGE", `${path} would be larger than 64 KB.`)
          : bad(path, tableIssueText(t.issue));
      return t.table.id === path.slice("tables/".length, -".md".length)
        ? null
        : bad(path, "its id does not match its name");
    },
  },
  exact(
    "calendar",
    CALENDAR_PATH,
    { bytes: MAX_CALENDAR_FILE_BYTES, parsed: true },
    undefined,
    "calendar",
  ),
  exact(
    "pack",
    PACK_PATH,
    { bytes: MAX_PACK_FILE_BYTES, parsed: true },
    (p, t) => {
      const k = parsePack(t);
      return k.ok ? null : bad(p, packIssueText(k.issues));
    },
    "world",
  ),
  exact(
    "geography",
    GEOGRAPHY_PATH,
    { bytes: MAX_WORLD_FILE_BYTES, parsed: true },
    worldFile((t) => parseGeography(t, null)),

    "world",
  ),
  exact(
    "history",
    HISTORY_PATH,
    { bytes: MAX_WORLD_FILE_BYTES, parsed: true },
    worldFile((t) => parseHistory(t, null)),

    "world",
  ),
  exact(
    "markets",
    MARKETS_PATH,
    { bytes: MAX_WORLD_FILE_BYTES, parsed: true },
    worldFile((t) => parseMarkets(t)),

    "world",
  ),
  exact(
    "atlas",
    ATLAS_PATH,
    { bytes: MAX_ATLAS_BYTES, parsed: true },
    (p, t) => {
      const a = parseAtlas(t);
      return a.ok ? null : bad(p, a.issues.join(", "));
    },
    "world",
  ),
  exact(
    "chronicle",
    CHRONICLE_PATH,
    { bytes: MAX_CHRONICLE_BYTES, parsed: true },
    (p, t) =>
      parseChronicle(t) === null ? bad(p, "it is no world chronicle") : null,
    "simulation",
  ),
  exact("session-zero", SESSION_ZERO_PATH, DEFAULT_CAP, (p, t) => {
    const z = parseSessionZero(t);
    if (z.ok) return null;
    return z.issues.includes("TOO_LARGE")
      ? refuse("TOO_LARGE", `${p} would be larger than 64 KB.`)
      : bad(p, z.issues.join(", "));
  }),
  exact(
    "limits",
    LIMITS_PATH,
    { bytes: MAX_LIMITS_FILE_BYTES, parsed: true },
    (p, t) => {
      const l = parseLimits(t);
      if (l.ok) return null;
      return l.issues.includes("TOO_LARGE")
        ? refuse(
            "TOO_LARGE",
            `${p} would be larger than ${MAX_LIMITS_FILE_BYTES / 1024} KB.`,
          )
        : bad(p, l.issues.join(", "));
    },
  ),
  exact(
    "players",
    PLAYERS_PATH,
    { bytes: MAX_PLAYERS_FILE_BYTES, parsed: true },
    (p, t) => {
      const l = parsePlayers(t);
      if (l.ok) return null;
      return l.issues.includes("TOO_LARGE")
        ? refuse("TOO_LARGE", `${p} would be larger than 16 KB.`)
        : bad(p, l.issues.join(", "));
    },
    PLAYERS,
  ),
  {
    id: "handouts",
    module: PLAYERS,
    holds: (p) => p.startsWith(`${HANDOUTS_DIR}/`) && p.endsWith(".md"),
    writable: isHandoutPath,
    cap: { bytes: MAX_HANDOUT_FILE_BYTES, parsed: false },
    validate: (path, content) =>
      parseHandout(content) === null
        ? bad(path, "it is not a handout Bardo wrote")
        : null,
  },
  exact("quests", QUESTS_PATH, DEFAULT_CAP, (p, t) => {
    const q = parseQuests(t);
    if (q.ok) return null;
    return q.issues.includes("TOO_LARGE")
      ? refuse("TOO_LARGE", `${p} would be larger than 256 KB.`)
      : bad(p, q.issues.join(", "));
  }),
  storyKind("threads", THREADS_DIR, MAX_THREAD_FILE_BYTES, (t) => {
    const r = parseThread(t);
    return r.ok ? { ok: true, id: r.value.id } : r;
  }),
  storyKind("clues", CLUES_DIR, MAX_CLUE_FILE_BYTES, (t) => {
    const r = parseClue(t);
    return r.ok ? { ok: true, id: r.value.id } : r;
  }),
  {
    id: "play-sessions",
    module: "core",
    holds: inFolder(PLAY_SESSIONS_DIR),
    writable: (p) =>
      inFolder(PLAY_SESSIONS_DIR)(p) &&
      /^s[1-9]\d{0,8}$/.test(
        p.slice(PLAY_SESSIONS_DIR.length + 1, -".md".length),
      ),
    cap: { bytes: MAX_PLAY_SESSION_BYTES, parsed: true },
    validate: (path, content) => {
      const r = parsePlaySession(content);
      if (!r.ok)
        return r.issues.includes("TOO_LARGE")
          ? refuse("TOO_LARGE", `${path} would be larger than 32 KB.`)
          : bad(path, r.issues.join(", "));
      return path === playSessionPath(r.value.no)
        ? null
        : bad(path, "its number does not match its name");
    },
  },
  {
    id: "session-log",
    module: "core",
    holds: (p) => SESSION.test(p),
    writable: (p) => SESSION.test(p),
    cap: DEFAULT_CAP,
    // a part never grows past what its readers take (review m16 round 3 F-1)
    validate: (p, t) =>
      utf8Length(t) > MAX_SESSION_LOG_BYTES
        ? refuse("TOO_LARGE", `${p} would be larger than 8 MB.`)
        : null,
  },
];

/** The table's files: the limits and the players, each with its reader and its fix. */
const TABLE_FILES: readonly {
  readonly path: string;
  readonly read: (text: string) => {
    readonly ok: boolean;
    readonly issues?: readonly string[];
    readonly unmarked?: boolean;
  };
  readonly fix: (p: { issues: readonly string[]; foreign: boolean }) => string;
}[] = [
  { path: LIMITS_PATH, read: parseLimits, fix: limitsIssueText },
  { path: PLAYERS_PATH, read: parsePlayers, fix: playersIssueText },
];

/**
 * check's one rule for the table's files: one that is Bardo's (by its record, or by its marker
 * line: isForeignFile) and does not read is BAD_FILE, so --accept never adopts it; one Bardo never
 * wrote and that has no marker (an older campaign's own notes) is a warning, NOT_BARDOS_FILE, as
 * the M11 factions/ folder is. Null when it reads, or for any other file.
 */
export function tableFileIssue(
  path: string,
  text: string,
  /** Bardo's record says it wrote the file (log/events.ts bardoWrote). */
  bardoWrote: boolean,
): {
  readonly level: "error" | "warning";
  readonly code: "BAD_FILE" | "NOT_BARDOS_FILE";
  readonly message: string;
} | null {
  const t = TABLE_FILES.find((f) => f.path === path);
  const p = t?.read(text);
  if (t === undefined || p === undefined || p.ok) return null;
  const foreign = isForeignFile(p.unmarked === true, bardoWrote);
  const message = t.fix({ issues: p.issues ?? [], foreign });
  return foreign
    ? { level: "warning", code: "NOT_BARDOS_FILE", message }
    : { level: "error", code: "BAD_FILE", message };
}

/** The kind a campaign path is of, as reads see it; null for a file Bardo does not manage. */
export const fileKindOf = (path: string): FileKind | null =>
  FILE_KINDS.find((k) => k.holds(path)) ?? null;

/** A file name Bardo manages, read or written: an old campaign's npcs/claude.md is one. */
export const isManagedPath = (path: string): boolean =>
  isSafePath(path) && FILE_KINDS.some((k) => k.writable(path));

/**
 * Whether Bardo can read back a file a command is about to write, with the same parser every
 * later command uses. Null when it can (or the file has no parser, like a session log); a
 * refusal otherwise: the cap code when a cap is passed, BAD_INPUT for anything else.
 */
export function validateWrite(
  path: string,
  content: string | null,
): Refusal | null {
  if (content === null) return null;
  return fileKindOf(path)?.validate?.(path, content) ?? null;
}
