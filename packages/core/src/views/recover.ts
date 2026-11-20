import { normalProtected, type Protected } from "./lens.ts";

const MAX_SCAN = 64 * 1024;
const MAX_LINES = 400;
const BARE_ID = /^[a-z][a-z0-9_.-]{0,79}$/;

/** The text of a value as written: a quoted string's content, however broken, or the bare text. */
const looseText = (raw: string): string => {
  const text = raw.trim();
  if (!text.startsWith('"')) return text;
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value === "string") return value;
  } catch {}
  const inner = text.slice(1);
  return inner.endsWith('"') ? inner.slice(0, -1) : inner;
};

const looseList = (raw: string): string[] => {
  try {
    const value: unknown = JSON.parse(raw);
    if (Array.isArray(value))
      return value.filter((v): v is string => typeof v === "string");
  } catch {}
  return [...raw.matchAll(/"([^"]*)"/g)].map((m) => m[1] ?? "");
};

const after = (line: string, key: string): string | null =>
  line.startsWith(`${key}:`) ? line.slice(key.length + 1) : null;

/**
 * What an entity file that does not parse still says to hide: its names and aliases while it has a
 * shown_as, and the values of its secret block. The header is read line by line and forgiving, so
 * an error in an unrelated field cannot make the file forget what it hides; a party view then
 * redacts the file's name, in its path too (review m5-format #3). Null when the file hides nothing
 * or is not an entity file.
 */
export function recoverProtected(text: string): Protected | null {
  const lines = text
    .slice(0, MAX_SCAN)
    .replace(/\r\n/g, "\n")
    .split("\n", MAX_LINES);
  if (lines[0] !== "---") return null;
  const names: string[] = [];
  const aliases: string[] = [];
  const secrets: string[] = [];
  let shownAs: string | undefined;
  let id = "unreadable";
  let inSecret = false;
  for (const line of lines.slice(1)) {
    if (line === "---") break;
    if (line.startsWith("  ") && !line.startsWith("   ")) {
      const colon = line.indexOf(":");
      if (inSecret && colon > 2) secrets.push(looseText(line.slice(colon + 1)));
      continue;
    }
    if (line.startsWith(" ")) continue;
    inSecret = line.trimEnd() === "secret:";
    const name = after(line, "name");
    if (name !== null) names.push(looseText(name));
    const shown = after(line, "shown_as");
    if (shown !== null && shownAs === undefined && looseText(shown) !== "")
      shownAs = looseText(shown);
    const list = after(line, "aliases");
    if (list !== null) aliases.push(...looseList(list));
    const given = after(line, "id");
    if (given !== null && BARE_ID.test(looseText(given))) id = looseText(given);
  }
  return normalProtected({
    id,
    names: shownAs === undefined ? [] : [...names, ...aliases],
    ...(shownAs === undefined ? {} : { shownAs }),
    secrets,
  });
}
