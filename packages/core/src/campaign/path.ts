import { C0_OR_DEL, PATH_FORBIDDEN, utf8Length } from "../text.ts";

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
 * OpenCode: AGENTS.md; Gemini CLI: GEMINI.md). An entity file is named after its id, and on a
 * case-insensitive file system npcs/claude.md is npcs/CLAUDE.md, so none is ever an id. To reserve
 * another, add it here.
 */
export const AGENT_FILE_STEMS = ["claude", "agents", "gemini"] as const;

const agentFile = new RegExp(
  `^(?:${AGENT_FILE_STEMS.join("|")})(?:\\..*)?$`,
  "i",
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
export const isValidId = (id: string) =>
  ID.test(id) && !reserved.test(id) && !agentFile.test(id);

/** "Sister Ide" -> "sister-ide": the words of a name as an id spells them, usable or not. */
export function plainSlug(name: string): string | null {
  const slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .replace(/-+$/, "")
    .slice(0, 64)
    .replace(/-+$/, "");
  return slug || null;
}

/**
 * "Sister Ide" -> "sister-ide"; "Claude" -> "claude-2", numbered like a taken id. Returns null
 * when nothing usable is left.
 */
export function slugify(name: string): string | null {
  const slug = plainSlug(name);
  if (slug === null || isValidId(slug)) return slug;
  return agentFile.test(slug) ? `${slug}-2` : `${slug.slice(0, 62)}-x`;
}
