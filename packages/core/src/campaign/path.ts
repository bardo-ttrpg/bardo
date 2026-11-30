import { C0_OR_DEL, PATH_FORBIDDEN, utf8Length } from "../text.ts";

/**
 * A table file (the limits, the players) that Bardo did not write: it has no marker line. An older
 * campaign may keep notes of its own under that name, so it is a warning, never BAD_FILE, and no
 * command writes over it (the M11 factions/ rule).
 */
/**
 * The one ownership rule for the table's files: one that does not read is not Bardo's only when
 * it has no marker line and Bardo's record says it never wrote it (log/events.ts bardoWrote).
 */
export const isForeignFile = (unmarked: boolean, bardoWrote: boolean) =>
  unmarked && !bardoWrote;

export const notBardosFileText = (path: string, what: string) =>
  `${path} is where Bardo keeps ${what}, but Bardo did not write this file (it has no bardo marker line), so Bardo reads nothing from it and writes nothing over it: move your notes to another file (notes.md, beside bardo.json), then run bardo check --accept.`;

const MAX_NAME_LENGTH = 120;
export const MAX_PATH_DEPTH = 16;
const MAX_PATH_LENGTH = 1024;
export const MAX_FILE_BYTES = 64 * 1024;
const ALLOWED_EXTENSIONS = [".md", ".txt", ".json", ".yaml", ".yml"];

export class InvalidPath extends Error {
  readonly code: string;
  constructor({ code }: { code: string }) {
    super(code);
    this.name = "InvalidPath";
    this.code = code;
  }
}

const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/**
 * File name stems a coding agent loads as instructions (Claude Code: CLAUDE.md; Codex and
 * OpenCode: AGENTS.md; Amp: AGENT.md; Gemini CLI: GEMINI.md; Qwen Code: QWEN.md). An entity file
 * is named after its id, and on a case-insensitive file system npcs/claude.md is npcs/CLAUDE.md,
 * so no new id is one, and Bardo writes no such file. A campaign that already holds one is still
 * read. To reserve another, add it here.
 */
export const AGENT_FILE_STEMS = [
  "claude",
  "agents",
  "agent",
  "gemini",
  "qwen",
] as const;

/** The stems as prose: "claude, agents, agent, gemini or qwen". Every message that names them uses this. */
export const AGENT_FILE_STEMS_TEXT = `${AGENT_FILE_STEMS.slice(0, -1).join(", ")} or ${AGENT_FILE_STEMS.at(-1)}`;

const agentFile = new RegExp(
  `^(?:${AGENT_FILE_STEMS.join("|")})(?:\\..*)?$`,
  "iu",
);

/** A file name, or a bare id, that a coding agent would load as instructions, in any case. */
export const isAgentFileName = (name: string) => agentFile.test(name);

const normalizeName = (name: string) => name.normalize("NFC");

export const nameKey = (name: string) =>
  normalizeName(name).toLocaleLowerCase("en-US");

export function validateName(raw: string, kind: "file" | "directory"): string {
  const name = normalizeName(raw);
  const fail = (code: string): never => {
    throw new InvalidPath({ code });
  };
  if (name.length === 0 || name.length > MAX_NAME_LENGTH)
    fail("INVALID_NAME_LENGTH");
  if (PATH_FORBIDDEN.test(name) || C0_OR_DEL.test(name))
    fail("INVALID_NAME_CHARACTER");
  if (name === "." || name === "..") fail("INVALID_NAME_DOT");
  if (/[. ]$/.test(name) || /^ /.test(name)) fail("INVALID_NAME_EDGE");
  if (reserved.test(name)) fail("INVALID_NAME_RESERVED");
  if (kind === "file" && !hasAllowedExtension(name))
    fail("INVALID_NAME_EXTENSION");
  return name;
}

function hasAllowedExtension(name: string) {
  const lower = name.toLowerCase();
  return ALLOWED_EXTENSIONS.some(
    (e) => lower.endsWith(e) && lower.length > e.length,
  );
}

export function splitPath(path: string): string[] {
  if (path.length === 0 || path.length > MAX_PATH_LENGTH)
    throw new InvalidPath({ code: "INVALID_PATH_LENGTH" });
  if (path.startsWith("/") || path.includes("\\") || /^[A-Za-z]:/.test(path))
    throw new InvalidPath({ code: "INVALID_PATH_ABSOLUTE" });
  const segments = path.split("/");
  if (segments.length > MAX_PATH_DEPTH)
    throw new InvalidPath({ code: "INVALID_PATH_DEPTH" });
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === "..")
      throw new InvalidPath({ code: "INVALID_PATH_SEGMENT" });
  }
  return segments;
}

export function validatePath(path: string, kind: "file" | "directory") {
  const segments = splitPath(path);
  return segments.map((segment, index) =>
    validateName(segment, index === segments.length - 1 ? kind : "directory"),
  );
}

export const isSafePath = (path: string) => {
  try {
    validatePath(path, "file");
    return true;
  } catch {
    return false;
  }
};

export const utf8Bytes = utf8Length;

export function validateContent(text: string) {
  if (text.includes("\u0000"))
    throw new InvalidPath({ code: "INVALID_CONTENT_NUL" });
  if (text.includes("�"))
    throw new InvalidPath({ code: "INVALID_CONTENT_ENCODING" });
  if (utf8Bytes(text) > MAX_FILE_BYTES)
    throw new InvalidPath({ code: "CONTENT_TOO_LARGE" });
  return text;
}

const ID = /^[a-z][a-z0-9_-]{0,63}$/;
/** An id an entity file may hold when read: an existing claude.md still loads. */
export const isValidId = (id: string) => ID.test(id) && !reserved.test(id);

/** An id Bardo gives to something new: valid, and not the name of an agent instruction file. */
export const isNewId = (id: string) => isValidId(id) && !agentFile.test(id);

/** "Sister Ide" -> "sister-ide". Returns null when nothing usable is left. */
export function slugify(name: string): string | null {
  const slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .replace(/-+$/, "")
    .slice(0, 64)
    .replace(/-+$/, "");
  if (!slug) return null;
  return isValidId(slug) ? slug : `${slug.slice(0, 62)}-x`;
}

/** The ending of an id Bardo makes for a thing or a clock: `-e<event>` (madeId). */
export const MADE_ID = /-e\d+$/;

/**
 * The id Bardo gives what an event makes when the GM named none (a split stack, a bought stack,
 * a rolled item, a clock): its base and the making event, `torch-e12`. It is a function of the
 * event alone, never a probe of the ids in use, so it tells no view of any entity it cannot see
 * (review m13 P2-2). An id the GM types never ends so (add and clock add refuse it), so only a
 * file made by hand can already hold it.
 */
export function madeId(base: string, seq: number): string {
  const stem =
    base.replace(MADE_ID, "").slice(0, 52).replace(/-+$/, "") || "thing";
  const id = `${stem}-e${seq}`;
  return isValidId(id) ? id : `thing-e${seq}`;
}
