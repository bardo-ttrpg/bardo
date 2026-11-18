// The only gate for what an id, a file name or a campaign-relative path may contain, ported
// from the old markdown package. Ids become file names (npcs/<id>.md), so an id that passes
// here is a safe file name on Linux, macOS and Windows.
import { utf8Length } from "../text.ts";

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
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are the point
const forbidden = /[/\\:*?"<>|\u0000-\u001f\u007f]/;

const normalizeName = (name: string) => name.normalize("NFC");

// The comparison key: two names that differ only by case or Unicode form collide.
export const nameKey = (name: string) =>
  normalizeName(name).toLocaleLowerCase("en-US");

export function validateName(raw: string, kind: "file" | "directory"): string {
  const name = normalizeName(raw);
  const fail = (code: string): never => {
    throw new InvalidPath({ code });
  };
  if (name.length === 0 || name.length > MAX_NAME_LENGTH)
    fail("INVALID_NAME_LENGTH");
  if (forbidden.test(name)) fail("INVALID_NAME_CHARACTER");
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

// "npcs/ide.md" -> ["npcs", "ide.md"]. Absolute paths, empty segments and ".." are refused
// rather than repaired.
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
  // A replacement character means the bytes were not valid UTF-8 when decoded.
  if (text.includes("�"))
    throw new InvalidPath({ code: "INVALID_CONTENT_ENCODING" });
  if (utf8Bytes(text) > MAX_FILE_BYTES)
    throw new InvalidPath({ code: "CONTENT_TOO_LARGE" });
  return text;
}

// ---- entity ids ------------------------------------------------------------------------
// Stricter than a file name: lowercase ASCII, digits, - and _, starting with a letter, at most
// 64 characters, never a Windows device name. Ids are also knowledge-file and claim names.
const ID = /^[a-z][a-z0-9_-]{0,63}$/;
export const isValidId = (id: string) => ID.test(id) && !reserved.test(id);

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
